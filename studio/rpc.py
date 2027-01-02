"""Codex app-server."""
import json
import os
from pathlib import Path
import sys
import threading
import time
import base64
import tempfile
from urllib.parse import quote


def generated_image(item):
	path = item.get('savedPath')
	if not path and item.get('result'):
		raw = item['result'].split(',')[-1]
		if len(raw) <= 22369624:
			try:
				data = base64.b64decode(raw, validate=True)
				suffix = next((s for signature,s in [(b'\x89PNG','.png'),(b'\xff\xd8\xff','.jpg'),
							   (b'RIFF','.webp'),(b'GIF8','.gif')] if data.startswith(signature)), None)
				if suffix:
					media = Path.home() / '.cache' / 'vscode-custom-ide' / 'attachments'
					media.mkdir(mode=0o700, parents=True, exist_ok=True)
					with tempfile.NamedTemporaryFile(dir=media, prefix='studio-', suffix=suffix, delete=False) as f:
						f.write(data)
						path = Path(f.name).name
			except (ValueError,OSError):
				pass
	if path:
		return '![Generated image](' + quote(path.replace('\\','/'),safe='/:') + ')'
	failure = item.get('failure') or {}
	return str(failure.get('message') or '이미지 파일을 받지 못했습니다.')[:400]


def codex_activity(item, status):
	kind = item['type']
	event = dict(id=item['id'],type=kind,label=str(item.get('command') or item.get('tool') or
				 item.get('query') or kind)[:1800],status=item.get('status') or status,
				 output=(item.get('aggregatedOutput') or '')[:3200],exit=item.get('exitCode'))
	if kind == 'commandExecution':
		event['command'] = (item.get('command') or event['label'])[:24000]
		output=item.get('aggregatedOutput') or ''
		if output and event['status']=='completed' and 'tokens truncated' not in output:
			event['outputLines']=output.count('\n')+int(not output.endswith('\n'))
		if len(output)>3200:event['output']=output[:1600]+'\n…\n'+output[-1600:]
		event['cwd'] = str(item.get('cwd') or '')[:1024]
		event['actions'] = [{k:a[k][:1024] for k in ('type','path','name','query') if isinstance(a.get(k),str)}
							for a in (item.get('commandActions') or [])[:12] if isinstance(a,dict)]
		for action,raw in zip(event['actions'],(a for a in (item.get('commandActions') or [])[:12] if isinstance(a,dict))):
			for key in ('startLine','endLine','start_line','end_line','offset','limit'):
				if type(raw.get(key)) is int:action[key]=raw[key]
	if kind == 'fileChange':
		patches=[]
		budget=72000
		for change in (item.get('changes') or [])[:40]:
			if not isinstance(change,dict) or not isinstance(change.get('path'),str):continue
			row=dict(path=change['path'][:1024])
			patches.append(row)
			diff=change.get('diff')
			if not isinstance(diff,str) or not diff or budget<=0:continue
			op=change.get('kind')
			if isinstance(op,dict):op=op.get('type')
			if op in ('add','delete') and not diff.startswith('@@'):
				diff='\n'.join(('+' if op=='add' else '-')+line for line in diff.splitlines())
			n=min(24000,budget)
			row.update(patch=diff[:n],positioned='@@ -' in diff,truncated=len(diff)>n)
			budget-=len(row['patch'])
		event['files']=[a['path'] for a in patches]
		if len(patches)==1:event.update(patches[0])
		elif patches:event['filePatches']=patches
	return event


