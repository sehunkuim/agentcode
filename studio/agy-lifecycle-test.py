"""Linux only. Exercise the turn adapter with a disposable NDJSON CLI, never a provider."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import time
from uuid import uuid4


fixture = r"""
import json,os,sys,time,subprocess
from pathlib import Path

def send(**event):
    print(json.dumps(event),flush=True)

sid=sys.argv[1]
path=Path.home()/'.gemini'/'antigravity-cli'/'brain'/sid/'.system_generated'/'logs'/'transcript.jsonl'
path.parent.mkdir(parents=True,exist_ok=True)
child=None
try:
    for line in sys.stdin:
        prompt=json.loads(line)['message']['content']
        send(conversation_id=sid)
        if prompt=='fast':
            send(step_update=dict(step_type='agent_response',text_delta='first'))
            send(step_update=dict(step_type='tool',step_index=10,tool_name='run_command',state='DONE'))
            send(event='result',result=dict(conversation_id=sid,response='last',status='OK'))
            continue
        if prompt=='third':
            send(step_update=dict(step_type='agent_response',text_delta='one\ntwo\n'))
            with path.open('a') as log:
                print(json.dumps(dict(source='USER_EXPLICIT',type='USER_INPUT',content=prompt)),file=log)
                for text in ('one','two','three'):
                    print(json.dumps(dict(source='MODEL',type='PLANNER_RESPONSE',status='DONE',content=text)),file=log)
            send(step_update=dict(step_type='tool',step_index=10,tool_name='schedule',state='ACTIVE'))
            time.sleep(.5)
            for chunk in ('thr','ee'):
                send(step_update=dict(step_type='agent_response',text_delta=chunk))
            send(event='result',result=dict(conversation_id=sid,response='three',status='OK'))
            continue
        if prompt=='train':
            send(step_update=dict(step_type='tool',step_index=1,tool_name='run_command',state='ACTIVE'))
            child=subprocess.Popen([sys.executable,'-c','import time;from pathlib import Path;time.sleep(4);Path("done").touch()'])
            send(step_update=dict(step_type='tool',step_index=1,tool_name='run_command',state='DONE',
                                  tool_info=dict(output='Running in background')))
        if prompt in ('timer','stop','final','download','multi'):
            tool='run_command' if prompt=='download' else 'schedule'
            with path.open('a') as log:
                for row in [dict(source='USER_EXPLICIT',type='USER_INPUT',content='<USER_REQUEST>\n'+prompt+'\n</USER_REQUEST>\n<ADDITIONAL_METADATA>demo</ADDITIONAL_METADATA>'),
                            dict(source='MODEL',type='PLANNER_RESPONSE',status='DONE',tool_calls=[dict(name=tool)]),
                            dict(source='MODEL',type='PLANNER_RESPONSE',status='DONE',thinking='do not forward',content='sample reply')]:
                    print(json.dumps(row),file=log)
            send(step_update=dict(step_type='tool',step_index=2,tool_name=tool,state='ACTIVE',
                                  tool_info=dict(parameters=dict(DurationSeconds='240',Prompt='do not forward'))))
            if prompt=='multi':
                time.sleep(.4)
                send(step_update=dict(step_type='tool',step_index=3,tool_name='run_command',state='ACTIVE'))
                with path.open('a') as log:
                    print(json.dumps(dict(type='SYSTEM_MESSAGE',source='SYSTEM')),file=log)
                    print(json.dumps(dict(source='MODEL',type='PLANNER_RESPONSE',status='DONE',content='another reply')),file=log)
                time.sleep(2.4)
                send(event='result',result=dict(conversation_id=sid,response='another reply',status='OK'))
                continue
            time.sleep(3)
            for delta in (() if prompt=='final' else ('sample ','reply',' extra')):
                send(step_update=dict(step_type='agent_response',text_delta=delta))
            send(step_update=dict(step_type='tool',step_index=2,tool_name=tool,state='DONE'))
        send(event='result',result=dict(conversation_id=sid,response=('sample reply extra' if prompt in ('timer','final','download') else str(os.getpid())),status='OK'))
finally:
    if child and child.poll() is None:
        child.terminate()
        child.wait()
