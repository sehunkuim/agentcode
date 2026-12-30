"""Read-only Codex recovery, including legacy activity limits and workspace isolation."""
from pathlib import Path
import base64
import json
import os
import subprocess
import sys
import tempfile


def run():
    import runpy
    history=runpy.run_path(str(Path(__file__).with_name('rpc.py')))['codex_history_answers']
    turns=[dict(answer='z'*260000) for _ in range(11)]+[dict(answer='x'*25000)]
    history(turns)
    assert len(turns[-1]['answer'])==25000 and 'answerClipped' not in turns[-1]
    assert len(turns[0]['answer'])==20000 and len(turns[-2]['answer'])==256000
    assert turns[0]['answerClipped'] and turns[-2]['answerClipped']
    assert sum(len(t['answer'])-20000 for t in turns)==1500000
    with tempfile.TemporaryDirectory() as temp:
        home=Path(temp)
        root=home/'workspace'
        root.mkdir()
        ref='018bcfe5-6800-7000-8000-000000000001'  # UUIDv7 2023-11-14 UTC
        turn='018bcfe5-6800-7000-8000-000000000002'
        other='018bcfe5-6800-7000-8000-000000000003'
        account='00000000-0000-4000-8000-000000000004'
        dest=Path('sessions/2023/11/14')/('rollout-2023-11-14T22-13-20-'+ref+'.jsonl')
        path=home/'.codex'/dest
        path.parent.mkdir(parents=True)
        records=[dict(type='session_meta',payload=dict(id=ref,cwd=str(root),base_instructions='private'))]
        def event(kind,uid,tid=turn,sid=ref,**kwargs):
            records.append(dict(type='event_msg',payload=dict(type='item_completed',turn_id=tid,thread_id=sid,
                item=dict(type=kind,id=uid,**kwargs))))
        def message(uid,text,**kwargs):
            event('AgentMessage',uid,content=[dict(type='Text',text=text),dict(type='Other',text='private')],**kwargs)
        event('UserMessage','user',content='private')
        event('Reasoning','reason',summary_text='private')
        event('UserMessage','otherUser',tid=other)
        message('foreign','private',tid=other)
        message('foreign2','private',sid=other)
        message('first','first 😀')
        message('first','first 😀')
        for i in range(37):
            event('CommandExecution','exec-'+str(i),command=['/bin/bash','-lc','echo example'],
                  parsed_cmd=[dict(type='list_files',path='src',cmd='private')],cwd=str(root),status='completed',
                  exit_code=0,aggregated_output='a\nb\n',private='private')
        event('CommandExecution','running',command=['private'],status='inProgress')
        message('last','x'*25000)
        event('CommandExecution','lastCmd',status='failed',command=['false'],exit_code=1,aggregated_output='x'*9000)
        path.write_text(''.join(json.dumps(r)+'\n' for r in records)+'{"incomplete":',encoding='utf8')
        request=dict(id='test',op='codexReplay',host='fixture',root=str(root),ref=ref,turns=[turn])
        def lookup(**override):
            result=subprocess.run([sys.executable,'-I','-u',str(Path(__file__).with_name('files.py'))],
                input=json.dumps({**request,**override})+'\n',env={**os.environ,'HOME':temp,'USERPROFILE':temp},
                encoding='utf8',capture_output=True,timeout=7,check=True)
            assert 'private' not in result.stdout
            return json.loads(result.stdout)['value']
        value=lookup()
        answer='first 😀\n\n'+'x'*25000
        assert value['replies']=={turn:answer}
        edits=value['edits'][turn]
        assert len(edits)==38 and edits['exec-36']['textOffset']==8
        assert edits['exec-0']['actions']==[dict(type='listFiles',path='src')]
        assert edits['exec-0']['command']=="/bin/bash -lc 'echo example'"
        assert edits['lastCmd']['exit']==1 and edits['lastCmd']['textOffset']==25010
        assert len(edits['lastCmd']['output'])<3300
        for override in [dict(account=account),dict(root=temp),dict(bot='1'),dict(ref='../bad'),
                         dict(turns=[turn]*25),dict(account=''),dict(turns=['../bad'])]:
            assert not lookup(**override)
        encoded=base64.urlsafe_b64encode(b'fixture').decode().rstrip('=')
        owned=home/'.agentcode'/'accounts'/('host-'+encoded)/'codex'/account/dest
        owned.parent.mkdir(parents=True)
        path.rename(owned)
        assert lookup(account=account)==value
        assert not lookup(host='another',account=account)
        if os.name=='posix':
            path.symlink_to(owned)
            assert not lookup()
        print('PASS scoped native replay, 37 commands, UTF-16 boundaries, long answer, isolation')


if __name__=='__main__':
    run()
