"""One Linux owner per in-flight agent request. SSH channels are replaceable.
Only the first channel has the adapter and request. Reattach never starts a CLI.
"""
import base64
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


def main():
    header = json.loads(sys.stdin.buffer.readline())
    key = header['key']
    # Linux abstract socket names disappear when the owner dies. The random
    # capability itself is never in ssh argv, /proc/net/unix, or a disk file.
    address = '\x00agentcode.turn.' + hashlib.sha256(key.encode()).hexdigest()
    if header['generation'] == 1:
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(address)
        listener.listen(2)
        if not os.fork():
            try:
                os.setsid()
                with open(os.devnull, 'r+b') as null:
                    for fd in range(3):
                        os.dup2(null.fileno(), fd)
                supervise(listener, header)
            finally:
                os._exit(0)
        listener.close()
    with socket.socket(socket.AF_UNIX) as relay:
        try:
            relay.connect(address)
        except OSError:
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

