"""Offline Codex app-server fixture. Never opens a user session or sends a prompt."""
import io
import json
import os
from types import SimpleNamespace
from unittest.mock import patch

from rpc import rpc


def run(*packets, stop=False, **overrides):
	request=dict(ref='main',prompt='once',images=['example.png'],mode='read',model='mock')
	request.update(overrides)
	child=SimpleNamespace(stdin=io.BytesIO(),stdout=map(json.dumps, [dict(id=1,result={}),*packets]))
	events=[]
	with patch('rpc.os.dup'), patch('rpc.threading.Thread.start'), patch('rpc.threading.Event.wait',return_value=stop) as wait:
		code=rpc(child,request,lambda **event:events.append(event),lambda:None)
	calls=[json.loads(line) for line in child.stdin.getvalue().splitlines()]
	assert [c['method'] for c in calls[:2]]==['initialize','initialized']
	return code,calls[2:],events,[c.args[0] for c in wait.call_args_list]


busy=dict(id=6,error=dict(code=-32600,message='thread-store conflict: thread main already has an active writer'))
thread=dict(id='main',cwd=os.getcwd(),name='fixture')
opened=dict(id=6,result=dict(thread=thread))
done=dict(method='turn/completed',params=dict(threadId='main',turn=dict(status='completed')))
unsub=dict(id=8,method='thread/unsubscribe',params=dict(threadId='main'))

# A transient conflict may retry the same resume, without exposing the prompt to any retry.
code,calls,events,waits=run(busy,busy,opened,opened,done)
assert code==0 and waits==[.25,.5]
assert [c['method'] for c in calls]==['thread/resume']*3+['turn/start','thread/unsubscribe']
assert calls[0]==calls[1]==calls[2]
assert calls[0]['params']['threadId']=='main' and calls[0]['params']['sandbox']=='read-only'
assert 'input' not in calls[0]['params']
assert calls[3]['params']['input'][0]['text']=='once' and calls[3]['params']['threadId']=='main'
assert calls[4]==unsub
assert [e['data']['type'] for e in events if 'data' in e]==['thread.started']

code,calls,events,waits=run(*([busy]*12))
assert code and 0<sum(waits)<5 and len(calls)==len(waits)+1
assert all(c['method']=='thread/resume' for c in calls)
assert [e['data'] for e in events]==[dict(type='error',message=busy['error']['message'])]
code,calls,events,waits=run(busy,opened,done,stop=True)
assert code and len(calls)==1 and len(waits)==1 and not events
print('PASS bounded retry of rejected resume only, one turn, no fork, cancel during backoff')

for packet,method,request in [
	(busy,'thread/fork',dict(forkThrough='explicit')),
	(busy,'thread/start',dict(ref=None)),
	(dict(id=6,error=dict(message='permission denied')),'thread/resume',{}),
]:
	code,calls,events,waits=run(packet,**request)
	assert code and not waits and [c['method'] for c in calls]==[method]
	assert events[-1]['data']['message']==packet['error']['message']
code,calls,events,waits=run(dict(id=6,result=dict(thread=dict(thread,status=dict(type='active')))))
assert code and not waits and [c['method'] for c in calls]==['thread/resume','thread/unsubscribe']
assert events[-1]['data']['type']=='error'
for packet in [dict(busy,id=7),busy,dict(method='turn/completed',params=dict(turn=dict(status='failed')))]:
	code,calls,events,waits=run(opened,packet)
	assert code and not waits and [c['method'] for c in calls]==['thread/resume','turn/start','thread/unsubscribe']
	assert calls[-1]==unsub
print('PASS no retry of unrelated errors, active turn, start, fork or any response after turn/start')

for query,packets in [
	('threads',[dict(id=4,result=dict(data=[]))]),
	('files',[dict(id=5,result=dict(thread=thread))]),
	('read',[dict(id=5,result=dict(thread=thread))]),
	('catalog',[dict(id=13),dict(id=2,result=dict(data=[])),dict(id=3),dict(id=11),dict(id=12)]),
	('unknown',[]),
]:
	code,calls,events,waits=run(*packets,query=query)
	assert bool(code)==(query=='unknown') and not waits
	assert all(c['method'] in ('thread/list','thread/read','account/read','account/rateLimits/read',
		'model/list','config/read','plugin/installed','skills/list') for c in calls)
print('PASS read-only queries never acquire a thread writer')
