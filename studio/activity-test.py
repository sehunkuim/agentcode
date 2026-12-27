from turn import claude_action
from rpc import codex_activity

actions = {}
for uid in ('a','b'):
    claude_action(dict(type='tool_use',name='Bash',id=uid,input=dict(command='python hello.py')),actions)
claude_action(dict(type='tool_result',tool_use_id='b',is_error=True,content='failed'),actions)
assert actions['b']['status']=='failed' and actions['a']['status']=='inProgress'
claude_action(dict(type='tool_use',name='Read',id='r',input=dict(file_path='test.py')),actions)
read = claude_action(dict(type='tool_result',tool_use_id='r',content='  1\tprint(1)\n 32\tprint(2)'),actions)
assert (read['start'],read['end'])==(1,32) and 'output' not in read
edit = claude_action(dict(type='tool_use',name='Edit',id='e',input=dict(file_path='test.py',new_string='private')),actions)
assert 'private' not in str(edit)
assert codex_activity(dict(type='fileChange',id='d',changes=[dict(path='test.py')]),'completed')['files']==['test.py']
print('PASS structured activity, result matching and bounded fields')
evt=claude_action(dict(type='tool_use',name='Edit',id='m',input=dict(file_path='a.py',old_string='x = 1',new_string='x = 2')),actions)
assert '-x = 1\n+x = 2' in evt['patch'] and not evt['positioned']
evt=claude_action(dict(type='tool_result',tool_use_id='m'),actions,dict(structuredPatch=[dict(oldStart=17,newStart=17,lines=['-x = 1','+x = 2'])]))
assert evt['patch'].startswith('@@ -17 +17 @@') and evt['positioned']
evt=codex_activity(dict(type='fileChange',id='d',changes=[dict(path='test.py',diff='@@ -3 +3 @@\n-old\n+new')]),'completed')
assert evt['positioned'] and '+new' in evt['patch']
print('PASS Claude and Codex edit previews')

from turn import agy_action
events={}
def agy(i,name,args,state='DONE',**extra):
    return agy_action(dict(step_type='tool',step_index=i,state=state,tool_name=name,tool_info=dict(parameters=args,**extra)),events)
assert agy(1,'read_file',{'AbsolutePath':'/repo/demo.py','StartLine':7},'ACTIVE')['status']=='inProgress'
read=agy(1,'read_file',{},output='7: private\n12: data')
assert read['start']==7 and read['end']==12 and read['path']=='/repo/demo.py' and 'output' not in read
assert agy(2,'run_command',{'CommandLine':'pwd','Cwd':'/repo'},error={'message':'denied'})['status']=='failed'
assert agy(3,'view_file',{'file_uri':'file:///tmp/a%20b.py'})['path'].endswith('/tmp/a b.py')
assert agy(4,'run_command','{"CommandLine":"pwd"}',output='x'*5000)['output']=='x'*3200
assert agy(5,'multi_replace_file_content',{'TargetFile':'a.py','ReplacementChunks':[{'TargetContent':'first','ReplacementContent':'next'}]})['patch'].endswith('+next')
assert 'private' not in str(agy(6,'unknown',{'secret':'private'},output='private'))
print('PASS Antigravity partial updates, file URI, ranges, failed commands, bounded output and edit chunks')

multi=codex_activity(dict(type='fileChange',id='multiple',changes=[
    dict(path='a.py',kind={'type':'add'},diff='x=1\ny=2\n'),
    dict(path='b.py',kind='update',diff='@@ -1 +1 @@\n-old\n+new'),
    dict(path='c.py',kind={'type':'delete'},diff='old')]),'completed')
assert multi['files']==['a.py','b.py','c.py'] and multi['filePatches'][0]['patch']=='+x=1\n+y=2'
assert multi['filePatches'][1]['positioned'] and multi['filePatches'][2]['patch']=='-old'
cmd='python - <<PY\n'+'# details\n'*300+'open("training.py", "w")\nPY'
assert codex_activity(dict(type='commandExecution',id='long',command=cmd),'completed')['command']==cmd
actions={}
from turn import agy_action
for name,args in [('write_file',dict(Content='score=1')),('edit_file',dict(Target='score=1',Replacement='score=2'))]:
    agy_action(dict(step_index=name,step_type='tool',tool_name=name,state='ACTIVE',tool_info=dict(parameters={**args,'Path':'eval.py'})),actions)
    e=agy_action(dict(step_index=name,step_type='tool',state='DONE'),actions)
    assert e['path']=='eval.py' and e['status']=='completed' and ('+score=1' if name=='write_file' else '-score=1\n+score=2') in e['patch']
print('PASS Codex multi-file patch and long shell body, AGY write and edit metadata carryover')

read=claude_action(dict(type='tool_use',name='Read',id='range',input=dict(file_path='demo.py',offset=10,limit=20)),actions)
assert (read['start'],read['end'])==(10,29)
read=claude_action(dict(type='tool_result',tool_use_id='range',content='sample'),actions,dict(file=dict(startLine=10,numLines=3)))
assert (read['start'],read['end'])==(10,12)
data=codex_activity(dict(type='commandExecution',id='lines',command='cat demo.py',aggregatedOutput='example\n'*500,commandActions=[dict(type='read',path='demo.py',startLine=1,endLine=500)]),'completed')
assert data['outputLines']==500 and len(data['output'])<3300 and data['actions'][0]['endLine']==500
print('PASS Claude actual read count, Codex full line count before output clipping')
