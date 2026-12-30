"""Synthetic payloads and isolated account homes. No provider processes or prompts."""
import base64
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import turn


def test():
    png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    cwd=Path.cwd()
    with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,{'USERPROFILE':tmp,'HOME':tmp}):
        home=Path.home()
        root=home/'sample workspace'
        root.mkdir()
        with subprocess.Popen([sys.executable,'-I','-u','files.py'],stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,text=True) as worker:
            def run(op,**kwargs):
                print(json.dumps(dict(id=1,op=op,root=str(root),**kwargs)),file=worker.stdin,flush=True)
                return json.loads(worker.stdout.readline())
            image=run('image',data=png)['value']
            assert run('previewImage',image=Path(image).name)['value']==png
            assert 'error' in run('image',data=base64.b64encode(b'RIFF1234WAVE').decode())
            worker.stdin.close()
            worker.wait(timeout=5)
        fixture=home/'agy'
        fixture.write_bytes(b'AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
        for provider,acp in [('agy',False),('agy',True),('claude',False),('codex',False)]:
            request=dict(agent=provider,profile='00000000-0000-4000-8000-000000000002',
                         profileHost='fixture',root=str(root),images=[image],input='test',
                         cmd=[provider,'--output-format','stream-json'])
            if acp:
                request.update(acp=True,cmd=['agy','acp'])
            elif provider=='agy':
                request['input']=json.dumps(dict(event='user',message=dict(content='test')))
            elif provider=='codex':
                request.update(rpc=True,cmd=['codex','app-server'])
            stream=SimpleNamespace(buffer=io.BytesIO(json.dumps(request).encode()))
            class Captured(Exception):
                pass
            def capture(req,*_):
                if provider=='agy':
                    assert Path.home()!=home
                if acp:
                    assert req['blocks'][1]==dict(type='image',mimeType='image/png',data=png)
                elif provider=='agy':
                    content=json.loads(req['input'])['message']['content']
                    assert '@'+image in content and Path(image).is_file()
                elif provider=='claude':
                    block=json.loads(req['input'])['message']['content'][1]
                    assert block['source']==dict(type='base64',media_type='image/png',data=png)
                else:
                    assert req['images']==[image]
                raise Captured
            with patch.dict(os.environ),patch('sys.stdin',stream),patch('shutil.which',return_value=str(fixture)),\
                 patch('turn.Changes',return_value=None),patch('turn.start_cli',capture),patch('turn.agy_stream',capture):
                try:
                    turn.main()
                except Captured:
                    pass
                else:
                    raise AssertionError('CLI handoff was never reached')
                finally:
                    os.chdir(cwd)
        for foreign in [root/'studio-other.png',home/'studio-other.png']:
            foreign.write_bytes(base64.b64decode(png))
            try:
                turn.prepare_attachments(dict(agent='agy',acp=True,input='test',images=[str(foreign)]),home)
                raise AssertionError('Unmanaged attachment accepted')
            except ValueError:
                pass
    print('PASS isolated upload, preview, AGY secondary stream and ACP, Claude and Codex handoff, invalid paths and RIFF')


if __name__=='__main__':
    test()
