"""One SSH stdio channel owns one Jupyter kernel. Never listen on a public port."""
import json
import os
from pathlib import Path
import queue
import shutil
import sys
import threading
import time


def send(**fields):
    print(json.dumps(fields, ensure_ascii=True), flush=True)


def main():
    config = json.loads(sys.stdin.buffer.readline())
    root = Path(config['root']).resolve(strict=True)
    cwd = (root / config['directory']).resolve(strict=True)
    cwd.relative_to(root)
    try:
        from jupyter_client import KernelManager
        from jupyter_client.kernelspec import KernelSpecManager
    except ImportError:
        send(setup=True, error='SSH 서버에 Jupyter가 없습니다. 전용 환경을 설치하세요.')
        return
    specs = KernelSpecManager().get_all_specs()
    kernels = {}
    for name, entry in specs.items():
        spec = entry['spec']
        if spec.get('language','').lower() != 'python' or not spec.get('argv'):
            continue
        exe = spec['argv'][0]
        if exe in ('python','python3'):
            exe = sys.executable
        if shutil.which(exe):
            kernels[name] = (spec.get('display_name') or name, exe)
    if Path(sys.prefix) == Path.home()/'.agcode/jupyter':
        kernels['agentcode-ssh'] = ('Python (AgentCode)', sys.executable)
        if kernels.get('python3', ('',''))[1] == sys.executable:
            kernels.pop('python3')
    for target in ('.venv','venv'):
        exe = root / target / 'bin/python'
        if os.access(exe,os.X_OK) and any((exe.parent.parent/'lib').glob('python*/site-packages/ipykernel')):
            kernels['project-'+target] = (target, str(exe))
    if not kernels:
        send(setup=True,error='SSH 서버에 사용할 수 있는 Python 커널이 없습니다.')
        return
    if not config.get('kernel'):
        send(kernels=[dict(id=k,label=v[0],python=v[1]) for k,v in kernels.items()])
        return
    name = config['kernel']
    if name not in kernels:
        raise ValueError('SSH 커널을 찾지 못했습니다. 커널 목록을 다시 여세요.')
    km = KernelManager(kernel_name=name if name in specs else 'python3')
    if name=='agentcode-ssh' or name.startswith('project-') and name not in specs:
        km.kernel_spec.argv = [kernels[name][1], '-m', 'ipykernel_launcher', '-f', '{connection_file}']
    requests = queue.Queue()
    closed = threading.Event()

    def read():
        try:
            for raw in sys.stdin.buffer:
                packet = json.loads(raw)
                if packet.get('interrupt'):
                    if km.has_kernel:
                        km.interrupt_kernel()
                elif packet.get('close'):
                    break
                else:
                    requests.put(packet)
        finally:
            closed.set()
            requests.put(None)

    km.start_kernel(cwd=str(cwd))
    client = km.client()
    try:
        threading.Thread(target=read,daemon=True).start()
        client.start_channels()
        client.wait_for_ready(timeout=35)
        send(ready=True)
        while not closed.is_set():
            job = requests.get()
            if not job:
                break
            msg_id = client.execute(job['code'], allow_stdin=False, stop_on_error=True)
            success = True
            while not closed.is_set():
                try:
                    msg = client.get_iopub_msg(timeout=1)
                except queue.Empty:
                    if not km.is_alive():
                        raise RuntimeError('SSH 커널이 종료됐습니다.')
                    continue
                if msg['parent_header'].get('msg_id') != msg_id:
                    continue
                kind, body = msg['msg_type'], msg['content']
                if kind == 'status' and body.get('execution_state') == 'idle':
                    break
                if kind == 'error':
                    success = False
                if kind in ('execute_input','stream','display_data','execute_result','update_display_data','error','clear_output'):
                    send(kind=kind,body=body)
            if closed.is_set():
                break
            reply = client.get_shell_msg(timeout=10)
            send(done=success and reply['content']['status']=='ok')
    finally:
        client.stop_channels()
        km.shutdown_kernel(now=True)


try:
    main()
except Exception as exc:
    send(error='SSH Jupyter · '+str(exc)[:300])
