# In-memory Claude Code control requests. No accounts, files or provider calls.
import io
import json
from types import SimpleNamespace
from unittest.mock import patch
import turn

output = io.BytesIO()
events = []
bridge = turn.ClaudeInput(SimpleNamespace(stdin=output))
questions = [
    dict(header='Languages', question='Which languages?', options=[dict(label='Java'),dict(label='Python')], multiSelect=True),
    dict(header='Title', question='What title?', options=[]),
]


def request(uid, tool='AskUserQuestion', **params):
    assert bridge.handle(dict(type='control_request', request_id=uid, request=dict(
        subtype='can_use_tool', tool_name=tool, input=params)))
    return events[-1]['approval']


with patch.object(turn, 'emit', lambda **event: events.append(event)):
    card = request('one', questions=questions)
    assert card['questions'][0]['multiSelect']
    token = card['id']
    for decision in ['accept', {}, {'0':'Python'}, {'0':'Java','1':' '}]:
        bridge.respond(dict(id=token, decision=decision))
    assert not output.getvalue()
    choice = dict(id=token, decision={'0':'Python, Java','1':'직접 입력'})
    bridge.respond(choice)
    bridge.respond(choice)
    assert events[-1] == dict(clear=token)
    token = request('two', questions=questions)['id']
    bridge.handle(dict(type='control_cancel_request',request_id='two'))
    assert events[-1] == dict(clear=token)
    bridge.respond(dict(choice,id=token))
    permission = request('three','Bash',command='echo fixture')
    assert permission['once'] and 'questions' not in permission
    bridge.respond(dict(choice,id=permission['id']))
    bridge.respond(dict(id=permission['id'],decision='decline'))

first, last = [json.loads(line)['response'] for line in output.getvalue().splitlines()]
assert first['request_id']=='one' and first['subtype']=='success'
assert first['response']==dict(behavior='allow',updatedInput=dict(
    questions=questions,answers={'Which languages?':'Python, Java','What title?':'직접 입력'}))
assert last['request_id']=='three' and last['response']['behavior']=='deny'
print('PASS Claude control response, multiple answers, cancellation, duplicate and permission isolation')
