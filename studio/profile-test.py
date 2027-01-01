"""Local, offline regression checks for CLI profile routing and the Codex bridge."""
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from rpc import rpc
from turn import configure_profile, first_session_title


def profile(home, agent, host, account):
    key = 'CODEX_HOME' if agent == 'codex' else 'CLAUDE_CONFIG_DIR'
    request = dict(agent=agent,profile=account,profileHost=host,cmd=[agent,'login'])
    with patch.dict(os.environ,USERPROFILE=home,HOME=home,OPENAI_API_KEY='fake',
                    ANTHROPIC_API_KEY='fake',CLAUDE_CODE_OAUTH_TOKEN='fake'):
        configure_profile(request)
        dest = Path(os.environ[key])
        assert dest.is_dir() and dest.name == account
        assert not any(k in os.environ for k in ('OPENAI_API_KEY','ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN'))
        if agent == 'codex':
            assert request['cmd']==['codex','-c','cli_auth_credentials_store="file"','login']
        return dest


def simulate(events,**request):
    child=SimpleNamespace(stdin=io.BytesIO(),stdout=iter(json.dumps(e) for e in events))
    out=[]
    with patch('rpc.threading.Thread.start'),patch('rpc.os.dup',return_value=100):
        code=rpc(child,request,lambda **e:out.append(e),lambda:None)
    calls={item['method']:item.get('params') for item in map(json.loads,child.stdin.getvalue().splitlines())}
    return code,calls,out


with tempfile.TemporaryDirectory() as home:
    account=str(uuid4())
    a=profile(home,'codex','Local',account)
    assert a==profile(home,'codex','Local',account)
    assert len({a,profile(home,'codex','ssh',account),profile(home,'claude','Local',account),
                profile(home,'codex','Local',str(uuid4()))})==4
    try:
        profile(home,'claude','Local','..')
        raise AssertionError('Accepted traversal')
    except ValueError:
        pass

init={'id':1,'result':{}}
quota={'primary':{'windowDurationMins':300,'usedPercent':32,'resetsAt':1234}}
code,calls,events=simulate([init,{'id':2,'result':{'data':[]}}, {'id':3},{'id':11},{'id':12},
                           {'id':13,'result':{'rateLimitsByLimitId':{'codex':quota}}}],query='catalog')
assert code==0 and 'account/rateLimits/read' in calls
assert events[-1]['catalog']['quota']==[{'minutes':300,'used':32,'reset':1234}]
for mode,method,history in [('edit','thread/start',{}),('read','thread/resume',{'ref':'a'}),
                             ('full','thread/fork',{'ref':'a','forkThrough':'keep'})]:
    code,calls,events=simulate([init,{'id':6,'result':{'thread':{'id':'b','turns':[{'id':'keep'}]}}},
        {'id':7,'result':{'turn':{'id':'new'}}},
        {'method':'turn/completed','params':{'turn':{'status':'completed'}}}],
        mode=mode,prompt='test',images=[],isBot=True,**history)
    assert code==0 and {'nativeTurn':'new'} in events
    assert calls[method]['sandbox']=={'edit':'workspace-write','read':'read-only','full':'danger-full-access'}[mode]
    if mode=='full':
        assert calls[method]['lastTurnId']=='keep' and calls[method]['threadSource']=='agentcode-bot'
        assert calls['turn/start']['approvalPolicy']=='never'
        assert calls['turn/start']['sandboxPolicy']=={'type':'dangerFullAccess'}
code,calls,events=simulate([init,{'id':6,'result':{'thread':{'id':'b','turns':[{'id':'wrong'}]}}}],
                           mode='edit',ref='a',forkThrough='keep')
assert code==1 and 'turn/start' not in calls
print('PASS isolated CLI homes, credential filtering, late quota, permissions and fork boundaries')

