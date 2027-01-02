'''Linux only. Real relay, private temporary HOME, synthetic stdout. No SSH or agent.'''
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
import zlib

if not sys.platform.startswith('linux'):
    raise SystemExit('Run in Linux or WSL')

relay = Path(__file__).with_name('agent-lease.py').resolve()
start = b'{"message":"first"}\n'
preview = b'{"changes":[{"patch":"' + b'A' * 65536 + b'"}]}\n'
count = 2112
end = b'{"message":"final answer"}\n'
adapter = '''
import sys, time, os
inp = sys.stdin.buffer
assert inp.readline() == b'{}\\n'
with open('runs','a') as marker: marker.write('started\\n')
sys.stdout.buffer.write(%r)
assert inp.readline() == b'go\\n'
for _ in range(%d):
    sys.stdout.buffer.write(%r)
with open('waiting','w') as marker: marker.write('ok')
assert inp.readline() == b'finish\\n'
time.sleep(.25)
sys.stdout.buffer.write(%r)
''' % (start,count,preview,end)


def connect(generation, after):
    header = dict(durable=True, persistent=True, generation=generation, after=after, key=key)
    if generation == 1:
        header.update(adapter=base64.b64encode(zlib.compress(adapter.encode())).decode(),request='{}')
    p = subprocess.Popen([sys.executable,'-u',str(relay)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         cwd=home, env={**os.environ,'HOME':str(home)})
    send(p, header)
    assert p.stdout.readline()==b'R\n'
    return p


def send(p, msg):
    p.stdin.write(json.dumps(msg).encode()+b'\n')
    p.stdin.flush()


def chunk(p, pos):
    line = p.stdout.readline()
    assert line.startswith(('B%d ' % pos).encode()), line[:45]
    return base64.b64decode(line.split(b' ',1)[1])


def detach(p):
    p.stdin.close()
    p.stdout.close()
    p.wait(timeout=8)


def wait_for(marker):
    deadline = time.monotonic()+16
    while not marker.exists():
        if time.monotonic()>deadline:
            raise AssertionError('No completion marker: '+marker.name)
        if exit_path.exists() and marker!=exit_path:
            raise AssertionError('Premature owner exit: '+str(exit_path.read_bytes()))
        time.sleep(.03)


with tempfile.TemporaryDirectory() as tmp:
    home=Path(tmp)
    key=secrets.token_hex(32)
    folder=home/'.agcode'/'runs'
    filename=hashlib.sha256(('log:'+key).encode()).hexdigest()
    journal=folder/(filename+'.log')
    exit_path=folder/(filename+'.exit')
    first=connect(1,0)
    assert first.stdout.readline()==b'I0\n'
    assert chunk(first,0)==start
    send(first,['input',1,'go\n'])
    assert first.stdout.readline()==b'I1\n'
    detach(first)
    wait_for(home/'waiting')
    # Reconnect before completion, inside a partially received JSON line.
    pos=len(start)-3
    current=connect(2,pos)
    assert current.stdout.readline()==b'I1\n'
    before=hashlib.sha256(start[:pos])
    expected=hashlib.sha256(start)
    for _ in range(count):
        expected.update(preview)
    size=len(start)+len(preview)*count
    while pos<size:
        data=chunk(current,pos)
        before.update(data)
        pos+=len(data)
    assert pos==size and before.digest()==expected.digest()
    send(current,['input',2,'finish\n'])
    assert current.stdout.readline()==b'I2\n'
    detach(current)
    wait_for(exit_path)
    assert exit_path.read_bytes()==b'X0\n'
    assert (home/'runs').read_bytes()==b'started\n'
    assert journal.stat().st_size<size//8
    print('PASS offline, reconnect, single prompt, raw bytes',size,'stored',journal.stat().st_size)
    for legacy in [False,True]:
        if legacy:
            journal.write_bytes(start+end)
            size=len(start)
        final=connect(3,size-2)
        assert chunk(final,size-2)==b'}\n'+end
        assert final.stdout.readline()==b'X0\n'
        detach(final)
    print('PASS final answer after offline completion, compressed and legacy replay')
