"""Linux PTY owner + replaceable SSH transport. Credentials only travel on stdin."""
import base64
import errno
import fcntl
import hmac
import json
import os
import pty
import re
import select
import signal
import socket
import struct
import sys
import termios
import time

LEASE = 180
HISTORY = 512 * 1024


def packet(**data):
    return json.dumps(data, separators=(',', ':')).encode() + b'\n'


def resize(fd, req):
    rows, cols = req.get('rows'), req.get('cols')
    if isinstance(rows, int) and 1 < rows < 500 and isinstance(cols, int) and 1 < cols < 1000:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def spawn(req, listener, link):
    pid, master = pty.fork()
    if pid == 0:
        listener.close()
        link.close()
        try:
            resize(0, req)
            os.environ.update(TERM='xterm-256color', COLORTERM='truecolor')
            argv = req['argv']
            os.execvp(argv[0], argv)
        finally:
            os._exit(127)
    os.set_blocking(master, False)
    return pid, master


def shutdown(pid, master):
    # Only the shell session and the foreground process group on its PTY.
    try:
        foreground = os.tcgetpgrp(master)
        if foreground > 0 and os.getsid(foreground) == pid:
            os.killpg(foreground, signal.SIGHUP)
    except OSError:
        pass
    os.close(master)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(pid, sig)
        except ProcessLookupError:
            pass
        for _ in range(10):
            if os.waitpid(pid, os.WNOHANG)[0]:
                return
            time.sleep(.05)


def authenticate(candidate, secret, generation):
    candidate.settimeout(1)
    peer_uid = struct.unpack('3i', candidate.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
    if peer_uid != os.getuid():
        return
    # A new link sends no payload until it receives ready.
    with candidate.makefile('rb') as file:
        data = json.loads(file.readline(65536))
    if hmac.compare_digest(data['token'], secret) and data['generation'] > generation:
        return data


def own(listener, secret):
    link = master = pid = None
    generation = 0
    history = bytearray()
    end = 0
    incoming = outgoing = pending = b''
    deadline = time.monotonic() + LEASE
    try:
        while time.monotonic() < deadline:
            reads = [listener]
            writes = []
            if master is not None:
                reads.append(master)
                if pending:
                    writes.append(master)
            if link:
                reads.append(link)
                if outgoing or cursor < end:
                    writes.append(link)
            readable, writable, _ = select.select(reads, writes, [], 1)
            if listener in readable:
                candidate, _ = listener.accept()
                try:
                    req = authenticate(candidate, secret, generation)
                except (OSError, ValueError, TypeError, KeyError):
                    req = None
                if not req:
                    candidate.close()
                    continue
                if req.get('closing'):
                    candidate.close()
                    return
                if link:
                    link.close()
                link = candidate
                link.setblocking(False)
                generation = req['generation']
                if pid is None:
                    pid, master = spawn(req, listener, link)
                resize(master, req)
                cursor = max(end - len(history), min(req['offset'], end))
                incoming = b''
                outgoing = packet(ready=True, offset=cursor)
                deadline = time.monotonic() + LEASE
                continue
            if master in writable:
                try:
                    pending = pending[os.write(master, pending):]
                except BlockingIOError:
                    pass
            if master in readable:
                try:
                    data = os.read(master, 32768)
                except OSError as exc:
                    if exc.errno != errno.EIO:
                        raise
                    data = b''
                if not data:
                    break
                end += len(data)
                history.extend(data)
                if len(history) > HISTORY:
                    del history[:-HISTORY]
            try:
                if link in readable:
                    data = link.recv(65536)
                    if not data:
                        raise ConnectionError()
                    incoming += data
                    while b'\n' in incoming:
                        line, incoming = incoming.split(b'\n', 1)
                        req = json.loads(line)
                        deadline = time.monotonic() + LEASE
                        if req.get('close'):
                            return
                        if 'input' in req:
                            pending += req['input'].encode('utf8', 'replace')
                        elif req.get('ping'):
                            outgoing += packet(pong=True)
                        else:
                            resize(master, req)
                    if len(incoming) > 2**21 or len(pending) > 2**22:
                        raise ConnectionError()
                if link in writable:
                    if not outgoing and cursor < end:
                        cursor = max(cursor, end - len(history))
                        start = cursor - end + len(history)
                        chunk = history[start:start+16384]
                        outgoing = packet(offset=cursor, data=base64.b64encode(chunk).decode())
                        cursor += len(chunk)
                    if outgoing:
                        outgoing = outgoing[link.send(outgoing):]
            except BlockingIOError:
                continue
            except (OSError, ValueError):
                link.close()
                link = None
        if link:
            # Preserve final output, then distinguish shell exit from a transport drop.
            link.settimeout(1)
            link.sendall(outgoing)
            if cursor < end:
                start = max(0, cursor - end + len(history))
                link.sendall(packet(offset=end-len(history)+start, data=base64.b64encode(history[start:]).decode()))
            code = 0
            if pid:
                for _ in range(10):
                    ended, status = os.waitpid(pid, os.WNOHANG)
                    if ended:
                        pid = None
                        code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
                        break
                    time.sleep(.01)
            link.sendall(packet(exit=code))
    finally:
        listener.close()
        if link:
            link.close()
        if pid:
            shutdown(pid, master)
        elif master is not None:
            os.close(master)


def main():
    request = sys.stdin.buffer.readline(65536)
    req = json.loads(request)
    if not all(re.fullmatch('[0-9a-f]{32}', req[name]) for name in ('id', 'token')):
        return
    # No on-disk socket, pidfile, credentials or persistent shell wrapper.
    address = '\0agentcode-pty-' + str(os.getuid()) + '-' + req['id']
    if req['create']:
        listener = socket.socket(socket.AF_UNIX)
        try:
            listener.bind(address)
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE:
                raise
        else:
            listener.listen(4)
            if not os.fork():
                os.setsid()
                with open(os.devnull, 'r+b') as null:
                    for fd in (0, 1, 2):
                        os.dup2(null.fileno(), fd)
                try:
                    own(listener, req['token'])
                finally:
                    os._exit(0)
        listener.close()
    with socket.socket(socket.AF_UNIX) as link:
        try:
            link.connect(address)
        except ConnectionRefusedError:
            sys.stdout.buffer.write(packet(expired=True))
            return
        link.sendall(request)
        # A half-open TCP path must not leave a wedged relay on the server.
        signal.alarm(LEASE + 10)
        if req.get('closing'):
            link.recv(1)
            return
        while True:
            readable, _, _ = select.select([0, link], [], [], LEASE + 5)
            if not readable:
                return
            if link in readable:
                data = link.recv(65536)
                if not data:
                    return
                sys.stdout.buffer.write(data)
            if 0 in readable:
                data = os.read(0, 65536)
                if not data:
                    return
                signal.alarm(LEASE + 10)
                link.sendall(data)


if __name__ == '__main__':
    main()