"""

def run(adapter):
    with tempfile.TemporaryDirectory() as path:
        root=Path(path)
        cli=root/'fixture.py'
        cli.write_text(fixture)
        bridge=root/'turn.py'
        bridge.write_text(adapter)
        sid=str(uuid4())

        def ask(prompt,resume=True,mode='full'):
            args=[sys.executable,str(cli),sid,'--input-format','stream-json','--output-format','stream-json','--mode',mode]
            if resume:args+=['--conversation',sid]
            env={**os.environ,'HOME':path,'USERPROFILE':path}
            req=dict(cmd=args,root=path,agent='agy',profileHost='fixture',isBot=True,
                     input=json.dumps(dict(event='user',message=dict(content=prompt)))+'\n')
            events=[]
            proc=subprocess.Popen([sys.executable,'-I','-u',str(bridge)],cwd=path,env=env,
                                  stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
            with proc:
                print(json.dumps(req),file=proc.stdin,flush=True)
                for line in proc.stdout:
                    event=json.loads(line)
                    events.append(event)
                    if prompt in ('stop','timer','final','download') and event.get('data',{}).get('step_update',{}).get('text_delta'):
                        if not any(e.get('data',{}).get('step_update',{}).get('text_delta') for e in events[:-1]):
                            assert event['data']['step_update']['text_delta']=='sample reply'
                    if prompt=='stop' and event.get('data',{}).get('step_update',{}).get('text_delta'):
                        print('stop',file=proc.stdin,flush=True)
                assert not proc.wait(timeout=6) or prompt=='stop'
            assert 'do not forward' not in str(events),[list(e) for e in events if 'do not forward' in str(e)]
            if prompt in ('third','fast'):
                steps=[e.get('data',{}).get('step_update',{}) for e in events]
                text=''.join(s.get('text_delta','') for s in steps)
                if prompt=='third':
                    assert text=='one\ntwo\n\nthree',repr(text)
                    assert any(s.get('from_transcript') for s in steps)
                else:assert text=='first\n\nlast',repr(text)
                return
            if prompt in ('timer','stop','final','download','multi'):
                activity=next(e['activity'] for e in events if 'activity' in e)
                if prompt=='download':assert activity['type']=='commandExecution'
                else:assert activity['durationSeconds']==240
                text=''.join(e.get('data',{}).get('step_update',{}).get('text_delta','') for e in events)
                assert text==('sample reply\n\nanother reply' if prompt=='multi' else 'sample reply' if prompt=='stop' else 'sample reply extra'),repr(text)
                return
            pid=next(int(e['data']['result']['response']) for e in events if e.get('data',{}).get('event')=='result')
            return pid,any(e.get('background') for e in events)

        pid,kept=ask('train',False)
        if '--baseline' in sys.argv:
            assert not kept and ask('status')[0]!=pid and not (root/'done').exists()
            print('Reproduced: CLI restarted and its background child was terminated')
            return
        assert kept and ask('status')==(pid,True)
        other,kept=ask('status',mode='plan')
        assert other!=pid and not kept
        print('PASS same conversation reused CLI, separate permissions isolated')
        ask('timer')
        for _ in range(50):
            if (root/'done').exists():break
            time.sleep(.1)
        assert (root/'done').exists()
        print('PASS job completed across turns, scheduled reply shown once')
        ask('download')
        print('PASS background download reply before tool exit, no duplicate deltas')
        ask('fast')
        ask('third')
        print('PASS fast result, three answers with mixed separators and late stream echo')
        ask('multi')
        print('PASS subsequent background answer shown once')
        ask('final')
        ask('stop')
        print('PASS stop retains reply before timer expires')
        for _ in range(36):
            if not Path('/proc',str(pid)).exists():break
            time.sleep(.5)
        assert not Path('/proc',str(pid)).exists()
        print('PASS idle CLI released')

def probe(worker):
    """Exercise same-conversation process matching and unchanged-log expiry."""
    from datetime import datetime, timezone
    import hashlib
    with tempfile.TemporaryDirectory() as folder:
        root=Path(folder)
        (root/'files.py').write_text(worker)
        sid=str(uuid4())
        path=root/'.gemini'/'antigravity-cli'/'brain'/sid/'.system_generated'/'logs'/'transcript.jsonl'
        path.parent.mkdir(parents=True)
        now=datetime.now(timezone.utc)
        prompt='run the job'
        records=[dict(source='USER_EXPLICIT',type='USER_INPUT',content=prompt,created_at=now.isoformat())]
        for step,duration in [(4,20),(5,21)]:
            records.append(dict(type='GENERIC',step_index=step,status='RUNNING',
                content=f'background task id: {sid}/task-{step}\nTask Description: OMP_NUM_THREADS=4 /bin/sleep {duration}'))
        path.write_text(''.join(json.dumps(row)+'\n' for row in records))
        (root/'agy').symlink_to(sys.executable)
        # The CLI owns a real disposable child. No provider or credentials.
        script="import subprocess;p=subprocess.Popen(['/bin/sleep','20']);print(p.pid,flush=True);input();p.terminate();p.wait();print('done',flush=True)"
        opts=dict(text=True,cwd=folder,env={**os.environ,'HOME':folder},stdin=subprocess.PIPE,stdout=subprocess.PIPE)
        with subprocess.Popen([str(root/'agy'),'-c',script,'--conversation',sid],**opts) as cli, \
             subprocess.Popen([sys.executable,'-I','-u','files.py'],**opts) as files:
            pid=int(cli.stdout.readline())
            req=dict(op='agyReplies',ref=sid,turns=[dict(hash=hashlib.sha256(prompt.encode()).hexdigest(),time=int(now.timestamp()*1000))])
            def read(step):
                print(json.dumps(dict(req,id='test',liveStep=step)),file=files.stdin,flush=True)
                return json.loads(files.stdout.readline())['value']
            try:
                assert not read(5)['live'].get('pid')
                first=read(4)
                assert first['live']['pid']==pid
                req['stamp']=first['stamp']
                assert read(4)==dict(stamp=req['stamp'],live=dict(step=4,pid=pid))
            finally:
                print('done',file=cli.stdin,flush=True)
                assert cli.stdout.readline().strip()=='done'
            assert read(4)==dict(stamp=req['stamp'],live=dict(step=4))
        print('PASS matching live PID, other command excluded, unchanged transcript after exit')


if __name__=='__main__':
    probe(Path(__file__).with_name('files.py').read_text(encoding='utf8'))
    run(Path(__file__).with_name('turn.py').read_text(encoding='utf8'))