def codex_delegation(item, workers):
	states = item.get('agentsStates') or item.get('agentStates') or {}
	targets = list(dict.fromkeys([*(item.get('receiverThreadIds') or []), *states]))
	tool = item.get('tool')
	failed = item.get('status') in ('failed','interrupted')
	if not targets:
		if tool == 'spawnAgent' and failed:
			yield dict(id=item['id'],type='subagent',label='Spawn agent',status='failed',
					   prompt=str(item.get('prompt') or '')[:1800],output='Agent creation failed')
		return
	for target in targets:
		state=states.get(target) or {}
		event=workers.setdefault(target,dict(id='subagent:'+target,type='subagent',role='Codex',
										   label='Agent '+str(len(workers)+1),status='inProgress'))
		if tool=='spawnAgent':
			event['prompt']=str(item.get('prompt') or '')[:1800]
			if item.get('model'): event['role']=str(item['model'])[:80]
		if state.get('message'): event['output']=str(state['message'])[:4200]
		status=state.get('status')
		if failed and tool=='spawnAgent' or status in ('errored','notFound'):
			event['status']='failed'
		elif status=='completed':
			event['status']='completed'
		elif status in ('interrupted','shutdown') and event['status']!='completed':
			event['status']='interrupted'
		elif status in ('running','pendingInit') and (event['status']=='inProgress' or tool in ('resumeAgent','followupTask','sendInput')):
			event['status']='inProgress'
		yield dict(event)


def codex_title(value):
	return ' '.join(value.split())[:120] if isinstance(value,str) else ''


def codex_names(ids):
	# Some Codex versions record explicit names only in local state.
	# threads.title is generally the first prompt, not a generated name.
	if not ids:
		return {}
	index=Path(os.environ.get('CODEX_HOME') or Path.home()/'.codex')/'session_index.jsonl'
	names={}
	try:
		with index.open('rb') as stream:
			for line in stream:
				if len(line)>65536: continue
				try:
					item=json.loads(line)
				except (ValueError,UnicodeError):
					continue
				if not isinstance(item,dict): continue
				uid=item.get('id')
				if isinstance(uid,str) and uid in ids:
					names[uid]=codex_title(item.get('thread_name'))
	except OSError:
		pass
	missing=list(set(ids)-names.keys())
	db=index.with_name('state_5.sqlite')
	if missing and db.is_file() and not db.is_symlink():
		try:
			import sqlite3
			from contextlib import closing
			with closing(sqlite3.connect(db.resolve().as_uri()+'?mode=ro',uri=True,timeout=0.1)) as conn:
				conn.execute('PRAGMA query_only=ON')
				for i in range(0,len(missing),400):
					batch=missing[i:i+400]
					args=','.join('?' for _ in batch)
					for uid,name in conn.execute('SELECT id,name FROM threads WHERE id IN ('+args+')',batch):
						if codex_title(name):names[uid]=codex_title(name)
		except (ImportError,OSError):
			pass
		except sqlite3.Error:
			# Older schema or busy CLI. Keep any available index names.
			pass
	return names


def codex_explicit(thread):
	return next((v for v in (codex_title(thread.get(field)) for field in
				('name','threadName','thread_name','title')) if v),'')


def codex_history_answers(turns):
	# Keep the normal 20k allocation for every turn. Give longer replies
	# additional space, newest first, without multiplying 256k by 100 turns.
	extra=1500000
	for turn in reversed(turns):
		answer=turn['answer']
		limit=min(256000,20000+extra)
		if len(answer)>limit:
			turn['answer']=answer[:limit]
			turn['answerClipped']=True
		extra-=max(0,len(turn['answer'])-20000)


def public_summary(item):
	# Only the provider's public summary array. Never use reasoning text/content.
	parts=item.get('summary')
	if not isinstance(parts,list):return ''
	return '\n\n'.join(s.strip() for s in parts[:16] if isinstance(s,str) and s.strip())[:4096]


