"""CLI discovery fixtures. No providers, account files, or prompts are used."""
from io import BytesIO
import json
from pathlib import Path
from types import SimpleNamespace
import runpy

src=Path(__file__).parent
parse=runpy.run_path(str(src/'turn.py'))['agy_models']
rpc=runpy.run_path(str(src/'rpc.py'))['rpc']

models=parse(b'\x1b[32mfirst-high\x1b[0m\tFirst (High)\nfirst-low  First (Low)\n'
             b'first-high\t duplicate\nignored\nsecond\tSecond\n')
assert models==[
    dict(id='first',label='First',default='high',efforts=['high','low'],
         variants={'high':'first-high','low':'first-low'}),
    dict(id='second',label='Second',efforts=[])
]
assert parse(b'')==[]

# A repeat cursor must terminate. A missing effort list or optional config
# failure must not erase the model IDs we already received.
packets=[
    dict(id=1,result={}),
    dict(id=13,result={}),
    dict(id=2,result=dict(data=[dict(id='one',displayName='One'),dict(id='skip',hidden=True)],nextCursor='p2')),
    dict(id=2,result=dict(data=[dict(model='one'),dict(model='two',isDefault=True,
                         supportedReasoningEfforts=[dict(reasoningEffort='high')])],nextCursor='p2')),
    dict(id=3,error=dict(message='unavailable')),
    dict(id=11,error=dict(message='unavailable')),
    dict(id=12,result={})
]
child=SimpleNamespace(stdin=BytesIO(),stdout=[json.dumps(p) for p in packets])
events=[]
assert rpc(child,dict(query='catalog'),lambda **m:events.append(m),lambda:None)==0
calls=[json.loads(s) for s in child.stdin.getvalue().splitlines()]
assert len([c for c in calls if c.get('method')=='model/list'])==2
assert not any(c['method'].startswith(('thread/','turn/')) for c in calls)
for event in (events[0],events[-1]):
    rows=event['catalog']['models']
    assert [r['id'] for r in rows]==['one','two']
    assert rows[-1]['selected'] and rows[-1]['efforts']==['high']
print('PASS Antigravity CLI rows and variants, paginated Codex models and optional metadata failure')
