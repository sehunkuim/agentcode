import json,sys
if '--input-format' in sys.argv:
    args=sys.argv[1:]
    text=json.loads(sys.stdin.readline())['message']['content']
    assert text in ('test-full','test-resume','test-read')
    assert '--sandbox' not in args
    if text=='test-read':
        assert '--dangerously-skip-permissions' not in args and args[args.index('--mode')+1]=='plan'
    else:
        assert args.count('--dangerously-skip-permissions')==1 and '--mode' not in args
    if text!='test-full':
        assert args[args.index('--conversation')+1]=='mock-full-01'
    print(json.dumps(dict(event='result',conversation_id='mock-full-01',
                          result=dict(response='CLI '+text[5:]+' confirmed'))),flush=True)
    sys.exit(0)
def emit(**kwargs):
    print(json.dumps(dict(jsonrpc='2.0',**kwargs)),flush=True)
def respond(i,**kwargs):
    emit(id=i,result=kwargs)
sid='mock-native-0001'
def update(**kwargs):
    emit(method='session/update',params=dict(sessionId=sid,update=kwargs))
stage=[]
for line in sys.stdin:
    d=json.loads(line)
    m=d.get('method')
    cfg=d.get('params') or {}
    i=d['id']
    if m=='initialize':
        respond(i,agentCapabilities={'sessionCapabilities':{'resume':{}}})
    elif m in ('session/new','session/resume'):
        assert m=='session/new' or cfg['sessionId']==sid
        stage.append(m)
        update(sessionUpdate='agent_message_chunk',content={'text':'history must not leak'})
        respond(i,sessionId=sid,models={'availableModels':[dict(modelId='gemini-4-neon')]})
    elif m=='session/set_config_option':
        assert cfg['sessionId']==sid
        stage.append((cfg['configId'],cfg['value']))
        respond(i)
    elif m=='session/prompt':
        assert cfg['sessionId']==sid and len(cfg['prompt'])==1
        prompt=cfg['prompt'][0]['text']
        assert stage[1:]==[('mode','accept-edits'),('model','gemini-4-neon'),('thought_level','high')],stage
        if prompt=='first':assert stage[0]=='session/new'
        else:assert stage[0]=='session/resume'
        tool=dict(toolCallId='step-1',name='run_command',rawInput=dict(CommandLine='python -m pytest tests/test_summary.py -q',Cwd='project'),status='pending')
        update(sessionUpdate='tool_call',**tool)
        if prompt=='failure':
            tool.update(status='failed',rawOutput='AssertionError')
            update(sessionUpdate='tool_call_update',**tool)
            update(sessionUpdate='agent_message_chunk',content={'type':'text','text':'test failed'})
            respond(i,stopReason='end_turn')
        else:
            emit(id=9,method='session/request_permission',params=dict(sessionId=sid,toolCall=tool,options=[
                dict(kind='allow_always',optionId='NEVER'),dict(kind='reject_once',optionId='no9'),dict(kind='allow_once',optionId='yes9')]))
    else:
        assert i==9
        ok=prompt=='first'
        assert d['result']['outcome']==dict(outcome='selected',optionId='yes9' if ok else 'no9')
        tool.update(status='completed' if ok else 'failed',rawOutput='1 passed' if ok else 'permission check failed for unsandboxed "python": user denied permission to run command')
        update(sessionUpdate='tool_call_update',**tool)
        if ok:
            for t in ('approved ', 'once'):
                update(sessionUpdate='agent_message_chunk',content={'type':'text','text':t})
        respond(6,stopReason='end_turn')