from turn import claude_history
import re
cwd = str(Path.cwd())
other = str(Path.cwd().parent)
current = dict(id='native', cwd=cwd+os.sep+'.', updatedAt=1234)
code, calls, events = simulate([init,
    dict(id=4,result=dict(data=[dict(current,id='other',cwd=other)],nextCursor='next')),
    dict(id=4,result=dict(data=[current,dict(current,id='bot',threadSource='agentcode-bot')]))
], query='threads')
assert calls['thread/list']['cursor']=='next'
assert [t['id'] for t in events[-1]['threads']]==['native']
turns = [dict(id=str(i),items=[dict(type='userMessage',content=[dict(type='text',text=str(i))])]) for i in range(42)]
turns[-1]['items'].extend([
    dict(type='commandExecution',id='first',command='cat counts.json'),
    dict(type='agentMessage',text='\U0001f50e A'),
    dict(type='commandExecution',id='second',command='cat > verify.py'),
    dict(type='userMessage',content=[dict(type='text',text='again')]),
    dict(type='agentMessage',text='B'),
    dict(type='commandExecution',id='third',command='cat > .gitignore')
])
code, _, events = simulate([init,dict(id=5,result=dict(thread=dict(current,cwd=cwd,turns=turns)))],
                           query='files',ref='native')
assert events[-1]['edits']['41']['second']['textOffset']==4
for workspace in (cwd,other):
    code, _, events = simulate([init,dict(id=5,result=dict(thread=dict(current,cwd=workspace,turns=turns)))],
                               query='read',ref='native')
    if workspace==cwd:
        last=events[-1]['transcript'][-1]
        assert [a['textOffset'] for a in last['activities'].values()]==[0,4,7]
        assert last['followups']==['again'] and last['followupPositions']==[dict(textOffset=4,order=4)]
        assert len(events[-1]['transcript'])==42 and events[-1]['nativeTime']==1234000
    else:
        assert code and 'warning' in events[-1]
with tempfile.TemporaryDirectory() as config, patch.dict(os.environ,CLAUDE_CONFIG_DIR=config):
    folder=Path(config)/'projects'/re.sub('[^a-zA-Z0-9]', '-', cwd)
    folder.mkdir(parents=True)
    uid=str(uuid4())
    rows=[dict(type='user',cwd=other,message=dict(content='unrelated'))]
    rows.extend(dict(type='user',cwd=cwd,message=dict(content=str(i))) for i in range(42))
    rows.extend([
        dict(type='assistant',cwd=cwd,message=dict(content=[dict(type='tool_use',id='prior',name='Edit',input=dict(file_path='test.py',old_string='a',new_string='b'))])),
        dict(type='user',cwd=cwd,message=dict(content=[dict(type='tool_result',tool_use_id='prior')]))
    ])
    (folder/(uid+'.jsonl')).write_text('\n'.join(map(json.dumps,rows)),encoding='utf8')
    preview=claude_history(dict(query='threads',ref=uid))
    assert '+b' in preview['edits']['prior']['patch'] and 'transcript' not in preview
    listed=claude_history(dict(query='threads'))['threads']
    data=claude_history(dict(query='read',ref=uid))
    assert listed[0]['title']=='0' and data['nativeTime']==listed[0]['time']*1000
    assert [t['prompt'] for t in data['transcript']]==list(map(str,range(42)))
print('PASS history pagination, workspace and bot isolation, timestamps and 42-turn imports')

