import json
import subprocess
import tempfile
import sys
from pathlib import Path

steps=[]
def step(n,name,params=None,state='DONE',**info):
    if params is not None:info['parameters']=params
    update=dict(step_index=n,step_type='tool',tool_name=name,state=state,tool_info=info)
    steps.append(dict(event='step_update',step_update=update))
step(0,'run_command',dict(CommandLine='ls -la src',Cwd='.'),output='config.py')
step(1,'read_file',dict(TargetFile='src/config.py',StartLine=12,EndLine=48),state='ACTIVE')
step(1,'read_file',output='private contents')
step(2,'grep_search',dict(SearchPath='src/config.py',Query='ROOT'))
step(3,'replace_file_content',dict(TargetFile='src/config.py',TargetContent='ROOT = 0',ReplacementContent='ROOT = 1'))
step(4,'run_command',dict(CommandLine='python3 -m pytest tests/test_config.py'),state='ACTIVE')
step(4,'run_command',output='1 passed',exit_code=0)
step(5,'read_file',dict(file_path='src/settings.py',start_line=1,end_line=60),state='ACTIVE')
with tempfile.TemporaryDirectory() as tmp:
    request=dict(agent='agy',root=tmp,cmd=[sys.executable,'-c','print('+repr('\n'.join(map(json.dumps,steps)))+')'],input='{}',query='fixture')
    with subprocess.Popen([sys.executable,'-I','-u','turn.py'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        proc.stdin.write(json.dumps(request)+'\n')
        proc.stdin.flush()
        rows=[json.loads(line)['activity'] for line in proc.stdout if 'activity' in json.loads(line)]
        assert proc.wait(timeout=10)==0
    assert 'private contents' not in str(rows)
    assert rows[1]['id']==rows[2]['id'] and rows[2]['path']=='src/config.py'
    assert rows[1]['status']=='inProgress' and rows[2]['status']=='completed'
    assert rows[5]['id']==rows[6]['id'] and rows[6]['output']=='1 passed'
    assert rows[4]['patch'].endswith('+ROOT = 1')
    print(json.dumps(list({row['id']:row for row in rows[:len(steps)]}.values())))
