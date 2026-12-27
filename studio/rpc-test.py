"""Protocol regression test with an in-process fixture. Never starts any provider."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

def send(**msg):
    print(json.dumps(msg),flush=True)

def receive():
    return json.loads(input())

def fixture():
    assert sys.argv[-3:]==['-c','thread_unload_delay_secs=0','app-server']
    assert receive()['method']=='initialize'
    send(id=1,result={})
    assert receive()['method']=='initialized'
    start=receive()
    assert start['method']=='thread/start'
    assert start['params']['sandbox']=='workspace-write'
    send(id=6,result={'thread':{'id':'fake-thread'}})
    turn=receive()
    assert turn['method']=='turn/start'
    assert turn['params']['model']=='mock-model'
    assert turn['params']['effort']=='high'
    assert turn['params']['input'][1]['type']=='localImage'
    send(id=7,result={})
    send(id=81,method='item/commandExecution/requestApproval',params={'command':'test fixture'})
    assert receive()=={'id':81,'result':{'decision':'accept'}}
    pathlib.Path('sample.py').write_text('a = 3\n')
    cmd=dict(type='commandExecution',id='foo',command='cat sample.py')
    send(method='item/started',params={'item':cmd})
    send(method='item/agentMessage/delta',params={'delta':'File '})
    send(method='item/completed',params={'item':{'type':'agentMessage','text':'File updated'}})
    send(method='item/completed',params={'item':cmd})
    send(method='item/completed',params={'item':{'type':'imageGeneration','id':'image1','status':'completed',
         'savedPath':'C:/project/a b.png'}})
    send(method='turn/completed',params={'turn':{'status':'completed'}})
    assert receive()==dict(id=8,method='thread/unsubscribe',params=dict(threadId='fake-thread'))
    assert sys.stdin.read()==''
    pathlib.Path('.released').touch()

if __name__=='__main__':
    if '--fixture' in sys.argv:
        fixture()
    else:
        with tempfile.TemporaryDirectory() as root:
            pathlib.Path(root,'sample.py').write_text('a = 2\n')
            child=subprocess.Popen([sys.executable,'-I','-u','turn.py'],stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE,text=True)
            params=dict(cmd=[sys.executable,'-I','-u',os.path.abspath(__file__),'--fixture','app-server'],
                        root=root,rpc=True,model='mock-model',effort='high',prompt='sample',
                        images=['test.png'])
            print(json.dumps(params),file=child.stdin,flush=True)
            events=[]
            for line in child.stdout:
                message=json.loads(line)
                events.append(message)
                if 'approval' in message:
                    print(json.dumps(dict(id=81,decision='accept')),file=child.stdin,flush=True)
            assert child.wait(timeout=6)==0, events
            assert pathlib.Path(root,'.released').exists()
            assert {'message':'File updated'} in events
            assert {'message':'![Generated image](C:/project/a%20b.png)'} in events
            assert [e['activity']['textOffset'] for e in events if 'activity' in e]==[0,0,12]
            assert {'delta':'File '} in events
            assert {'clear':81} in events
            assert any(c['file']=='sample.py' and '+a = 3' in c['patch'] for e in events for c in e.get('changes',[]))
            print('PASS RPC model/effort, image, approval, stream, diff, immediate unload, unsubscribe before EOF')

