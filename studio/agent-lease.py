"""One Linux owner per in-flight agent request. SSH channels are replaceable.
Only the first channel has the adapter and request. Reattach never starts a CLI.
"""
import base64
import gzip
from collections import deque
import hashlib
import hmac
import json
import os
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

LEASE = 180
BACKLOG = 16 * 1024 * 1024
BOOT = 'import sys,base64,zlib;exec(zlib.decompress(base64.b64decode(sys.stdin.buffer.readline())))'


def same_user(sock):
    return struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1] == os.getuid()


def shutdown(child):
    if child.poll() is not None:
        return
    # turn.py starts the CLI in its own session. Do not follow detached jobs
    # launched by tools or look up processes by name. Record only direct groups.
    groups = []
    try:
        with open('/proc/%d/task/%d/children' % (child.pid, child.pid)) as f:
            for pid in map(int, f.read().split()):
                if os.getpgid(pid) == pid:
                    groups.append(pid)
    except OSError:
        pass
    try:
        child.stdin.close()
        child.terminate()
        child.wait(timeout=2)
    except (OSError, subprocess.TimeoutExpired):
        pass
    for pid in groups + [child.pid]:
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    child.wait()


def supervise(listener, header):
    persistent = header['persistent']
    key = header['key']
    child = subprocess.Popen([sys.executable, '-u', '-c', BOOT], start_new_session=True,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        # Non-blocking I/O keeps the expiry clock independent of the client
        # and CLI, including when either has stopped draining its pipe.
        os.set_blocking(child.stdin.fileno(), False)
        pending = bytearray((header.pop('adapter') + '\n' + header.pop('request') + '\n').encode())
        output = child.stdout
        peer = None
        deadline = time.monotonic() + (LEASE if persistent else 45)
        stopping = None
        generation = sent = input_id = size = 0
        journal = deque()
        outgoing = bytearray()
        line = bytearray()
        result = None

        def detach():
            nonlocal peer
            if peer:
                peer.close()
                peer = None
            outgoing.clear()
            line.clear()

        while True:
            now = time.monotonic()
            if now >= deadline or stopping and now >= stopping:
                break
            # Backpressure a very large history query or disconnected stream
            # instead of losing its prefix or allocating unbounded memory.
            reads = [listener] + ([peer] if peer else [])
            if output and size < BACKLOG:
                reads.append(output)
            writes = ([peer] if peer and outgoing else []) + ([child.stdin] if pending else [])
            ready, writable, _ = select.select(reads, writes, [], 0.5)
            if listener in ready:
                channel, _ = listener.accept()
                try:
                    channel.settimeout(1)
                    if not same_user(channel):
                        continue
                    with channel.makefile('rb') as handshake:
                        auth = json.loads(handshake.readline(512))
                    if not hmac.compare_digest(auth['key'], key) or auth['generation'] <= generation:
                        continue
                    after = auth['after']
                    if after > sent or journal and after < journal[0][0] - 1:
                        continue
                    detach()
                    generation = auth['generation']
                    channel.setblocking(False)
                    peer = channel
                    outgoing.extend(b'R\n')
                    for n, packet in journal:
                        if n > after:
                            outgoing.extend(packet)
                    if result is not None:
                        outgoing.extend(result)
                    deadline = time.monotonic() + (LEASE if persistent else 45)
                except (OSError, ValueError, KeyError, TypeError):
                    pass
                finally:
                    if channel is not peer:
                        channel.close()
            if peer in writable:
                try:
                    del outgoing[:peer.send(outgoing)]
                except BlockingIOError:
                    pass
                except OSError:
                    detach()
            if peer in ready:
                try:
                    data = peer.recv(65536)
                except OSError:
                    data = b''
                if not data:
                    detach()
                else:
                    line.extend(data)
                    while b'\n' in line:
                        raw, _, line = line.partition(b'\n')
                        command = json.loads(raw)
                        deadline = time.monotonic() + (LEASE if persistent else 45)
                        if command[0] == 'done' and result is not None:
                            return
                        if command[0] == 'ack':
                            while journal and journal[0][0] <= command[1]:
                                size -= len(journal.popleft()[1])
                            outgoing.extend(b'P\n')
                        if command[0] == 'input':
                            if command[1] == input_id + 1:
                                input_id += 1
                                pending.extend(command[2].encode())
                                if command[2] == 'stop\n':
                                    stopping = time.monotonic() + 5
                            outgoing.extend(b'I%d\n' % input_id)
            if generation and not peer and not persistent:
                break
            if child.stdin in writable:
                try:
                    del pending[:os.write(child.stdin.fileno(), pending)]
                except BlockingIOError:
                    pass
                except BrokenPipeError:
                    pending.clear()
            if output in ready:
                data = os.read(output.fileno(), 65536)
                if not data:
                    output = None
                else:
                    sent += 1
                    packet = b'O%d ' % sent + base64.b64encode(data) + b'\n'
                    journal.append((sent, packet))
                    size += len(packet)
                    if peer:
                        outgoing.extend(packet)
            if not output and result is None and child.poll() is not None:
                result = b'X%d\n' % child.returncode
                if peer:
                    outgoing.extend(result)
            if len(outgoing) > BACKLOG + 262144 or len(line) > BACKLOG:
                break
    finally:
        listener.close()
        shutdown(child)


# Normal chat turns use a private per-user disk journal. No listening TCP
# port, system service, shell profile modification or always-on worker.
OFFLINE = 24 * 3600
RETENTION = 7 * 86400


def run_store():
    import stat
    path = os.path.expanduser('~')
    for part in ('.agcode', 'runs'):
        path = os.path.join(path, part)
        try:
            os.mkdir(path, 0o700)
        except FileExistsError:
            pass
        st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o022:
            raise PermissionError('Unsafe AgentCode folder')
    if st.st_mode & 0o077:
        raise PermissionError('AgentCode runs must be private')
    return path


def prune(path):
    import re
    done = []
    with os.scandir(path) as entries:
        for entry in entries:
            if not re.fullmatch('[0-9a-f]{64}[.]exit', entry.name):
                continue
            try:
                done.append((entry.stat(follow_symlinks=False).st_mtime, entry.path[:-5]))
            except OSError:
                pass
    used = 0
    for stamp, base in sorted(done, reverse=True):
        try:
            if os.path.exists(base+'.log'):
                used += os.stat(base+'.log').st_size
            if time.time()-stamp > RETENTION or used > 512*1024*1024:
                for suffix in ('.log', '.exit'):
                    try:
                        os.unlink(base+suffix)
                    except FileNotFoundError:
                        pass
        except OSError:
            pass
    # A host reboot may leave an incomplete journal. A live writer holds
    # an exclusive lock even if the agent hasn't printed anything for days.
    import fcntl
    with os.scandir(path) as entries:
        for entry in entries:
            if not re.fullmatch('[0-9a-f]{64}[.]log', entry.name):
                continue
            try:
                if time.time()-entry.stat(follow_symlinks=False).st_mtime > RETENTION and not os.path.exists(entry.path[:-4]+'.exit'):
                    with open(entry.path,'rb') as f:
                        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        os.unlink(entry.path)
            except OSError:
                pass


def packet(offset, data):
    return b'B%d ' % offset + base64.b64encode(data) + b'\n'


class TurnJournal:
    # The wire protocol counts bytes of decoded stdout. A relay can disappear
    # in the middle of a JSON line, so a reconnect must resume at that exact
    # byte, regardless of compression boundaries or previous acknowledgements.
    def __init__(self, log):
        self.path = log.name
        self.writer = gzip.GzipFile(filename='', fileobj=log, mode='wb', compresslevel=1, mtime=0)
        self.reader = None

    def append(self, data):
        self.writer.write(data)
        self.writer.flush()  # Z_SYNC_FLUSH makes the live prefix readable.

    def read(self, offset, length):
        if self.reader is None:
            self.reader = gzip.open(self.path, 'rb')
        if self.reader.tell() != offset:
            self.reader.seek(offset)
        data = self.reader.read1(length)
        if not data:
            raise EOFError('Incomplete turn journal')
        return data

    def finish(self):
        self.writer.close()
        if self.reader:
            self.reader.close()
            self.reader = None


def durable_owner(listener, header, base, log, mask):
    # The owner is the only writer. The adapter and prompt never go into
    # the journal. Readers replay from a byte offset, including partial lines.
    journal = TurnJournal(log)
    os.umask(mask)
    child = subprocess.Popen([sys.executable, '-u', '-c', BOOT], start_new_session=True,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    os.umask(0o077)
    code = 125
    try:
        os.set_blocking(child.stdin.fileno(), False)
        pending = bytearray((header.pop('adapter')+'\n'+header.pop('request')+'\n').encode())
        deadline = time.monotonic()+OFFLINE
        stopping = None
        peer = None
        cursor = total = generation = control = 0
        line, outgoing = bytearray(), bytearray()
        while True:
            now = time.monotonic()
            if now >= deadline or stopping and now >= stopping:
                code = 124
                break
            if peer and cursor < total and len(outgoing) < 131072:
                data = journal.read(cursor, min(65536,total-cursor))
                outgoing.extend(packet(cursor, data))
                cursor += len(data)
            ready, writable, _ = select.select(
                [listener,child.stdout]+([peer] if peer else []),
                ([peer] if peer and outgoing else [])+([child.stdin] if pending else []),
                [], min(30, max(0, (stopping or deadline)-now)))
            if listener in ready:
                sock, _ = listener.accept()
                try:
                    sock.settimeout(1)
                    if not same_user(sock):
                        continue
                    with sock.makefile('rb') as stream:
                        auth = json.loads(stream.readline(512))
                    if not hmac.compare_digest(auth['key'], header['key']) or auth['generation'] <= generation:
                        continue
                    if not 0 <= auth['after'] <= total:
                        continue
                    if peer:
                        peer.close()
                    peer = sock
                    peer.setblocking(False)
                    generation, cursor = auth['generation'], auth['after']
                    line.clear()
                    outgoing[:] = b'R\nI%d\n' % control
                    deadline = time.monotonic()+OFFLINE
                except (OSError,ValueError,KeyError,TypeError):
                    pass
                finally:
                    if sock is not peer:
                        sock.close()
            if peer in writable:
                try:
                    del outgoing[:peer.send(outgoing)]
                except BlockingIOError:
                    pass
                except OSError:
                    peer.close()
                    peer = None
            if peer in ready:
                try:
                    data = peer.recv(65536)
                except OSError:
                    data = b''
                if not data:
                    peer.close()
                    peer = None
                else:
                    deadline = time.monotonic()+OFFLINE
                    line.extend(data)
                    while b'\n' in line:
                        raw, _, line = line.partition(b'\n')
                        cmd = json.loads(raw)
                        if cmd[0]=='ack':
                            outgoing.extend(b'P\n')
                        elif cmd[0]=='input':
                            if cmd[1]==control+1:
                                control += 1
                                pending.extend(cmd[2].encode())
                                if cmd[2]=='stop\n':
                                    stopping = time.monotonic()+5
                            outgoing.extend(b'I%d\n' % control)
                    if len(line)+len(outgoing)+len(pending)>BACKLOG:
                        break
            if child.stdin in writable:
                try:
                    del pending[:os.write(child.stdin.fileno(),pending)]
                except BlockingIOError:
                    pass
                except BrokenPipeError:
                    pending.clear()
            if child.stdout in ready:
                data = os.read(child.stdout.fileno(),65536)
                if not data:
                    code = child.wait(timeout=5)
                    break
                # A busy log or repeated workspace preview must never kill
                # the CLI. Prune completed journals by compressed disk usage.
                journal.append(data)
                if peer and cursor == total and len(outgoing) < 131072:
                    outgoing.extend(packet(cursor, data))
                    cursor += len(data)
                total += len(data)
    finally:
        shutdown(child)
        journal.finish()
        result = b'X%d\n' % code
        with open(base+'.exit','xb') as f:
            f.write(result)
        listener.close()
        if peer:
            try:
                peer.settimeout(5)
                peer.sendall(outgoing)
                if cursor < total:
                    with gzip.open(base+'.log','rb') as saved:
                        saved.seek(cursor)
                        while cursor < total:
                            data = saved.read(min(65536,total-cursor))
                            if not data:
                                raise OSError('Incomplete turn journal')
                            peer.sendall(packet(cursor,data))
                            cursor += len(data)
                peer.sendall(result)
            except OSError:
                pass
            peer.close()


def replay(base, offset):
    try:
        with open(base+'.exit','rb') as f:
            result=f.read(32)
        # Finished turns from older releases are plain NDJSON.
        with open(base+'.log','rb') as raw:
            compressed = raw.read(2) == b'\x1f\x8b'
        with (gzip.open if compressed else open)(base+'.log','rb') as log:
            log.seek(offset)
            sys.stdout.buffer.write(b'R\n')
            while True:
                data=log.read(65536)
                if not data:
                    break
                sys.stdout.buffer.write(packet(offset,data))
                offset+=len(data)
            sys.stdout.buffer.write(result)
            sys.stdout.buffer.flush()
    except FileNotFoundError:
        print('G',flush=True)


def main():
    header = json.loads(sys.stdin.buffer.readline())
    key = header['key']
    # Linux abstract socket names disappear when the owner dies. The random
    # capability itself is never in ssh argv, /proc/net/unix, or a disk file.
    address = '\x00agentcode.turn.' + hashlib.sha256(key.encode()).hexdigest()
    durable = header.get('durable') and header['persistent']
    if durable:
        mask = os.umask(0o077)
        store = run_store()
        base = os.path.join(store, hashlib.sha256(('log:'+key).encode()).hexdigest())
    if header['generation'] == 1:
        if durable:
            prune(store)
            import fcntl
            log = open(base+'.log','x+b',buffering=0)
            fcntl.flock(log, fcntl.LOCK_EX | fcntl.LOCK_NB)
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(address)
        listener.listen(2)
        if not os.fork():
            try:
                os.setsid()
                with open(os.devnull, 'r+b') as null:
                    for fd in range(3):
                        os.dup2(null.fileno(), fd)
                if durable:
                    durable_owner(listener, header, base, log, mask)
                else:
                    supervise(listener, header)
            finally:
                os._exit(0)
        listener.close()
    with socket.socket(socket.AF_UNIX) as relay:
        try:
            relay.connect(address)
        except OSError:
            if durable:
                return replay(base,header['after'])
            print('G', flush=True)
            return
        if not same_user(relay):
            return
        relay.sendall(json.dumps({k: header[k] for k in ('key','generation','after')}).encode()+b'\n')
        # Wait for authentication before forwarding any controls.
        if relay.recv(2, socket.MSG_WAITALL) != b'R\n':
            return
        print('R', flush=True)

        def controls():
            try:
                for line in sys.stdin.buffer:
                    relay.sendall(line)
            except OSError:
                pass
            finally:
                try:
                    relay.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

        threading.Thread(target=controls, daemon=True).start()
        # The detached owner has its own expiry, so the old SSH proxy must
        # not stick around in a blocking write if sshd stops reading stdout.
        os.set_blocking(1, False)
        while True:
            data = relay.recv(65536)
            if not data:
                return
            offset = 0
            while offset < len(data):
                if not select.select([], [1], [], 35)[1]:
                    return
                try:
                    offset += os.write(1, data[offset:])
                except BlockingIOError:
                    continue


if __name__ == '__main__':
    try:
        main()
    except ConnectionError:
        pass
    # stdin is still owned by the relay reader on a superseded channel.
    # All stdout frames were unbuffered. Avoid waiting for this dead SSH leg.
    os._exit(0)