def rpc(child, req, emit, cancel):
	send_lock = threading.Lock()
	stopped = threading.Event()
	resume_options = None
	pending = {}
	steering = {}
	current = None
	def inputs(text, images):
		return [dict(type='text',text=text,text_elements=[])] + [dict(type='localImage',path=p) for p in images]
	def ack(key, ok=False):
		emit(steered=dict(requestId=key,ok=ok))
	active = {}
	def write(packet):
		with send_lock:
			child.stdin.write((json.dumps(packet) + '\n').encode())
			child.stdin.flush()

	def call(i, method, **params):
		write(dict(id=i, method=method, params=params))

	def finish(code):
		if primary:
			try:
				call(8,'thread/unsubscribe',threadId=primary)
			except (OSError,ValueError):
				pass
		return code

	def reply(request_id, decision):
		nonlocal allow_remaining
		if request_id not in pending:
			return
		method, expected = pending[request_id]
		if method == 'item/tool/requestUserInput':
			if not isinstance(decision,dict) or set(decision)!=expected:return
			if not all(isinstance(v,str) and v.strip() for v in decision.values()):return
			result = {'answers': {key: {'answers': [value]} for key, value in decision.items()}}
		else:
			if decision not in ('accept','allowTurn','decline'):return
			if decision == 'allowTurn' and mode == 'edit':
				allow_remaining = True
			result = {'decision': 'accept' if decision == 'accept' or (allow_remaining and decision == 'allowTurn') else 'decline'}
		if pending.pop(request_id,None) is None:return
		write(dict(id=request_id, result=result))
		emit(clear=request_id)

	def listen():
		with os.fdopen(control, 'rb') as pipe:
			for line in pipe:
				if line.strip() == b'stop':
					break
				try:
					command = json.loads(line)
					if command.get('op')=='steer':
						key=command['requestId']
						turn_id=current
						if not turn_id or pending or steering:
							ack(key)
							continue
						steering[key]=turn_id
						try:
							call(key,'turn/steer',threadId=primary,expectedTurnId=turn_id,
								 input=inputs(command['text'],command.get('images') or []))
						except (ValueError, KeyError, OSError):
							if steering.pop(key,None): ack(key,None)
					else:
						reply(command['id'], command['decision'])
				except (ValueError, KeyError, TypeError, OSError):
					pass
			stopped.set()
			cancel()

	if not req.get('query'):
		control = os.dup(0)
		threading.Thread(target=listen, daemon=True).start()
	call(1, 'initialize', clientInfo={'name':'agentcode','title':'agentcode','version':'0.1.0'},
		 capabilities={'experimentalApi': True})
	query = req.get('query')
	cwd = str(Path.cwd())
	ref = req.get('ref')
	model = req.get('model')
	mode = req.get('mode')
	allow_remaining = False
	quota_pending = False
	quota_timeout = None
	primary=None
	native_name=None
	workers={}
	commands={}
	summary_parts={}
	preview_bytes=0
	next_sample=0
	history_rows = {}
	history_cursors = set()
	def same_workspace(value):
		return (isinstance(value, str) and os.path.isabs(value)
				and os.path.normcase(os.path.realpath(value)) == os.path.normcase(cwd))
	for line in child.stdout:
		packet = json.loads(line)
		method = packet.get('method')
		p = packet.get('params') or {}
		i = packet.get('id')
		result = packet.get('result') or {}
		if method=='serverRequest/resolved':
			uid=p.get('requestId')
			if pending.pop(uid,None) is not None:emit(clear=uid)
			continue
		# Keep child approvals, isolate notifications.
		target=p.get('threadId')
		if method=='thread/started':
			info=p.get('thread') or {}
			target=info.get('id')
			if info.get('agentNickname') and target:
				row=workers.setdefault(target,dict(id='subagent:'+target,type='subagent',status='inProgress'))
				row['label']=str(info['agentNickname'])[:100]
				row['role']=str(info.get('agentRole') or 'Codex')[:100]
		if primary and target and target!=primary and method and i is None:
			if method in ('turn/started','turn/completed','item/completed','error'):
				row=workers.setdefault(target,dict(id='subagent:'+target,type='subagent',label='Agent '+str(len(workers)+1),role='Codex',status='inProgress'))
				detail=p.get('item') or {}
				if method=='turn/started': row['status']='inProgress'
				elif method=='item/completed' and detail.get('type')=='agentMessage':
					row['output']=str(detail.get('text') or '')[:4200]
				elif method=='turn/completed':
					turn=p.get('turn') or {}
					row['status']=turn.get('status') if turn.get('status') in ('completed','interrupted') else 'failed'
					if turn.get('error'): row['output']=str(turn['error'].get('message') or '')[:1000]
				elif method=='error' and not p.get('willRetry'):
					row.update(status='failed',output=str((p.get('error') or {}).get('message') or '')[:1000])
				else: continue
				emit(activity=dict(row))
			continue
		if not method and i in steering:
			ack(i, steering.pop(i)==result.get('turnId') and 'error' not in packet)
			continue
		if 'error' in packet and i not in (11,12,13,14) and not (query=='catalog' and i==3):
			message=packet['error'].get('message') or 'Request failed'
			# Retry rejected resumes only, never replay turn/start.
			if i==6 and resume_options and not primary and 'already has an active writer' in message.lower():
				delay=next(retries,0)
				if delay:
					if stopped.wait(delay):return 1
					call(6,'thread/resume',**resume_options)
					continue
			emit(data={'type':'error','message':message})
			return finish(1)
		if method and i is not None:
			if method in ('item/commandExecution/requestApproval','item/fileChange/requestApproval',
						  'item/tool/requestUserInput'):
				if allow_remaining and method != 'item/tool/requestUserInput':
					write(dict(id=i,result={'decision':'accept'}))
					continue
				pending[i] = method, {q['id'] for q in (p.get('questions') or [])}
				emit(approval=dict(id=i, method=method, reason=p.get('reason'), command=p.get('command'),
								   cwd=p.get('cwd'), questions=p.get('questions')))
			elif method == 'item/permissions/requestApproval':
				write(dict(id=i, result={'permissions':{},'scope':'turn'}))
			else:
				write(dict(id=i,error={'code':-32601,'message':'Unsupported client request'}))
		elif i == 14 and 'error' not in packet:
			account=result.get('account') or {}
			active['identity']=dict(signedIn=bool(account),label=account.get('email') or account.get('type'),
									plan=account.get('planType'))
		elif i == 13 or method == 'account/rateLimits/updated':
			data = result if i == 13 else p
			limits = (data.get('rateLimitsByLimitId') or {}).get('codex') or data.get('rateLimits') or {}
			if method and limits.get('limitId') not in (None, 'codex'):
				continue
			windows = [limits.get(k) for k in ('primary','secondary')]
			quota = [dict(minutes=w.get('windowDurationMins'), used=w['usedPercent'], reset=w.get('resetsAt'))
					 for w in windows if isinstance(w,dict) and isinstance(w.get('usedPercent'),(int,float))]
			if quota:
				active['quota']=quota
				if not query:
					emit(quota=quota)
			if i == 13:
				quota_pending = False
				if quota_timeout:
					quota_timeout.cancel()
					emit(catalog=active)
					return 0
		elif i == 1:
			write({'method':'initialized','params':{}})
			if query == 'catalog':
				quota_pending = True
				call(14, 'account/read', refreshToken=False)
				call(13, 'account/rateLimits/read')
				call(2, 'model/list', limit=100)
			elif query == 'threads':
				call(4, 'thread/list', limit=100, cwd=cwd, archived=False,
					 sourceKinds=['cli','vscode','exec','appServer'])
			elif query in ('read','files'):
				call(5, 'thread/read', threadId=ref, includeTurns=True)
			elif query:
				return 1
			else:
				opts = dict(cwd=cwd, approvalPolicy='never' if mode=='full' else 'on-request',
							sandbox={'full':'danger-full-access','read':'read-only'}.get(mode,'workspace-write'))
				if model:
					opts['model'] = model
				if req.get('isBot') and (not ref or req.get('forkThrough')):
					opts['threadSource'] = 'agentcode-bot'
				if req.get('forkThrough'):
					call(6, 'thread/fork', threadId=ref, lastTurnId=req['forkThrough'], **opts)
				elif ref:
					resume_options=dict(threadId=ref,excludeTurns=True,**opts)
					retries=iter((.25,.5,1,2))
					call(6,'thread/resume',**resume_options)
				else:
					call(6, 'thread/start', **opts)
		elif i == 2:
			models=active.setdefault('models',[])
			for m in result.get('data') or []:
				if not isinstance(m,dict) or m.get('hidden'):continue
				name=m.get('model') or m.get('id')
				if not name or any(row['id']==name for row in models):continue
				models.append(dict(id=name,label=m.get('displayName') or name,default=m.get('defaultReasoningEffort'),
					efforts=[o['reasoningEffort'] for o in m.get('supportedReasoningEfforts') or [] if isinstance(o,dict) and o.get('reasoningEffort')],
					selected=m.get('isDefault'),tiers=m.get('serviceTiers') or [],desc=m.get('description','')))
			cursor=result.get('nextCursor')
			if isinstance(cursor,str) and cursor and cursor not in history_cursors and len(history_cursors)<3:
				history_cursors.add(cursor)
				call(2,'model/list',limit=100,cursor=cursor)
				continue
			# Preserve discovered models even when optional config or plugin
			# requests fail or the CLI closes before initialization completes.
			if models:emit(catalog=dict(active))
			call(3, 'config/read', cwd=cwd, includeLayers=False)
		elif i == 3:
			cfg = result.get('config') or {}
			# Omit secrets.
			active.update(model=cfg.get('model'), effort=cfg.get('model_reasoning_effort'),
						  mcp=[dict(name=k,enabled=v.get('enabled',True)) for k,v in (cfg.get('mcp_servers') or {}).items() if isinstance(v,dict)],
						  plugins=[dict(name=k,enabled=v.get('enabled',True)) for k,v in (cfg.get('plugins') or {}).items() if isinstance(v,dict)])
			call(11,'plugin/installed',cwds=[cwd])
		elif i == 11:
			installed = [dict(name=item.get('name') or item.get('id'),enabled=item.get('enabled',True))
						 for group in result.get('marketplaces',[]) for item in group.get('plugins',[])
						 if item.get('installed',True)]
			if installed:
				active['plugins'] = installed
			call(12,'skills/list',cwds=[cwd])
		elif i == 12:
			active['skills']=[dict(name=skill['name'], enabled=skill.get('enabled',True),
								   description=(skill.get('description') or '')[:180])
							  for entry in result.get('data',[]) for skill in entry.get('skills',[])][:300]
			emit(catalog=active)
			if not quota_pending:
				return 0
			# Bound usage wait.
			quota_timeout = threading.Timer(1.5, cancel)
			quota_timeout.daemon = True
			quota_timeout.start()
		elif i == 4:
			for t in result['data']:
				if same_workspace(t.get('cwd')) and t.get('threadSource')!='agentcode-bot':
					name=codex_explicit(t)
					history_rows[t['id']]=dict(id=t['id'],title=name or codex_title(t.get('preview')) or 'Untitled',
											   named=bool(name),time=t.get('updatedAt') or t.get('createdAt') or 0)
			cursor=result.get('nextCursor')
			if cursor and cursor not in history_cursors:
				history_cursors.add(cursor)
				call(4,'thread/list',limit=100,cursor=cursor,cwd=cwd,archived=False,
					 sourceKinds=['cli','vscode','exec','appServer'])
				continue
			for uid,name in codex_names({k for k,v in history_rows.items() if not v['named']}).items():
				if name:
					history_rows[uid].update(title=name,named=True)
			emit(threads=list(history_rows.values()))
			return 0
		elif i == 5:
			thread=result['thread']
			if thread.get('threadSource')=='agentcode-bot':
				emit(warning='Use the bot history for this thread.')
				return 1
			if thread.get('id',ref)!=ref or not same_workspace(thread.get('cwd')):
				emit(warning='Choose the original workspace to open this thread.')
				return 1
			turns=[]
			updated=(thread.get('updatedAt') or thread.get('createdAt') or 0)*1000
			for turn in (thread.get('turns') or [])[-100:]:
				text, answer, activities, followups, positions = [], [], {}, [], []
				summaries=[]
				def position():
					return dict(textOffset=len('\n\n'.join(answer).encode('utf-16-le'))//2,order=index)
				for index,item in enumerate(turn.get('items') or []):
					if not isinstance(item,dict) or not item.get('type'): continue
					if item['type']=='userMessage':
						parts=[a['text'] for a in item.get('content') or []
									if isinstance(a,dict) and a.get('type')=='text' and isinstance(a.get('text'),str)]
						if text and parts:
							positions.append(position())
							followups.append('\n'.join(parts)[:6000])
						else:text.extend(parts)
					if item['type']=='reasoning':
						summary=public_summary(item)
						if summary:
							summaries.append(dict(id=item.get('id') or str(index),text=summary,**position()))
					if item['type']=='agentMessage':
						answer.append(item.get('text') or '')
					if item['type']=='imageGeneration':
						answer.append(generated_image(item))
					if item['type']=='collabAgentToolCall' and item.get('id'):
						for event in codex_delegation(item,workers):
							old=activities.get(event['id'])
							event.update(position() if not old else {k:old[k] for k in ('textOffset','order')})
							activities[event['id']]=event
							if len(activities)>100: del activities[next((k for k,a in activities.items() if a['type'] not in ('fileChange','subagent')),next(iter(activities)))]
					if item['type'] in ('commandExecution','fileChange','mcpToolCall','webSearch') and item.get('id'):
						activities[item['id']] = dict(codex_activity(item,'completed'),**position())
						if len(activities)>100:
							del activities[next(iter(activities))]
				if text or answer:
					turns.append(dict(id=turn['id'],nativeTurn=turn['id'],time=turn.get('startedAtMs') or updated,
									  prompt='\n'.join(text)[:6000],answer='\n\n'.join(answer),
									  changes=[],tools=[],activities=activities,followups=followups,followupPositions=positions,finishedAt=turn.get('completedAtMs')))
					if summaries and query!='files':turns[-1]['summaries']=summaries[-12:]
					if len(turns)>20 and turns[-21]['activities']:
						turns[-21]['activities']={}
						turns[-21]['activityClipped']=True
			if query=='files':
				emit(files=[],edits={t['id']:t['activities'] for t in turns[-20:]})
			else:
				name=codex_explicit(thread) or codex_names({ref}).get(ref)
				codex_history_answers(turns)
				emit(transcript=turns,nativeTime=updated,nativeTitle=name or None)
			return 0
		elif i == 6 and not (primary or query):
			primary = thread = result['thread']['id']
			if stopped.is_set():return finish(1)
			if (result['thread'].get('status') or {}).get('type')=='active':
				emit(data={'type':'error','message':'작업이 끝나면 다시 보내 주세요.'})
				return finish(1)
			if req.get('forkThrough'):
				turns = result['thread'].get('turns') or []
				if turns and turns[-1]['id'] != req['forkThrough']:
					emit(data={'type':'error','message':'The installed CLI did not fork at the requested turn.'})
					return finish(1)
			if mode=='full' and (result.get('approvalPolicy','never')!='never' or
					(result.get('sandbox') or {}).get('type','dangerFullAccess')!='dangerFullAccess'):
				emit(warning='CLI policy limits Full Permissions.')
				mode = 'restricted'
			native_name=codex_explicit(result['thread'])
			emit(data={'type':'thread.started','thread_id':thread},nativeTitle=native_name or None)
			opts=dict(threadId=thread,input=inputs(req['prompt'],req['images']),summary='auto')
			if mode=='full':
				opts.update(approvalPolicy='never',sandboxPolicy={'type':'dangerFullAccess'})
			if model:
				opts['model'] = model
			if req.get('effort'):
				opts['effort'] = req['effort']
			if req.get('tier'):
				opts['serviceTierForTurn'] = req['tier']
			call(7, 'turn/start', **opts)
		elif (method == 'turn/started' or i == 7) and (p or result).get('turn',{}).get('id'):
			if primary and (i==7 or target==primary):
				current=(p or result)['turn']['id']
				emit(nativeTurn=current)
		elif method=='thread/name/updated' and primary and target==primary:
			native_name=codex_title(p.get('threadName') or p.get('name'))
			emit(nativeTitle=native_name)
		elif method=='item/commandExecution/terminalInteraction':
			# An empty write polls the process. Never forward terminal input.
			if current and p.get('turnId')==current and p.get('stdin')=='':
				emit(phase='terminalWait')
		elif method=='item/commandExecution/outputDelta':
			# Keep a small tail even during high-throughput commands. The terminal
			# event below remains authoritative and flushes any unsent last chunk.
			uid=p.get('itemId')
			state=commands.get(uid)
			delta=p.get('delta')
			if not state or not isinstance(delta,str) or not delta: continue
			if current and p.get('turnId',current)!=current: continue
			state['tail']=(state['tail']+delta[-3200:])[-3200:]
			now=time.monotonic()
			if now>=state['next'] and now>=next_sample:
				# The SSH replay log also carries these previews. For verbose
				# multi-hour jobs share a smaller sample budget across commands.
				sampling=preview_bytes>=8*1024*1024
				preview=dict(id=uid,tail=state['tail'][-(320 if sampling else 1600):])
				emit(commandOutput=preview)
				preview_bytes+=len(json.dumps(preview))+24
				state['next']=now+1
				if sampling:next_sample=now+10
		elif method=='item/reasoning/summaryTextDelta':
			uid,part,delta=p.get('itemId'),p.get('summaryIndex'),p.get('delta')
			if not current or target!=primary or p.get('turnId')!=current:continue
			if not isinstance(uid,str) or not isinstance(part,int) or not 0<=part<16 or not isinstance(delta,str):continue
			if uid not in summary_parts and len(summary_parts)>=12:continue
			state=summary_parts.setdefault(uid,dict(parts={},size=0,next=0))
			if not delta or state['size']>=4096:continue
			delta=delta[:4096-state['size']]
			state['size']+=len(delta)
			state['parts'][part]=state['parts'].get(part,'')+delta
			now=time.monotonic()
			if now>=state['next']:
				state['next']=now+.32
				emit(summaryUpdate=dict(id=uid,text='\n\n'.join(v for k,v in sorted(state['parts'].items()))[:4096]))
		elif method == 'item/agentMessage/delta':
			emit(delta=p.get('delta',''))
		elif method in ('item/started','item/completed'):
			item=p['item']
			kind=item['type']
			if kind=='reasoning':
				if current and p.get('turnId',current)!=current:continue
				uid=item.get('id')
				if method=='item/completed' and isinstance(uid,str):
					state=summary_parts.pop(uid,{})
					text=public_summary(item) or '\n\n'.join(v for k,v in sorted(state.get('parts',{}).items()))[:4096].strip()
					if text:emit(summaryUpdate=dict(id=uid,text=text))
				emit(phase='thinking' if method=='item/started' else 'waiting')
			elif kind=='agentMessage' and method=='item/completed':
				emit(message=item.get('text',''))
			elif kind=='imageGeneration':
				emit(activity=dict(id=item['id'],type=kind,label='이미지 생성',status=item.get('status','inProgress')))
				if method=='item/completed':
					emit(message=generated_image(item))
			elif kind=='collabAgentToolCall':
				for event in codex_delegation(item,workers): emit(activity=event)
				if item.get('tool')!='spawnAgent' and item.get('status')=='failed':
					emit(activity=codex_activity(item,'failed'))
			elif kind in ('commandExecution','fileChange','mcpToolCall','webSearch','imageView'):
				event=codex_activity(item,method.split('/')[1])
				if kind=='commandExecution':
					uid=item['id']
					if method=='item/started':
						commands[uid]=dict(tail='',next=0)
						if len(commands)>100:del commands[next(iter(commands))]
					else:
						state=commands.pop(uid,None)
						if state and not event['output']:event['output']=state['tail']
				emit(activity=event)
		elif method=='turn/plan/updated':
			emit(plan=p.get('plan',[]))
		elif method=='thread/tokenUsage/updated':
			emit(usage=p['tokenUsage'])
		elif method=='turn/completed' and primary:
			current=None
			for key in list(steering):
				if steering.pop(key,None): ack(key,None)
			turn=p['turn']
			if turn.get('error'):
				emit(data={'type':'error','message':turn['error']['message']})
			if not native_name and not req.get('isBot') and turn.get('status')=='completed':
				name=codex_names({primary}).get(primary)
				if name:emit(nativeTitle=name)
			return finish(0 if turn.get('status')=='completed' else 1)
		elif method=='error' and not p.get('willRetry'):
			emit(data={'type':'error','message':(p.get('error') or {}).get('message','Agent failed')})
	return 1

