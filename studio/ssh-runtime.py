"""Run a pinned VSCodium host with a bounded, renewable SSH lease."""
import ctypes
import errno
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import platform
import re
import signal
import socket
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import select
import urllib.request

VERSION = '1.143.17232'
HASHES = {
    'x64': '0d1e00fa4e3564617aba798a88395d9a5fb507d771d711e0454bb1065a030f7c',
    'arm64': '5ad0ccbda2010e99dbb8306fbabfcfd91c80a56ad579ad7903f6635b95d0615f',
}


def install(home, arch):
    runtime = home / (VERSION + '-' + arch)
    with (home / 'setup.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if (runtime/'out/server-main.js').is_file() and os.access(runtime/'node', os.X_OK):
            return runtime
        url = ('https://github.com/VSCodium/vscodium/releases/download/' + VERSION +
               '/vscodium-reh-web-linux-' + arch + '-' + VERSION + '.tar.gz')
        with tempfile.TemporaryDirectory(dir=home) as tmp:
            archive = Path(tmp)/'host.tar.gz'
            digest = hashlib.sha256()
            with urllib.request.urlopen(url, timeout=60) as source, archive.open('wb') as out:
                while True:
                    block = source.read(1024*1024)
                    if not block:
                        break
                    digest.update(block)
                    out.write(block)
            if digest.hexdigest() != HASHES[arch]:
                raise RuntimeError('VSCodium download checksum mismatch')
            unpack = Path(tmp)/'unpacked'
            unpack.mkdir()
            with tarfile.open(archive, 'r:gz') as tar:
                for item in tar:
                    if not (item.isdir() or item.isfile() or item.issym() or item.islnk()):
                        raise ValueError('Unsupported archive member')
                    target = unpack/item.name
                    target.resolve().relative_to(unpack)
                    if item.issym() or item.islnk():
                        base = target.parent if item.issym() else unpack
                        (base/item.linkname).resolve().relative_to(unpack)
                    tar.extract(item, unpack)
            for root in [unpack] + list(unpack.iterdir()):
                if (root/'out/server-main.js').is_file() and os.access(root/'node', os.X_OK):
                    root.rename(runtime)
                    return runtime
            raise RuntimeError('Incomplete VSCodium runtime')


# Only the extension host and its descendants belong to the lease. A detached
# PTY host can leave the original process group, so adopt and reap it too.
GRACE = 180


def adopted(main_pid):
    try:
        raw = Path('/proc/thread-self/children').read_bytes()
    except OSError:
        return []
    live = []
    for pid in map(int, raw.split()):
        if pid == main_pid:
            continue
        try:
            if not os.waitpid(pid, os.WNOHANG)[0]:
                live.append(pid)
        except ChildProcessError:
            pass
    return live


def shutdown(child):
    # Keep the group leader unreaped until signalling its process group.
    try:
        os.killpg(child.pid, signal.SIGTERM)
        child.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    except ProcessLookupError:
        pass
    child.wait()
    end = time.monotonic() + 2
    while time.monotonic() < end:
        pids = adopted(child.pid)
        if not pids:
            return
        for pid in pids:
            try:
                os.kill(pid, signal.SIGTERM if end - time.monotonic() > 1 else signal.SIGKILL)
            except ProcessLookupError:
                pass
        time.sleep(.05)


def same_user(sock):
    cred = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
    return struct.unpack('iII', cred)[1] == os.geteuid()


def serve(home, runtime, token, listener=None, active=None):
    legacy = listener is None
    try:
        # PR_SET_CHILD_SUBREAPER. Never use a process name or session file PID.
        ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)
    except (AttributeError, OSError):
        pass
    stopping = False
    def stop(*_):
        nonlocal stopping
        stopping = True
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop if legacy else signal.SIG_IGN)
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        secret = Path(tmp)/'connection.token'
        secret.write_bytes(token)
        child = subprocess.Popen([str(runtime/'node'),str(runtime/'out/server-main.js'),
            '--host','127.0.0.1','--port','0','--server-data-dir',str(home/'data'),
            '--extensions-dir',str(home/'extensions'),'--connection-token-file',str(secret),
            '--telemetry-level','off','--disable-telemetry','--reconnection-grace-time',str(GRACE)],
            cwd=runtime,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
            start_new_session=True)
        port = None
        reused = False
        deadline = time.monotonic() + GRACE
        startup = time.monotonic() + 60
        partial = b''

        def announce(**info):
            if legacy:
                print(json.dumps(info), flush=True)
            elif active:
                try:
                    active.send(json.dumps(info).encode())
                except OSError:
                    pass

        try:
            while not stopping:
                now = time.monotonic()
                if not legacy and now >= deadline:
                    break
                if not port and now >= startup:
                    break
                adopted(child.pid)
                if os.waitid(os.P_PID, child.pid, os.WNOHANG | os.WEXITED | os.WNOWAIT):
                    break
                sources = [child.stdout, 0 if legacy else listener]
                if active:
                    sources.append(active)
                ready = select.select(sources, [], [], 1)[0]
                if legacy and 0 in ready and not os.read(0, 256):
                    break
                if listener and listener in ready:
                    incoming, _ = listener.accept()
                    incoming.settimeout(1)
                    try:
                        verified = same_user(incoming) and hmac.compare_digest(incoming.recv(65), token)
                    except OSError:
                        verified = False
                    if verified:
                        # A newer SSH channel atomically takes over. An old
                        # socket's queued stop / heartbeat no longer applies.
                        if active:
                            active.close()
                        active = incoming
                        deadline = time.monotonic() + GRACE
                        reused = True
                        if port:
                            announce(port=port, reused=True)
                    else:
                        incoming.close()
                if active and active in ready:
                    try:
                        packet = active.recv(16)
                    except OSError:
                        packet = b''
                    if packet == b'stop':
                        break
                    if packet == b'ping':
                        deadline = time.monotonic() + GRACE
                    else:
                        active.close()
                        active = None
                if child.stdout in ready:
                    chunk = os.read(child.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    if not port:
                        partial += chunk
                        match = re.search(rb'Extension host agent listening on (\d+)(?=\s)', partial, re.I)
                        partial = partial[-128:]
                        if match and 0 < int(match[1]) < 65536:
                            port = int(match[1])
                            announce(port=port, reused=reused)
            if not port and not stopping:
                announce(error='VSCodium could not start. Check Linux runtime compatibility.')
        finally:
            shutdown(child)


def channel(home, runtime, session, token):
    # Linux abstract sockets are released by the kernel on exit. Check the
    # local UID on both ends before disclosing or accepting any credential.
    address = b'\0agentcode-' + str(os.geteuid()).encode() + b'-' + hashlib.sha256(session).hexdigest().encode()
    until = time.monotonic() + 6
    while True:
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        try:
            listener.bind(address)
        except OSError as exc:
            listener.close()
            if exc.errno != errno.EADDRINUSE:
                raise
            conn = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            try:
                conn.settimeout(2)
                conn.connect(address)
                if not same_user(conn):
                    raise PermissionError('Invalid owner')
                conn.send(token)
                return conn
            except ConnectionRefusedError:
                conn.close()
                if time.monotonic() >= until:
                    raise
                time.sleep(.05)
                continue
        listener.listen(8)
        conn, active = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        if os.fork():
            listener.close()
            active.close()
            return conn
        try:
            conn.close()
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            os.setsid()
            with open(os.devnull, 'r+b') as sink:
                for fd in (0, 1, 2):
                    os.dup2(sink.fileno(), fd)
            serve(home, runtime, token, listener, active)
        finally:
            os._exit(0)


def relay(conn):
    pending = b''
    while True:
        ready = select.select([0, conn], [], [], GRACE + 2)[0]
        if not ready:
            return
        if conn in ready:
            reply = conn.recv(1024)
            if not reply:
                return
            print(reply.decode('ascii'), flush=True)
        if 0 in ready:
            chunk = os.read(0, 1024)
            if not chunk:
                return
            pending += chunk
            while b'\n' in pending:
                packet, pending = pending.split(b'\n', 1)
                if packet not in (b'ping', b'stop'):
                    return
                conn.send(packet)
                if packet == b'stop':
                    return
            if len(pending) > 8:
                return


def run():
    os.umask(0o077)
    signal.alarm(30)
    # Unbuffered: a stop or ping may follow in the very same pipe write.
    with os.fdopen(0, 'rb', 0, closefd=False) as stream:
        hello = stream.readline(512).strip()
    signal.alarm(0)
    token, session = hello, None
    if hello.startswith(b'{'):
        msg = json.loads(hello)
        token = msg['token'].encode()
        session = msg['id'].encode()
        if msg.get('v') != 2 or not re.fullmatch(b'[0-9a-fA-F]{64}', session):
            raise ValueError('Invalid session')
    if not re.fullmatch(b'[0-9a-fA-F]{64}', token):
        raise ValueError('Invalid token')
    arch = {'x86_64':'x64','amd64':'x64','aarch64':'arm64','arm64':'arm64'}.get(platform.machine().lower())
    if not arch or platform.system() != 'Linux':
        raise RuntimeError('Requires Linux x64 or arm64')
    home = Path.home().resolve()/'.agentcode/extension-host'
    home.mkdir(parents=True, exist_ok=True)
    runtime = install(home, arch)
    if session is None:
        serve(home, runtime, token)
        return
    with channel(home, runtime, session, token) as conn:
        relay(conn)


if __name__ == '__main__':
    try:
        run()
    except Exception as exc:
        message = str(exc) if isinstance(exc,RuntimeError) else 'SSH extension host setup failed ('+type(exc).__name__+')'
        print(json.dumps(dict(error=message)),flush=True)
