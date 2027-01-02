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

def phase_test(root):
    # A burst of private thought chunks becomes a single lifecycle notification.
    for agent,chunk in (
        ('agy',dict(step_update=dict(step_type='agent_thought',text_delta='private fixture'))),
        ('claude',dict(type='stream_event',event=dict(delta=dict(type='thinking_delta',thinking='private fixture')))),
    ):
        stream=[chunk]*10
        if agent=='claude':
            stream.append(dict(type='assistant',message=dict(content=[
                dict(type='thinking',thinking='private fixture'),dict(type='text',text='visible fixture')])))
        cmd=[sys.executable,'-c','print('+repr('\n'.join(map(json.dumps,stream)))+')']
        request=dict(root=root,cmd=cmd,input='{}',query='fixture',agent=agent)
        with subprocess.Popen([sys.executable,'-I','-u','turn.py'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as child:
            print(json.dumps(request),file=child.stdin,flush=True)
            events=[json.loads(line) for line in child.stdout]
            assert child.wait(timeout=5)==0
        assert [e['phase'] for e in events if 'phase' in e]==['thinking']
        assert 'private fixture' not in str(events)
        if agent=='claude':assert 'visible fixture' in str(events)

def fixture():
    assert 'features.default_mode_request_user_input=true' in sys.argv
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
    assert turn['params']['summary']=='auto'
    assert turn['params']['input'][1]['type']=='localImage'
    send(id=7,result={'turn':{'id':'turn1'}})
    send(id=81,method='item/commandExecution/requestApproval',params={'command':'test fixture'})
    assert receive()=={'id':81,'result':{'decision':'accept'}}
    questions=[dict(id='language',question='Language?'),dict(id='theme',question='Theme?')]
    send(id='ask',method='item/tool/requestUserInput',params=dict(questions=questions))
    assert receive()==dict(id='ask',result=dict(answers={
        'language':dict(answers=['Python']),'theme':dict(answers=['Custom theme'])}))
    send(id='cancel',method='item/tool/requestUserInput',params=dict(questions=questions))
    send(method='serverRequest/resolved',params=dict(threadId='fake-thread',requestId='cancel'))
    pathlib.Path('background.py').write_text('unrelated\n')
    send(method='item/started',params={'item':{'type':'fileChange','id':'edit1','changes':[{'path':'sample.py'}]}})
    pathlib.Path('sample.py').write_text('a = 3\n')
    cmd=dict(type='commandExecution',id='foo',command='cat sample.py')
    thought=dict(type='reasoning',id='r1',text='sensitive test content',content=['sensitive test content'])
    scope=dict(itemId='r1',threadId='fake-thread',turnId='turn1',summaryIndex=0)
    send(method='item/started',params={'item':thought})
    for method,fields in [('textDelta',{}),('summaryTextDelta',dict(threadId='other')),('summaryTextDelta',dict(turnId='stale'))]:
        send(method='item/reasoning/'+method,params={**scope,**fields,'delta':'sensitive test content'})
    send(method='item/reasoning/summaryTextDelta',params=dict(scope,delta='Public'))
    send(method='item/completed',params={'item':dict(thought,summary=['Public summary'])})
    send(method='item/started',params={'item':cmd})
    def output(delta, **meta):
        send(method='item/commandExecution/outputDelta',params=dict(itemId='foo',delta=delta,**meta))
    output('child',threadId='child')
    output('previous',turnId='old')
    for value in ['sensitive test content','']:
        send(method='item/commandExecution/terminalInteraction',params=dict(itemId='foo',turnId='turn1',processId='pid',stdin=value))
    output('a'*4000)
    output('tail')
    send(method='item/agentMessage/delta',params={'delta':'File '})
    send(method='item/completed',params={'item':{'type':'agentMessage','text':'File updated'}})
    send(method='item/completed',params={'item':cmd})
    output('late')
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
            phase_test(root)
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
                uid=message.get('approval',{}).get('id')
                if uid=='ask':
                    for decision in ['accept',dict(language='Python'),dict(language='Python',theme=''),
                                     dict(language='Python',theme='Custom theme')]:
                        print(json.dumps(dict(id=uid,decision=decision)),file=child.stdin,flush=True)
                if uid==81:
                    print(json.dumps(dict(id=81,decision='accept')),file=child.stdin,flush=True)
            assert child.wait(timeout=6)==0, events
            assert pathlib.Path(root,'.released').exists()
            assert {'message':'File updated'} in events
            assert {'message':'![Generated image](C:/project/a%20b.png)'} in events
            assert [e['activity']['textOffset'] for e in events if 'activity' in e]==[0,0,0,12]
            assert [e['phase'] for e in events if 'phase' in e]==['thinking','waiting','terminalWait']
            assert 'sensitive test content' not in str(events)
            assert [e['summaryUpdate']['text'] for e in events if 'summaryUpdate' in e]==['Public','Public summary']
            assert [e['commandOutput'] for e in events if 'commandOutput' in e]==[dict(id='foo',tail='a'*1600)]
            assert next(e['activity']['output'] for e in events if e.get('activity',{}).get('status')=='completed' and e['activity']['id']=='foo')=='a'*3196+'tail'
            assert {'delta':'File '} in events
            assert [e['clear'] for e in events if 'clear' in e]==[81,'ask','cancel']
            assert not any(c['file']=='background.py' for e in events for c in e.get('changes',[]))
            assert any(c['file']=='sample.py' and '+a = 3' in c['patch'] for e in events for c in e.get('changes',[]))
            print('PASS RPC model/effort, image, approval, stream, diff, immediate unload, unsubscribe before EOF')

