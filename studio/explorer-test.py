"""Run the real file protocol in a throwaway local home or on an isolated Linux test."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

with tempfile.TemporaryDirectory() as d:
    home=Path(d).resolve()
    root=home/'project'
    root.mkdir()
    sibling=home/'other'
    sibling.mkdir()
    (sibling/'keep.txt').write_bytes(b'keep')
    command=[sys.executable,'-I','-u',str(Path(__file__).with_name('files.py'))]
    child=subprocess.Popen(command,env=dict(os.environ,USERPROFILE=d,HOME=d),
                           stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    def call(op,path,fail=False,workspace=root,**rest):
        child.stdin.write(json.dumps(dict(host='fixture',root=str(workspace),op=op,id='test',path=path,**rest))+'\n')
        child.stdin.flush()
        reply=json.loads(child.stdout.readline())
        assert ('error' in reply)==fail,(op,path,reply)
        return reply.get('value')
    try:
        call('mkdir','/source')
        call('mkdir','/source/내 코드')
        call('mkdir','/source/내 코드',fail=True)
        original=root/'source/내 코드'/'test.py'
        original.write_bytes(b'ok')
        call('rename','/source/내 코드',to='/source/new')
        call('mkdir','/source/existing')
        call('rename','/source/new',to='/source/existing',fail=True)
        assert (root/'source/new/test.py').read_bytes()==b'ok'
        assert (root/'source/existing').is_dir()
        call('trash','/source/new',fail=True,recursive=False)
        item=call('trash','/source/new',recursive=True)
        trash=Path(item['location'])
        receipt=item['receipt']
        assert not (root/'source/new').exists() and (trash/'item/test.py').read_bytes()==b'ok'
        call('restore','/source/new',receipt=receipt,workspace=sibling,fail=True)
        call('restore','/source/alternate',receipt=receipt,fail=True)
        call('restore','/source/new',receipt='../outside',fail=True)
        call('mkdir','/source/new')
        call('restore','/source/new',receipt=receipt,fail=True)
        call('rename','/source/new',to='/replacement')
        call('restore','/source/new',receipt=receipt)
        assert not trash.exists() and (root/'source/new/test.py').read_bytes()==b'ok'
        item=call('trash','/source/new/test.py')
        call('restore','/source/new/test.py',receipt=item['receipt'])
        assert (root/'source/new/test.py').read_bytes()==b'ok'
        for bad in ('','/','/..','/source/..','/../other','/.','/source/../source/new','//host/share','/.agentcode/trash'):
            call('trash',bad,recursive=True,fail=True)
            call('rename','/source/new',to=bad,fail=True)
        try:
            (root/'link').symlink_to(root/'source',target_is_directory=True)
            (root/'outside').symlink_to(sibling,target_is_directory=True)
        except OSError:
            print('Symlink creation unavailable in this fixture')
        else:
            for alias in ('/link','/link/new','/outside','/outside/keep.txt'):
                call('trash',alias,fail=True,recursive=True)
                call('rename',alias,to='/renamed',fail=True)
                call('rename','/source/new',to=alias,fail=True)
            call('mkdir','/outside/x',fail=True)
            print('PASS symlink isolation')
        assert (sibling/'keep.txt').read_bytes()==b'keep'
        assert (root/'source/new/test.py').read_bytes()==b'ok'
        print('PASS private fixture mkdir, rename, file/folder trash, restore and collision protection')
    finally:
        child.stdin.close()
        assert child.wait(timeout=5)==0