with tempfile.TemporaryDirectory() as config, patch.dict(os.environ,CODEX_HOME=config,CLAUDE_CONFIG_DIR=config):
    index=Path(config)/'session_index.jsonl'
    index.write_text('\n'.join([json.dumps(dict(id='native',thread_name='Old')),
        json.dumps(dict(id='foreign',thread_name='Foreign')),
        json.dumps(dict(id='native',thread_name='파이프라인 점검')),'{']),encoding='utf8')
    for explicit,expected in [(None,'파이프라인 점검'),('Latest name','Latest name')]:
        thread=dict(current,name=explicit,preview='First prompt')
        _,_,listings=simulate([init,dict(id=4,result=dict(data=[thread]))],query='threads')
        assert [(t['title'],t['named']) for t in listings[-1]['threads']]==[(expected,True)]
        _,_,imported=simulate([init,dict(id=5,result=dict(thread=dict(thread,turns=turns)))],query='read',ref='native')
        assert imported[-1]['nativeTitle']==expected and imported[-1]['transcript'][0]['prompt']=='0'
    _,_,events=simulate([init,dict(id=6,result=dict(thread=dict(id='native'))),
        dict(method='thread/name/updated',params=dict(threadId='other',threadName='Child')),
        dict(method='thread/name/updated',params=dict(threadId='native',threadName='Renamed')),
        dict(method='turn/completed',params=dict(turn=dict(status='completed')))],mode='edit',prompt='test',images=[])
    assert [e['nativeTitle'] for e in events if e.get('nativeTitle')]==['Renamed']
    _,_,events=simulate([init,dict(id=6,result=dict(thread=dict(id='native'))),
        dict(method='turn/completed',params=dict(turn=dict(status='completed')))],mode='edit',prompt='test',images=[])
    assert events[-1]['nativeTitle']=='파이프라인 점검'
    folder=Path(config)/'projects'/re.sub('[^a-zA-Z0-9]', '-', cwd)
    folder.mkdir(parents=True)
    log=folder/(uid+'.jsonl')
    (folder/'sessions-index.json').write_text(json.dumps(dict(entries=[dict(sessionId=uid,summary='Indexed')])),encoding='utf8')
    log.write_text(json.dumps(dict(type='user',cwd=cwd,message=dict(content='First prompt')))+'\n',encoding='utf8')
    for extra,expected in [([], 'Indexed'),([dict(type='ai-title',aiTitle='Summary')],'Summary'),
            ([dict(type='custom-title',customTitle='First rename'),dict(type='custom-title',customTitle='최종 이름',isMeta=True),
              dict(type='custom-title',sessionId=str(uuid4()),customTitle='Unrelated')],'최종 이름')]:
        with log.open('a',encoding='utf8') as f:
            for row in extra: f.write(json.dumps(row)+'\n')
        listed=claude_history(dict(query='threads'))['threads']
        read=claude_history(dict(query='read',ref=uid))
        assert listed[0]['title']==expected==read['nativeTitle'] and listed[0]['named']
        assert first_session_title(dict(agent='claude'),uid)==expected
        assert read['transcript'][0]['prompt']=='First prompt'
    import sqlite3
    from contextlib import closing
    with closing(sqlite3.connect(Path(config)/'state_5.sqlite')) as db:
        db.execute('CREATE TABLE threads(id TEXT PRIMARY KEY, name TEXT, title TEXT)')
        db.executemany('INSERT INTO threads VALUES(?,?,?)',[
            ('db-only','Local name','Prompt'),('prompt-only',None,'First prompt'),('native','Older name','Prompt')])
        db.commit()
    assert first_session_title(dict(agent='codex'),'db-only')=='Local name'
    assert first_session_title(dict(agent='codex'),'prompt-only')==''
    assert first_session_title(dict(agent='codex'),'native')=='파이프라인 점검'
    assert first_session_title(dict(agent='codex',isBot=True),'db-only')==''
    log.write_text('\n'.join(json.dumps(row) for row in [
        dict(type='user',cwd=cwd,message=dict(content='First prompt')),
        dict(type='ai-title',aiTitle='Early auto title'),
        dict(type='progress',data='x'*1200000),
        dict(type='custom-title',sessionId=str(uuid4()),customTitle='Unrelated'),
        dict(type='custom-title',isSidechain=True,customTitle='Sidechain')])+'\n',encoding='utf8')
    assert first_session_title(dict(agent='claude'),uid)=='Early auto title'
    assert claude_history(dict(query='threads'))['threads'][0]['title']=='Early auto title'
    with log.open('a',encoding='utf8') as f:
        f.write(json.dumps(dict(type='custom-title',sessionId=uid,customTitle='After large tool result'))+'\n')
    assert first_session_title(dict(agent='claude'),uid)=='After large tool result'
with patch('turn.subprocess.check_output',return_value=('\x1b[1mID     SIZE    TITLE\x1b[0m\n'+'other  5 MB    Foreign\n'*21+'main   1 KB    CLI 제목\n').encode()) as agy_titles:
    assert first_session_title(dict(agent='agy',cmd=['agy']),'main')=='CLI 제목'
    assert '0' in agy_titles.call_args.args[0]
    from turn import agy_session_titles
    assert agy_session_titles(dict(agent='agy',cmd=['agy']),{'main','unknown'})=={'main':'CLI 제목'}
print('PASS Codex state fallback, bounded Claude head/tail, older Antigravity conversations')
print('PASS native /resume titles, name events, session index, scoped Claude renames and prompt preservation')

# A Snap alias points at the launcher, not the CLI. Set HOME inside
# confinement and use the same isolated profile for auth, catalog and chat.
from turn import cli_args, agy_snap
from unittest.mock import Mock
with tempfile.TemporaryDirectory() as tmp:
    binary=Path(tmp)/'agy'
    binary.write_bytes(b'AGY_CLI_FORCE_FILE_TOKEN_STORAGE --no-server')
    original_open=open
    def package_open(name,*args,**kwargs):
        return original_open(binary if name=='/snap/antigravity-cli/current/bin/agy' else name,*args,**kwargs)
    alias=Path('/snap/bin/agy')
    resolve=Path.resolve
    def snap_resolve(p,*args,**kwargs):
        return Path('/usr/bin/snap') if p==alias else resolve(p,*args,**kwargs)
    account=str(uuid4())
    homes=set()
    with patch('shutil.which',return_value='/snap/bin/agy'),patch.object(Path,'resolve',snap_resolve),patch('builtins.open',package_open),patch.dict(os.environ,HOME=tmp,USERPROFILE=tmp):
        assert agy_snap('agy')
        for args,flags in [(['--dangerously-skip-permissions', '--conversation','test-123'],{}),(['login','--no-browser'],dict(login=True)),(['models'],dict(query='catalog')),(['--model','test value'],{})]:
            req=dict(profileHost='remote-b',profile=account,cmd=['agy',*args],agent='agy',**flags)
            configure_profile(req)
            homes.add(req['profileHome'])
            assert req['cmd'][:4]==['/usr/bin/snap','run','--shell','antigravity-cli']
            assert req['cmd'][-len(args):]==args and ('--no-server' in req['cmd'])==bool(not flags)
            assert cli_args(req['agyPrefix'],'login','--status')[-3:]==[req['profileHome'],'login','--status']
            assert os.environ['HOME']==tmp
    assert len(homes)==1 and Path(homes.pop()).name==account
print('PASS confined Snap alias and consistent Antigravity profile')

from turn import agy_login_error, interactive_login
for line,expected in [
    ('oauth2: invalid_grant','grantRejected'),
    ('token exchange failed: dial tcp: no such host','authNetwork'),
    ('failed to save credentials','profileAccess'),
    ('403 forbidden','accessDenied'),
    ('https://example.invalid/?code=invalid_grant','agyFailed')]:
    assert agy_login_error(line)==expected
for saved in (True,False):
    cmd=['agy','login','--no-browser']
    child=SimpleNamespace(stdout=SimpleNamespace(fileno=lambda:10),wait=lambda:0,poll=lambda:0)
    with patch('turn.subprocess.Popen',return_value=child),patch('turn.os.read',return_value=b''),patch('turn.threading.Thread.start'),patch('turn.subprocess.run',return_value=SimpleNamespace(returncode=0 if saved else 1)) as verify,patch('turn.emit') as emit,patch('turn.signal.signal'):
        assert interactive_login(dict(cmd=cmd,agent='agy'))==(0 if saved else 1)
        assert verify.call_args.args[0]==['agy','login','--status']
        if not saved: emit.assert_called_once_with(loginError='authNotSaved')
print('PASS failed exchange classification and post-login verification')

from turn import agy_verification
first='https://accounts.google.com/o/oauth2/auth?state=fixture'
second='https://accounts.google.com/AccountChooser?continue=fixture'
assert agy_verification(first+'\nPlease verify your account in your browser to continue:\n'+second+'\nError: Verification required.',first)==second
assert agy_verification(first+'\nError: ACCOUNT_VERIFICATION_REQUIRED\n'+second,first)==second
assert agy_verification('Verification required. https://accounts.google.com.example.org/',first)==''
assert agy_verification('Verification required. https://malicious@accounts.google.com/',first)==''
assert agy_verification('Error: invalid_grant',first) is None
print('PASS AGY secondary verification URL and origin checks')
