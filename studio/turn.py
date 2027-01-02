"""Host-local comparison and CLI bridge."""
import difflib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time
import base64
import tempfile
import re

if os.name == 'posix':
	os.environ['PATH']=os.pathsep.join([
		str(Path.home()/'.local/bin'), str(Path.home()/'.npm-global/bin'), os.environ.get('PATH','')
	])

lock=threading.Lock()


def emit(**event):
	with lock:
		line=json.dumps(event, ensure_ascii=True)
		print(line, flush=True)
		return len(line)+1


def git(*args):
	return subprocess.check_output(
		['git', '--no-optional-locks', *args], stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12
	)


SCAN_CAP=24000
SOURCE_BYTES=1024 * 1024
SKIP_DIRS={'.git','.svn','.hg','.venv','.tox','.mypy_cache','.pytest_cache','.ruff_cache',
			 'node_modules','__pycache__','dist','out','target','.cache','site-packages',
			 'dist-packages','__pypackages__','.ssh','.gnupg','.codex','.claude','.agentcode','.agcode','.gemini'}
SOURCE_EXT=set('py pyi pyw js jsx ts tsx mjs cjs c cpp cu cuh h hpp rs go java cs kt swift rb php lua sh bash ps1 sql r md html css scss vue svelte toml yaml yml json jsonc ini cfg xml'.split())
BINARY_EXT=set('pyc pyo so dll exe class a o obj zip gz xz tar whl bin safetensors pt pth ckpt jpg jpeg png gif webp mp4 pdf npy npz parquet'.split())


def priority(name):
	ext=name.rsplit('.',1)[-1].lower()
	return (0 if ext in ('py','pyi') else 1 if ext in SOURCE_EXT else 2, name.count('/'), name)


def workspace_entries():
	from collections import deque
	dirs=deque(['.'])
	visited=0
	while dirs:
		parent=dirs.popleft()
		visited+=1
		if visited>SCAN_CAP:
			yield None,None
			return
		try:
			with os.scandir(parent) as entries:
				for entry in entries:
					if entry.is_symlink(): continue
					if entry.is_dir(follow_symlinks=False):
						if entry.name in SKIP_DIRS or entry.name=='.next': continue
						if os.path.isfile(os.path.join(entry.path,'pyvenv.cfg')): continue
						if len(dirs)<SCAN_CAP: dirs.append(entry.path)
						else:
							yield None,None
							return
					elif entry.is_file(follow_symlinks=False):
						if entry.name.rsplit('.',1)[-1].lower() in BINARY_EXT: continue
						path=entry.path[2:].replace(os.sep,'/')
						try: st=entry.stat(follow_symlinks=False)
						except OSError: continue
						yield path,(st.st_mtime_ns,st.st_size)
		except OSError:
			continue


def workspace_index():
	rows={}
	for name,stamp in workspace_entries():
		if name is None or len(rows)>=SCAN_CAP:return rows,True
		rows[name]=stamp
	return rows,False


_SAMPLE_FIELDS=frozenset('uptime cpu memory disk network gpus processes users timestamp status'.split())
_HOST_FIELDS=frozenset('id hostname platform'.split())


def telemetry_refresh(old, new):
	if not old or not new or b'"timestamp"' not in old or b'"hostname"' not in old:
		return False
	try:
		a, b=json.loads(old), json.loads(new)
	except (ValueError, RecursionError):
		return False
	if not isinstance(a,dict) or not isinstance(b,dict) or a.keys()!=b.keys():
		return False
	if not (_HOST_FIELDS | _SAMPLE_FIELDS).issubset(a):
		return False
	if not all(isinstance(d['gpus'],list) and d['hostname'] and d['timestamp'] is not None for d in (a,b)):
		return False
	return (a['timestamp']!=b['timestamp'] and
			all(a[k]==b[k] for k in a.keys()-_SAMPLE_FIELDS))


def python_targets(source):
	"""Resolve literal output paths in inline Python without importing or running it."""
	import ast
	try: tree=ast.parse(source)
	except (SyntaxError,ValueError,RecursionError): return
	bindings={}
	def literal(expr):
		if isinstance(expr,ast.Constant) and isinstance(expr.value,str):return expr.value
		if isinstance(expr,ast.Name):return bindings.get(expr.id)
		if isinstance(expr,ast.Call) and expr.args and getattr(expr.func,'id',getattr(expr.func,'attr',''))=='Path':
			return literal(expr.args[0]) if len(expr.args)==1 else None
		if isinstance(expr,ast.BinOp) and isinstance(expr.op,ast.Div):
			left,right=literal(expr.left),literal(expr.right)
			if left and right:return str(Path(left)/right)
	for statement in tree.body:
		if isinstance(statement,ast.Assign):
			for target in statement.targets:
				if isinstance(target,ast.Name):bindings[target.id]=literal(statement.value)
		for node in ast.walk(statement):
			if not isinstance(node,ast.Call):continue
			fn=node.func
			method=getattr(fn,'attr','')
			if method in ('write_bytes','write_text','touch','unlink'):
				yield literal(fn.value)
			elif method=='open' or getattr(fn,'id',None)=='open':
				is_path=method=='open' and not (isinstance(fn.value,ast.Name) and fn.value.id in ('io','builtins'))
				index=0 if is_path else 1
				mode=node.args[index] if len(node.args)>index else next((k.value for k in node.keywords if k.arg=='mode'),None)
				if re.fullmatch(r'(?:[wax][bt+]*|r[bt]*\+[bt]*)',literal(mode) or ''):
					yield literal(fn.value) if is_path else literal(node.args[0]) if node.args else None
			elif method in ('to_csv','to_json','to_excel','savefig') and node.args:
				yield literal(node.args[0])


def command_targets(args, body):
	if not args:return
	cmd=Path(args[0]).name.lower()
	opts=args[1:]
	plain=[v for v in opts if not v.startswith('-')]
	if re.fullmatch(r'python(?:\d+(?:\.\d+)*)?',cmd):
		if '-c' in opts and opts.index('-c')+1<len(opts):yield from python_targets(opts[opts.index('-c')+1])
		elif body and not plain:yield from python_targets(body)
	elif cmd=='apply_patch':
		yield from re.findall(r'^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$',body or '\n'.join(opts),re.M)
	elif cmd=='sed' and any(re.match(r'^-[a-zA-Z]*i|^--in-place',v) for v in opts):
		expression=False
		remaining=iter(opts)
		for opt in remaining:
			if opt in ('-e','--expression','-f','--file'):
				next(remaining,None);expression=True
			elif re.match(r'^-[ef].+|^--(?:expression|file)=',opt):expression=True
			elif not opt.startswith('-'):
				if expression:yield opt
				expression=True
	elif cmd in ('tee','touch','rm','unlink'):
		yield from plain
	elif cmd in ('cp','mv') and len(plain)==2:
		if cmd=='mv':yield plain[0]
		yield plain[1]
	elif cmd in ('set-content','add-content','out-file','new-item','remove-item') and plain:
		yield plain[0]


def shell_targets(event):
	"""Inspect only direct destinations. A file being read or printed isn't a write."""
	import shlex
	cwd=Path(event.get('cwd') or '.')
	cmd=event.get('command') or ''
	if not isinstance(cmd,str) or len(cmd)>131072:return
	try:
		if re.match(r'^\S*sh\s+-\w*c\s',cmd):
			wrapper=shlex.split(cmd)
			if len(wrapper)!=3:return
			cmd=wrapper[2]
		lines=iter(cmd.splitlines())
		for line in lines:
			if not line.strip():continue
			# shlex strips quotes, so a search for the literal '>' would
			# otherwise look like a redirect to the file being searched.
			if re.search(r"""(['"])[<>;&|]+\1|\\[<>;&|]""",line):continue
			lex=shlex.shlex(line,posix=True,punctuation_chars=True)
			if event.get('type')=='PowerShell':lex.escape=''
			lex.whitespace_split=True
			args=list(lex)
			segment=[]
			body=None
			tokens=iter(args+[';'])
			for token in tokens:
				if token in (';','&&','|','||','&'):
					if segment and segment[0]=='cd' and len(segment)>1:
						cwd/=segment[-1]
					else:
						for name in command_targets(segment,body):
							if name:yield cwd/name
					segment=[]
					body=None
				elif token in ('>','>>','&>','&>>','<','>&','<<'):
					target=next(tokens,'')
					if token=='<<':
						payload=[]
						for row in lines:
							if row.lstrip('\t')==target.lstrip('-'):break
							payload.append(row)
						body='\n'.join(payload)
					elif '>' in token and token!='>&' and target and target!=';':
						yield cwd/target
				else:segment.append(token)
	except (ValueError,IndexError,RecursionError,OSError):return


class Changes:
	def __init__(self, *, attributed_only=False):
		self.attributed_only=attributed_only
		self.started_at=time.time_ns()
		self.root=Path.cwd()
		self.seen={}
		self.explicit=set()
		self.reported_explicit=0
		self.preview_bytes=0
		self.next_preview=0
		self.reserve=2 * SOURCE_BYTES
		self.order={}
		self.previous={}
		self.limit=False
		try:
			self.head=git('rev-parse', '--verify', 'HEAD').decode().strip()
			self.prefix=git('rev-parse', '--show-prefix').decode().rstrip('\n')
		except (OSError, subprocess.SubprocessError):
			self.head=None
		self.before={}
		self.remaining=(12 if self.head else 32) * 1024 * 1024
		self.start=self.index()
		self.initial_limit=self.limit
		distinct={}
		read_budget=96 * 1024 * 1024
		for name in sorted(self.start,key=lambda n:(not Path(n).name.startswith('telemetry-'),priority(n))):
			stamp=self.start[name]
			if stamp is None:
				self.before[name]=b''
			elif stamp[1] <= self.file_limit(name):
				if stamp[1]>read_budget or stamp[1]>self.remaining:
					self.limit=True
					continue
				data=self.read(name)
				if data is None: continue
				read_budget -= len(data)
				if b'\0' in data: continue
				if data not in distinct:
					self.remaining -= len(data)
				self.before[name]=distinct.setdefault(data,data)

	def file_limit(self,name):
		return SOURCE_BYTES if not self.head and priority(name)[0] < 2 else 524288

	def read(self, name):
		p=Path(name)
		try:
			p.resolve().relative_to(self.root)
			if p.is_symlink() or not p.is_file() or p.stat().st_size > self.file_limit(name):
				return None
			return p.read_bytes()
		except (OSError,ValueError,RuntimeError):
			return None

	def index(self,targets=None):
		result={}
		if self.head:
			# Avoid rescanning a whole repository for a handful of targets.
			# Keep argv bounded even when a patch touches many files.
			paths=sorted(targets) if targets and sum(len(p)+1 for p in targets)<7000 else ['.']
			raw=git('--literal-pathspecs','status','--porcelain=v1','--no-renames','-z','-uall','--',*paths)
			names=(s[3+len(self.prefix):] for s in raw.decode(errors='replace').split('\0')
					 if s and s[3:].startswith(self.prefix))
		else:
			rows,partial=workspace_index()
			self.limit |= partial
			return rows
		for name in names:
			if targets is not None and name not in targets:continue
			if len(result) >= 3000:
				self.limit=True
				break
			p=Path(name)
			try:
				p.resolve().relative_to(self.root)
				if p.is_symlink() or p.is_dir():
					continue
				st=p.stat()
				result[name]=(st.st_mtime_ns, st.st_size)
			except FileNotFoundError:
				result[name]=None
			except (OSError, ValueError):
				continue
		return result

	def note_activity(self, event):
		if event.get('status') in ('failed','declined','denied'):return
		if event.get('cwd') and not isinstance(event['cwd'],str):return
		if event.get('type') in ('commandExecution','Bash','PowerShell'):
			paths=(str(p) for p in shell_targets(event) if not re.search(r'[$<>`*?\[\]{}|&]',str(p)))
		elif event.get('type') in ('Edit','Write','MultiEdit','fileChange','NotebookEdit'):
			paths=[event.get('path'),event.get('file_path'),event.get('notebook_path')]
			if isinstance(event.get('files'),list):paths.extend(event['files'])
		else:return
		for path in paths:
			if not isinstance(path,str): continue
			try:
				p=Path(path)
				if not p.is_absolute() and event.get('cwd') and event.get('type') not in ('commandExecution','Bash','PowerShell'):
					p=Path(event['cwd'])/p
				name=p.resolve().relative_to(self.root).as_posix()
				if p.is_symlink() or name in self.explicit: continue
				if self.head:
					self.explicit.add(name)
					continue
				if set(Path(name).parts) & SKIP_DIRS or name.rsplit('.',1)[-1].lower() in BINARY_EXT: continue
				self.explicit.add(name)
				if name in self.before or name in self.previous or event.get('status') not in ('inProgress','started'): continue
				try: st=p.stat()
				except FileNotFoundError:
					if name not in self.start: self.before[name]=b''
					continue
				stamp=(st.st_mtime_ns,st.st_size)
				if st.st_mtime_ns>=self.started_at or not p.is_file() or self.start.setdefault(name,stamp)!=stamp: continue
				data=self.read(name)
				if data is not None and len(data)<=self.reserve and b'\0' not in data and p.stat().st_mtime_ns==st.st_mtime_ns:
					self.before[name]=data
					self.reserve-=len(data)
			except (OSError,ValueError,RuntimeError): pass

	def refresh(self, *, background=False):
		# Events arrive on the CLI reader thread. Snapshot the targets before
		# reading files so a concurrent new edit is picked up on the next scan.
		explicit=self.explicit.copy()
		if self.attributed_only and not explicit:return
		if self.attributed_only:
			now=self.index(explicit) if self.head else {}
		else:
			now=self.index()
		direct=set()
		if not self.head:
			direct=(explicit | self.previous.keys()) - now.keys()
			for name in direct:
				p=Path(name)
				try:
					if p.resolve()!=self.root/name or not p.is_file(): continue
					st=p.stat()
					now[name]=(st.st_mtime_ns,st.st_size)
				except (OSError,ValueError,RuntimeError): pass
		candidates=explicit if self.attributed_only else self.start.keys() | now.keys()
		changed={n: now.get(n, False) for n in candidates
				   if now.get(n, False) != self.start.get(n, False)}
		if not self.head:
			for name in list(changed):
				if name not in now:
					try: os.lstat(name)
					except FileNotFoundError: continue
					except OSError: pass
					del changed[name]
				elif name not in self.start and self.initial_limit and name not in explicit:
					if now[name][0] < self.started_at: del changed[name]
		for name in list(changed):
			old=self.before.get(name)
			if (name not in explicit and old and b'"hostname"' in old and
					b'"timestamp"' in old and telemetry_refresh(old,self.read(name))):
				del changed[name]
		if changed == self.previous and self.reported_explicit==len(explicit):
			return
		# Training logs can change on every scan. Each preview contains all
		# snapshots, even when only one log grew. Coalesce these refreshes
		# after a burst, without dropping new files, code edits or the last scan.
		if (background and time.monotonic()<self.next_preview
				and self.reported_explicit==len(explicit)
				and changed.keys()==self.previous.keys()
				and all(changed[n]==self.previous[n] for n in explicit if n in changed)):
			return
		self.reported_explicit=len(explicit)
		timestamp=time.time_ns()
		self.order={n:(self.order[n] if n in self.previous and self.previous[n]==stamp
						 else stamp[0] if stamp else timestamp) for n,stamp in changed.items()}
		self.previous=changed
		picked=sorted(changed,key=lambda n: (self.order[n],n) if self.head else
						(n in explicit, -priority(n)[0], self.order[n],n))
		stamps={n:changed[n] for n in picked[-50:]}
		self.seen=stamps
		changes=[]
		budget=180000
		snapshot_budget=240000
		for name in reversed(stamps):
			old=self.before.get(name)
			# A direct stat can be a new path or an old file outside the
			# initial index. Never assume a blank baseline for the latter.
			fresh=(self.attributed_only and name in direct and now.get(name) and now[name][0]>=self.started_at
				   and '.next' not in Path(name).parts)
			if name not in self.start and (name not in direct or fresh) and not (self.limit if self.head else self.initial_limit):
				old=b''
				if self.head:
					ref=self.head + ':' + self.prefix + name
					try:
						old=git('show', ref) if int(git('cat-file', '-s', ref)) <= 524288 else None
					except subprocess.CalledProcessError:
						pass
			exists=Path(name).exists()
			new=self.read(name) if exists else b''
			if self.head and name not in self.start and name not in explicit and telemetry_refresh(old,new):
				continue
			if old == new and old is not None and (old or exists == (name in self.start)):
				continue
			change=dict(file=name, attributed=name in explicit, stamp=str(self.order[name]), deleted=not exists, patch='', added=0, removed=0)
			if old is not None and new is not None and b'\0' not in old + new and budget > 0:
				a, b=[v.decode(errors='replace').splitlines() for v in (old, new)]
				rows=list(difflib.unified_diff(a, b, n=2, lineterm=''))[2:]
				change.update(added=sum(s.startswith('+') for s in rows),
							  removed=sum(s.startswith('-') for s in rows))
				patch='\n'.join(rows)
				limit=min(budget, 24000)
				change['patch']=patch[:limit] + ('\n…' if len(patch) > limit else '')
				budget -= len(change['patch'])
				if len(old) + len(new) <= snapshot_budget:
					change['snapshot']=[v.decode(errors='replace') for v in (old, new)]
					snapshot_budget -= len(old) + len(new)
			changes.append(change)
		preview=dict(changes=changes[::-1],overflow=picked[:-50],ownedOverflow=[n for n in picked[:-50] if n in explicit])
		size=emit(**preview)
		if background and size:
			self.preview_bytes+=size
			if self.preview_bytes>8*1024*1024:
				self.next_preview=time.monotonic()+min(30,size/8192)


def cli_args(exe,*args):
	return [*(exe if isinstance(exe,list) else [exe]),*args]

def agy_models(raw):
	# Keep the CLI's order and concrete variant IDs. Never infer support for
	# thought levels from another model or another user's account.
	models,seen,groups=[],set(),{}
	for row in raw.decode(errors='replace').splitlines():
		row=re.sub(r'\x1b\[[0-9;]*m','',row).strip()
		parts=re.split(r'\t+| {2,}',row,maxsplit=1)
		if len(parts)!=2:continue
		name,label=parts[0],parts[1].strip()
		if not label or name in seen or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,120}',name):continue
		if name.lower() in ('model','id','model_id'):continue
		seen.add(name)
		base,_,level=name.rpartition('-')
		if not base or level not in ('low','medium','high','xhigh','max','minimal','ultra'):
			if name not in groups:
				groups[name]=dict(id=name,label=label,efforts=[])
				models.append(groups[name])
			continue
		if base not in groups:
			groups[base]=dict(id=base,label=label.rsplit(' (',1)[0],efforts=[])
			models.append(groups[base])
		entry=groups[base]
		entry.setdefault('default',level)
		entry['efforts'].append(level)
		entry.setdefault('variants',{})[level]=name
	return models

def claude_model_rows(rows):
	models,seen=[],set()
	for row in rows:
		if not isinstance(row,dict):continue
		value=row.get('value')
		if not isinstance(value,str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,112}(?:\[1m\])?',value):continue
		# Older chat services only accept simple identifiers on the wire.
		key=value.replace('[1m]',':ctx-1m')
		if key in seen:continue
		seen.add(key)
		resolved=str(row.get('resolvedModel') or '')[:160]
		name=str(row.get('displayName') or value)[:100]
		desc=str(row.get('description') or '')[:400]
		match=re.search(r'\b(opus|sonnet|haiku|fable)[- ](\d+)(?:[-.](\d{1,2})\b)?',resolved+' '+value+' '+desc+' '+name,re.I)
		label=name
		if match:
			family,major,minor=match.groups()
			version=family.title()+' '+major+('.'+minor if minor else '')
			label=version if name.lower() in (family.lower(),value.lower(),'claude '+family.lower()) else name
			if version.lower() not in label.lower():label+=' · '+version
			if value=='default':label='Default · '+version
		if value.endswith('[1m]') and '1m' not in label.lower():label+=' · 1M'
		levels=row.get('supportedEffortLevels')
		if not isinstance(levels,list):levels=['low','medium','high'] if row.get('supportsEffort') else []
		efforts=[e for e in levels if isinstance(e,str) and re.fullmatch('[a-z][a-z0-9-]{0,24}',e)]
		models.append(dict(id='' if value=='default' else key,label=label,efforts=efforts,
			desc=' · '.join(filter(None,[resolved or value,desc]))))
	return models

def claude_models(exe):
	# SDK initialization only. No user turn, hooks, tools, MCP servers, or saved session.
	packet=dict(type='control_request',request_id='catalog',request=dict(subtype='initialize'))
	try:
		cmd=cli_args(exe,'-p','--input-format','stream-json','--output-format','stream-json','--verbose',
			'--no-session-persistence','--tools','','--strict-mcp-config','--disable-slash-commands',
			'--settings','{"disableAllHooks":true}')
		proc=subprocess.run(cmd,input=(json.dumps(packet)+'\n').encode(),stdout=subprocess.PIPE,
			stderr=subprocess.DEVNULL,timeout=10)
		for line in proc.stdout.splitlines():
			try:msg=json.loads(line)
			except ValueError:continue
			if not isinstance(msg,dict) or msg.get('type')!='control_response':continue
			response=msg.get('response') or {}
			if response.get('request_id')!='catalog':continue
			rows=(response.get('response') or {}).get('models')
			if isinstance(rows,list) and rows:
				models=claude_model_rows(rows)
				if models:return models
	except (OSError,ValueError,AttributeError,subprocess.SubprocessError):
		pass
	return [dict(id=n,label=n.title(),fallback=True,desc='CLI 모델 정보를 불러오지 못했습니다 · '+n,efforts=[])
			for n in ('sonnet','opus','haiku','fable')]

def claude_model_arg(value):
	return value[:-7]+'[1m]' if value.endswith(':ctx-1m') else value

def installed(agent, exe, profile_home=None):
	home=Path(profile_home) if profile_home else Path.home()
	def config(file):
		try:
			return json.loads(file.read_text(encoding='utf8'))
		except (OSError,ValueError):
			return {}
	if agent=='claude':
		directory=Path(os.environ.get('CLAUDE_CONFIG_DIR',home/'.claude'))
		cfg=config(directory/'.claude.json' if 'CLAUDE_CONFIG_DIR' in os.environ else home/'.claude.json')
		servers={**cfg.get('mcpServers',{}),**cfg.get('projects',{}).get(str(Path.cwd()),{}).get('mcpServers',{}),
				 **config(Path('.mcp.json')).get('mcpServers',{})}
		plugins=config(directory/'settings.json').get('enabledPlugins',{})
		roots=[directory/'skills',Path('.claude/skills')]
	else:
		servers={}
		plugins={}
		roots=[home/'.gemini/antigravity/skills',Path('.agents/skills')]
		try:
			raw=subprocess.check_output(cli_args(exe,'plugin','list','--json'),stderr=subprocess.DEVNULL,timeout=4)
			plugins={p['name']:p.get('enabled',True) for p in json.loads(raw) if isinstance(p,dict) and 'name' in p}
		except (ValueError,OSError,subprocess.SubprocessError):
			pass
		for file in [home/'.gemini/antigravity/mcp_config.json',home/'.gemini/antigravity-cli/mcp_config.json',home/'.gemini/config/mcp_config.json']:
			servers.update(config(file).get('mcpServers',{}))
	return dict(mcp=[dict(name=k,enabled=not v.get('disabled',False)) for k,v in servers.items() if isinstance(v,dict)],
				plugins=[dict(name=k,enabled=bool(v)) for k,v in plugins.items()],
				skills=[dict(name=p.parent.name,enabled=True) for root in roots for p in root.glob('*/SKILL.md')])


def prepare_attachments(request, upload_home=None):
	if request.get('rpc') or request.get('login') or not request.get('acp') and '--output-format' not in request['cmd']:
		return
	agy=request.get('agent')=='agy'
	packet=json.loads(request['input']) if agy and not request.get('acp') else None
	text=packet['message']['content'] if packet else request['input']
	media=(upload_home or Path.home())/'.cache'/'vscode-custom-ide'/'attachments'
	paths=[]
	for name in request.get('images',[]):
		p=Path(name)
		if (not re.fullmatch(r'studio-[\w-]+\.(?:png|jpg|gif|webp)',p.name) or
			p.parent not in (Path(tempfile.gettempdir()),media)
			or p.is_symlink() or not p.is_file() or p.stat().st_size > 16*1024*1024 or len(paths)>=6):
			raise ValueError('Invalid attached image')
		paths.append(p)
	if request.get('acp'):
		request['blocks']=[dict(type='text',text=text)]
		for p in paths:
			mime='image/'+('jpeg' if p.suffix=='.jpg' else p.suffix[1:])
			request['blocks'].append(dict(type='image',mimeType=mime,data=base64.b64encode(p.read_bytes()).decode()))
		return
	if not paths:
		return
	if agy:
		packet['message']['content']=text + '\nAttached images (read these local files):\n' + '\n'.join('@'+str(p) for p in paths)
		request['input']=json.dumps(packet)+'\n'
		return
	blocks=[{'type':'text','text':text}]
	for p in paths:
		mime='image/'+('jpeg' if p.suffix=='.jpg' else p.suffix[1:])
		blocks.append({'type':'image','source':{'type':'base64','media_type':mime,
					  'data':base64.b64encode(p.read_bytes()).decode('ascii')}})
	request['cmd'] += ['--input-format','stream-json']
	request['input']=json.dumps({'type':'user','message':{'role':'user','content':blocks}})+'\n'


def agy_snap(executable):
	# Report the launcher resolved in the CLI's own PATH. No account data leaves the host.
	import shutil
	path=shutil.which(executable)
	return bool(path and Path(path).resolve().name=='snap' and Path(path).name in ('agy','antigravity-cli'))


def configure_profile(request):
	profile=request.get('profile')
	if profile is None:
		return
	agent=request['agent']
	if agent not in ('codex','claude','agy') or not re.fullmatch(r'[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}',profile):
		raise ValueError('Invalid account')
	host=base64.urlsafe_b64encode(request['profileHost'].encode()).decode().rstrip('=')
	directory=Path.home()
	snap=False
	if agent=='agy':
		import mmap, shutil
		exe=shutil.which(request['cmd'][0])
		if not exe:
			raise FileNotFoundError('Antigravity CLI not found')
		if agy_snap(exe):
			snap=True
			exe='/snap/antigravity-cli/current/bin/agy'
		with open(exe,'rb') as binary, mmap.mmap(binary.fileno(),0,access=mmap.ACCESS_READ) as view:
			if view.find(b'AGY_CLI_FORCE_FILE_TOKEN_STORAGE')<0:
				raise ValueError('Update Antigravity CLI to use separate accounts')
			shared_server=view.find(b'no-server')>=0
	base=('snap','antigravity-cli','common','.agentcode') if snap else ('.agentcode',)
	for part in (*base,'accounts','host-'+host,agent,profile):
		directory=directory/part
		directory.mkdir(mode=0o700,exist_ok=True)
		if (directory.is_symlink() or not directory.is_dir() or
				directory.resolve().parent != directory.parent.resolve()):
			raise ValueError('Invalid account directory')
	for key in ('ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN',
				'ANTHROPIC_CUSTOM_HEADERS','AWS_BEARER_TOKEN_BEDROCK','ANTHROPIC_BASE_URL',
				'CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY',
				'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR','CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
				'CLAUDE_CODE_SESSION_ACCESS_TOKEN','CLAUDE_CODE_ORGANIZATION_UUID',
				'OPENAI_API_KEY','CODEX_API_KEY','OPENAI_BASE_URL','OPENAI_ORG_ID','OPENAI_PROJECT_ID',
				'CODEX_HOME','CLAUDE_CONFIG_DIR','CODEX_THREAD_ID','CODEX_INTERNAL_ORIGINATOR_OVERRIDE'):
		os.environ.pop(key,None)
	if agent=='agy':
		for key in ('ANTIGRAVITY_APP_DATA_DIR','ANTIGRAVITY_GEMINI_DIR','ANTIGRAVITY_CONFIG_REL_DIR',
					'ANTIGRAVITY_EXECUTABLE_DATA_DIR','GEMINI_HOME','AGY_ACCOUNT','AGY_UNIFIED_LOGINS',
					'AGY_ADC_AUTH','GOOGLE_APPLICATION_CREDENTIALS','GOOGLE_API_KEY','GEMINI_API_KEY',
					'ANTIGRAVITY_LS_ADDRESS','ANTIGRAVITY_CSRF_TOKEN','AGY_CLI_TOKEN_SEEDED'):
			os.environ.pop(key,None)
		if snap:
			prefix=['/usr/bin/snap','run','--shell','antigravity-cli','-c',
					'export HOME="$1" AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_CLI_DISABLE_AUTO_UPDATE=1; '
					'shift; exec "$SNAP/bin/agy" "$@"','agy',str(directory)]
			request['profileHome']=str(directory)
			request['agyPrefix']=prefix
			args=request['cmd'][1:]
			if shared_server and not request.get('login') and not request.get('query') and not request.get('acp'):
				args=['--no-server',*args]
			request['cmd']=[*prefix,*args]
			return
		os.environ.update(HOME=str(directory),USERPROFILE=str(directory),
						  AGY_CLI_FORCE_FILE_TOKEN_STORAGE='1',AGY_CLI_DISABLE_AUTO_UPDATE='1')
		if shared_server and not request.get('login') and not request.get('query') and not request.get('acp'):
			request['cmd'].insert(1,'--no-server')
		return
	os.environ['CODEX_HOME' if agent=='codex' else 'CLAUDE_CONFIG_DIR']=str(directory)
	if agent=='codex':
		request['cmd'][1:1]=['-c','cli_auth_credentials_store="file"']

def edit_preview(event, data, result=None):
	result=result if isinstance(result,dict) else {}
	hunks=result.get('structuredPatch')
	rows=[]
	if isinstance(hunks,list):
		for h in hunks[:30]:
			if not isinstance(h,dict) or not isinstance(h.get('lines'),list): continue
			if not all(isinstance(h.get(k),int) for k in ('oldStart','newStart')): continue
			rows.append(f"@@ -{h['oldStart']} +{h['newStart']} @@")
			rows.extend(line for line in h['lines'][:301] if isinstance(line,str))
	if not rows:
		pairs=data.get('edits') if event['type']=='MultiEdit' else [data]
		if event['type']=='Write' and isinstance(data.get('content'),str):
			pairs=[dict(old_string='',new_string=data['content'])]
			event['previewKind']='content'
		for pair in (pairs or [])[:32]:
			if not isinstance(pair,dict): continue
			old,new=pair.get('old_string'),pair.get('new_string')
			if not isinstance(old,str) or not isinstance(new,str): continue
			if len(old)+len(new)>(2097152 if str(event.get('id')).startswith('agy:') else 48000):
				event['truncated']=True
				old,new=old[:24000],new[:24000]
			rows.extend(list(difflib.unified_diff(old.splitlines(),new.splitlines(),n=2,lineterm=''))[2:])
	if not rows: return
	text='\n'.join(rows)
	cap=64000 if str(event.get('id')).startswith('agy:') else 12000
	event['patch']=text[:cap]
	event['positioned']=bool(hunks and rows[0].startswith('@@'))
	if event['positioned']: event.pop('previewKind',None)
	event['truncated']=len(text)>cap or bool(event.get('truncated')) or bool(hunks and
		(len(hunks)>30 or any(isinstance(h,dict) and isinstance(h.get('lines'),list) and len(h['lines'])>301 for h in hunks)))


def claude_agent_update(event,status,output=None):
	if status in ('failed','error'):
		event['status']='failed'
	elif status in ('stopped','cancelled','canceled','interrupted','killed'):
		event['status']='interrupted'
	elif status=='completed':
		event['status']='completed'
	if isinstance(output,str) and output:
		event['output']=output[:3200]
	return event


def claude_action(block, actions, result=None):
	kind=block.get('type')
	if kind not in ('tool_use', 'tool_result'):
		return
	uid=block.get('id') if kind == 'tool_use' else block.get('tool_use_id')
	if not isinstance(uid, str) or not uid:
		return
	if kind == 'tool_result':
		event=actions.get(uid)
		if not event:
			return
		if event['type'] in ('Edit','MultiEdit','Write') and not block.get('is_error'):
			edit_preview(event,{},result)
		content=block.get('content')
		if isinstance(content, list):
			content='\n'.join(str(x.get('text','')) for x in content if isinstance(x,dict) and x.get('type')=='text')
		if event['type']=='subagent':
			info=result if isinstance(result,dict) else {}
			if block.get('is_error'):
				return claude_agent_update(event,'failed',content)
			if info.get('isAsync') or info.get('status')=='async_launched' or str(content).startswith('Async agent launched'):
				return event
			if isinstance(info.get('content'),list):
				content='\n'.join(str(b.get('text','')) for b in info['content'] if isinstance(b,dict) and b.get('type')=='text')
			return claude_agent_update(event,info.get('status') or 'completed',content)
		event['status']='failed' if block.get('is_error') else 'completed'
		if isinstance(content,str):
			if event['type']=='Read' and event['status']=='completed':
				file=result.get('file') if isinstance(result,dict) else None
				if isinstance(file,dict) and type(file.get('numLines')) is int and file['numLines']>0:
					start=file.get('startLine') or event.get('start') or 1
					if type(start) is int and start>0:
						event.update(start=start,end=start+file['numLines']-1)
						return event
				numbers=re.findall(r'^\s*(\d+)(?:→|\t)',content,re.M)
				if numbers:
					event.update(start=int(numbers[0]),end=int(numbers[-1]))
			if event['type'] in ('Bash','PowerShell','Grep','Glob') or block.get('is_error'):
				event['output']=content[:3200]
				if content and event['type'] in ('Bash','PowerShell'):
					event['outputLines']=content.count('\n')+int(not content.endswith('\n'))
		return event
	data=block.get('input')
	data=data if isinstance(data,dict) else {}
	name=str(block.get('name') or 'Tool')[:80]
	event=dict(id=uid,type=name,status='inProgress',label=name)
	if name in ('Agent','Task'):
		event.update(type='subagent',role=str(data.get('subagent_type') or 'agent')[:80],
					 label=str(data.get('description') or data.get('name') or 'Agent')[:160],
					 prompt=str(data.get('prompt') or '')[:1800],output='')
	for field in ('file_path','notebook_path','path','command','pattern','description'):
		if isinstance(data.get(field),str):
			event[field]=data[field][:1800]
	if name in ('Edit','MultiEdit','Write'):
		edit_preview(event,data)
	if name=='Read':
		if type(data.get('offset')) is int:event['start']=max(1,data['offset'])
		if type(data.get('limit')) is int and data['limit']>0:
			event['end']=event.setdefault('start',1)+data['limit']-1
	actions[uid]=event
	if len(actions)>30:
		victim=next((k for k,v in actions.items() if v['type']!='subagent' or v['status']!='inProgress'),next(iter(actions)))
		del actions[victim]
	return event


def claude_title(value):
	return ' '.join(value.split())[:120] if isinstance(value,str) else ''


def claude_title_index(folder):
	index=folder/'sessions-index.json'
	try:
		if index.is_symlink() or index.stat().st_size>8*1024*1024:
			return {}
		data=json.loads(index.read_bytes())
		return {e['sessionId']:e for e in data.get('entries',[])
				if isinstance(e,dict) and isinstance(e.get('sessionId'),str)}
	except (OSError,ValueError,TypeError,AttributeError):
		return {}


def claude_title_record(item,names):
	kind=item.get('type')
	if kind=='custom-title':
		names['custom']=claude_title(item.get('customTitle'))
	elif kind=='ai-title':
		names['auto']=claude_title(item.get('aiTitle'))
	elif kind=='session_title':
		names['auto']=claude_title(item.get('session_title') or item.get('title'))
	else:
		return False
	return True


def claude_recent_titles(stream,uid,names):
	start=stream.tell()
	end=stream.seek(0,2)
	# Initial AI names are often near the first prompt, renames near EOF.
	# Bound both reads even if a single tool response spans many megabytes.
	window=512*1024
	regions=[(start,end)] if end-start<=2*window else [(start,start+window),(end-window,end)]
	for lo,hi in regions:
		stream.seek(lo)
		for raw in stream.read(hi-lo).splitlines():
			if not any(k in raw for k in (b'custom-title',b'ai-title',b'session_title')):continue
			try: item=json.loads(raw)
			except (ValueError,UnicodeError): continue
			if isinstance(item,dict) and not item.get('isSidechain') and item.get('sessionId',uid)==uid:
				claude_title_record(item,names)


def claude_project_folders():
	projects=Path(os.environ.get('CLAUDE_CONFIG_DIR') or Path.home()/'.claude')/'projects'
	key=re.sub('[^a-zA-Z0-9]', '-', str(Path.cwd()))
	yield projects/key
	if len(key)>200 and projects.is_dir():
		yield from projects.glob(key[:200]+'-*')


def agy_session_titles(request,ids):
	# The CLI table spans workspaces. Only return IDs known to this profile.
	if request.get('isBot') or not ids:return {}
	exe=request.get('agyPrefix',request['cmd'][0])
	try:
		raw=subprocess.check_output(cli_args(exe,'conversations','list','--limit','0','--sort','age'),
			stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3)
	except (OSError,ValueError,subprocess.SubprocessError):
		return {}
	column=None
	result={}
	for line in re.sub(r'\x1b\[[0-9;]*m','',raw.decode(errors='replace')).splitlines():
		if line.startswith('ID ') and 'TITLE' in line:
			column=line.index('TITLE')
		elif column and line.strip():
			uid=line.split(None,1)[0]
			if uid in ids and line[column:].strip():result[uid]=claude_title(line[column:])
	return result


def first_session_title(request,uid):
	"""Look up the exact CLI session, including resumed turns. Never treat a prompt as a title."""
	if not isinstance(uid,str) or not re.fullmatch(r'[\w-]{1,128}',uid) or request.get('isBot'):
		return ''
	try:
		if request['agent']=='codex':
			import runpy
			names=globals().get('codex_names') or runpy.run_path(str(Path(__file__).with_name('rpc.py')))['codex_names']
			return names({uid}).get(uid,'')
		if request['agent']=='claude':
			for folder in claude_project_folders():
				log=folder/(uid+'.jsonl')
				if folder.is_symlink() or log.is_symlink():continue
				entry=claude_title_index(folder).get(uid,{})
				names=dict(custom=claude_title(entry.get('customTitle')),auto=claude_title(entry.get('aiTitle')))
				if log.is_file():
					with log.open('rb') as f:claude_recent_titles(f,uid,names)
				name=names['custom'] or names['auto'] or claude_title(entry.get('summary'))
				if name:return name
		if request['agent']=='agy':
			return agy_session_titles(request,{uid}).get(uid,'')
	except (OSError,ValueError,subprocess.SubprocessError):
		pass
	return ''


def claude_history(request):
	from collections import deque
	import uuid
	root=Path.cwd()
	target=request.get('ref')
	if request['query']=='read' and not target: raise ValueError('Missing conversation ID')
	entries=[]
	for folder in claude_project_folders():
		if folder.is_symlink() or not folder.is_dir():
			continue
		titles=claude_title_index(folder)
		for file in folder.glob('*.jsonl'):
			if target and file.stem != target:
				continue
			try:
				if str(uuid.UUID(file.stem)) != file.stem or file.is_symlink() or not file.is_file():
					continue
				timestamp=file.stat().st_mtime
				turns=deque(maxlen=100)
				title=None
				entry=titles.get(file.stem,{})
				names=dict(custom=claude_title(entry.get('customTitle')),auto=claude_title(entry.get('aiTitle')))
				with file.open('rb') as stream:
					for raw in stream:
						if len(raw)>8*1024*1024:
							continue
						try:
							item=json.loads(raw)
						except (ValueError, UnicodeError):
							continue
						if not isinstance(item,dict) or item.get('isSidechain'):
							continue
						if item.get('sessionId',file.stem)!=file.stem:
							continue
						if claude_title_record(item,names) or item.get('isMeta'):
							continue
						role=item.get('type')
						if role not in ('user','assistant'):
							continue
						if not item.get('cwd') or os.path.normcase(os.path.realpath(item['cwd'])) != os.path.normcase(str(root)):
							continue
						if not isinstance(item.get('message'),dict): continue
						parts=item['message'].get('content')
						if target and turns and isinstance(parts,list):
							for block in parts:
								if isinstance(block,dict):
									a=claude_action(block,turns[-1]['activities'],item.get('toolUseResult'))
									if a:a.setdefault('textOffset',len(turns[-1]['answer'].encode('utf-16-le'))//2)
						text=parts if isinstance(parts,str) else '\n'.join(
							x['text'] for x in (parts or []) if isinstance(x,dict) and x.get('type')=='text' and isinstance(x.get('text'),str))
						if not text.strip(): continue
						if role=='user':
							if text.startswith('<task-notification>'):
								def tag(name):
									match=re.search('<'+name+'>(.*?)</'+name+'>',text,re.S)
									return match.group(1) if match else ''
								uid=tag('tool-use-id')
								for turn in reversed(turns):
									event=turn['activities'].get(uid)
									if event and event['type']=='subagent':
										claude_agent_update(event,tag('status'),tag('result') or tag('summary'))
										break
								continue
							if text.startswith('[Bot context]'): title=None; break
							if text.startswith(('<local-command-', '<command-name>', '<command-message>')): continue
							title=title or text[:120]
							if not target:
								claude_recent_titles(stream,file.stem,names)
								break
							turns.append(dict(id=item.get('uuid') or str(uuid.uuid4()),prompt=text[:6000],
											  answer='',time=timestamp*1000,changes=[],tools=[],activities={}))
							if len(turns)>20: turns[-21]['activities']={}
						elif turns:
							turns[-1]['answer']=(turns[-1]['answer']+'\n'+text).strip()[:20000]
				if not title: continue
				name=names['custom'] or names['auto'] or claude_title(entry.get('summary'))
				if target:
					if request['query']=='threads':
						edits={}
						for turn in reversed(turns):
							for uid,event in reversed(turn['activities'].items()):
								if event.get('patch') and event.get('status')=='completed':
									edits[uid]=event
									if len(edits)>=60: break
							if len(edits)>=60: break
						return dict(threads=[],edits=edits)
					return dict(transcript=list(turns),nativeTime=timestamp*1000,nativeTitle=name or None)
				entries.append(dict(id=file.stem,title=name or title,named=bool(name),time=timestamp))
			except (OSError, ValueError, TypeError, AttributeError):
				continue
	if target:
		raise ValueError('No matching Claude session in this workspace')
	return dict(threads=sorted(entries,key=lambda row:row['time'],reverse=True))


def agy_action(step,actions):
	if not isinstance(step,dict) or step.get('step_type')!='tool': return
	info=step.get('tool_info')
	info=info if isinstance(info,dict) else {}
	idx=step.get('step_index',step.get('step_id'))
	name=str(step.get('tool_name') or info.get('name') or '').lower()[:80]
	if idx is None:
		idx=next((k[4:] for k,v in reversed(actions.items()) if v['status']=='inProgress' and v['label']==name),
				 'seq'+str(step.get('id') or next((n for n in range(32) if 'agy:seq'+str(n) not in actions),0)))
	uid='agy:'+str(idx)[:100]
	event=actions.get(uid,dict(id=uid,status='inProgress',type='Tool',label=name or 'tool'))
	name=name or event['label']
	raw=info.get('parameters') or info.get('arguments') or step.get('parameters') or {}
	if isinstance(raw,str):
		try: raw=json.loads(raw)
		except ValueError: raw={}
	def normalize(key): return str(key).lower().replace('_','')
	params={normalize(k):v for k,v in raw.items()} if isinstance(raw,dict) else {}
	def field(*names):
		for k in names:
			x=params.get(k)
			if isinstance(x,str) and x.strip():return x[:2400]
	def number(*names):
		for k in names:
			x=params.get(k)
			if isinstance(x,(int,str)) and re.fullmatch(r'\d{1,9}',str(x)):return int(x)
	event['label']=name
	state=str(step.get('state','')).upper()
	err=info.get('error') or step.get('error')
	if err or state in ('FAILED','ERROR','CANCELLED','CANCELED','INTERRUPTED'):
		event['status']='failed'
	elif state in ('DONE','COMPLETED','SUCCESS'):
		event['status']='completed'
	path=field('targetfile','absolutepath','filepath','path','file','targetpath','directorypath','directory','searchpath','dirpath','targetdir','fileuri','uri','location','filename')
	if path and path.startswith('file://'):
		from urllib.parse import urlsplit, unquote
		path=unquote(urlsplit(path).path)
		if os.name=='nt': path=re.sub(r'^/([A-Za-z]:/)',r'\1',path)
	if path:event['path']=path
	cwd=field('cwd','workingdirectory','workdir')
	if cwd:event['cwd']=cwd
	command=field('commandline','command','cmd','shellcommand')
	if name=='schedule':
		event['type']='schedule'
		seconds=number('durationseconds','duration','delayseconds')
		if seconds:event.setdefault('durationSeconds',seconds)
		event.setdefault('startedAt',int(time.time()*1000))
	elif command or name=='run_command':
		event['type']='commandExecution'
		if command:event['command']=command
	elif name in ('read_file','view_file','view_file_outline','read_text_file','read_file_range','view_code_item','open_file'):
		event['type']='Read'
		start=number('startline','start','linenumber','offset')
		end=number('endline','end')
		limit=number('limit','linecount')
		if start is not None:event['start']=max(1,start)
		if end:event['end']=end
		elif limit and limit>0:event['end']=event.setdefault('start',1)+limit-1
	elif name in ('list_dir','list_directory','list_files','ls','list_directory_contents'):
		event['type']='LS'
	elif name in ('replace_file_content','multi_replace_file_content','write_to_file','write_file','edit_file','apply_patch','replace','create_file','update_file'):
		if 'patch' not in event:event['type']='Edit'
		if number('startline'):event['start']=number('startline')
		if number('endline'):event['end']=number('endline')
		if name in ('write_file','write_to_file') and isinstance(params.get('content'),str):
			event['type']='Write'
			edit_preview(event,params)
		elif 'patch' not in event:
			pairs=[]
			chunks=params.get('replacementchunks') or params.get('edits') or [params]
			for chunk in chunks[:32] if isinstance(chunks,list) else []:
				if not isinstance(chunk,dict):continue
				part={normalize(k):v for k,v in chunk.items()}
				old=part.get('targetcontent',part.get('oldstring',part.get('target')))
				new=part.get('replacementcontent',part.get('newstring',part.get('replacement')))
				if isinstance(old,str) and isinstance(new,str):
					pairs.append(dict(old_string=old,new_string=new))
			if pairs:
				event['type']='MultiEdit'
				edit_preview(event,dict(edits=pairs))
	elif name in ('grep_search','grep','find_by_name','find_file','search_files','search_code','search_web','codebase_search','search'):
		event['type']='Grep'
		query=field('query','pattern','searchterm','regex','glob')
		if query:event['pattern']=query
	if event['type']=='Tool':
		event['label']=field('description','taskname','summary') or path or name.replace('_',' ')
	output=info.get('output')
	if err:
		message=err.get('message') if isinstance(err,dict) else err
		if isinstance(message,str):
			if message.startswith('permission check failed for '):event['status']='declined'
			else:event['output']=message[:1600]
	elif isinstance(output,str) and output:
		if event['type']=='Read':
			lines=re.findall(r'^\s*(?:L)?(\d{1,9})[|:\t→]',output[:250000],re.M)
			if lines:event.update(start=int(lines[0]),end=int(lines[-1]))
		elif event['type'] in ('commandExecution','Grep','LS'):
			event['output']=output[:3200]
			if event['type']=='commandExecution':
				event['outputLines']=output.count('\n')+int(not output.endswith('\n'))
	exit_code=info.get('exit_code')
	if type(exit_code) is int:
		event['exit']=exit_code
		if exit_code:event['status']='failed'
	actions[uid]=event
	if len(actions)>30:del actions[next(iter(actions))]
	return event


def agy_account(exe):
	from datetime import datetime
	info={'quota':[]}
	try:
		status=subprocess.run(cli_args(exe,'login','--status'),stdin=subprocess.DEVNULL,
							  stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=5)
		text=status.stdout.decode(errors='replace')
		match=re.search(r'Signed in as\s+([^\s()]+@[^\s()]+)',text,re.I)
		if status.returncode==0:
			info['identity']=dict(signedIn=True,label=match[1][:160] if match else None)
		elif status.returncode==1 and not re.search('unknown|unsupported|unrecognized',text,re.I):
			info['identity']=dict(signedIn=False)
			return info
	except (OSError,subprocess.SubprocessError):
		pass
	try:
		raw=subprocess.check_output(cli_args(exe,'usage','--json'),stdin=subprocess.DEVNULL,
									stderr=subprocess.DEVNULL,timeout=8)
		groups=json.loads(raw)['command']['data']['groups']
		for group in groups[:20]:
			for bucket in group.get('buckets',[])[:12]:
				remaining=bucket.get('remaining_fraction')
				minutes={'weekly':10080,'daily':1440,'hourly':60,'monthly':43200}.get(bucket.get('window'))
				if not minutes or not isinstance(remaining,(int,float)) or not 0<=remaining<=1: continue
				try: reset=int(datetime.fromisoformat(bucket['reset_time'].replace('Z','+00:00')).timestamp())
				except (ValueError,KeyError,TypeError,AttributeError,OverflowError): reset=None
				info['quota'].append(dict(minutes=minutes,used=100*(1-remaining),reset=reset,
										 group=str(group.get('name') or 'Antigravity')[:80]))
	except (ValueError,KeyError,TypeError,AttributeError,OSError,subprocess.SubprocessError):
		pass
	return info


def agy_verification(text,login_url):
	from urllib.parse import urlsplit
	clean=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]','',text)
	if not re.search(r'account[ _-]verification|verification[ _-](?:is )?required|verify (?:your |this |the )?(?:google )?account',clean,re.I):
		return None
	links=[]
	for url in re.findall(r'https://[^\s<>"\x1b]+',clean):
		if url==login_url: continue
		try:
			parsed=urlsplit(url)
			if parsed.netloc.lower() in ('accounts.google.com','antigravity.google','myaccount.google.com','g.co','www.google.com') and not parsed.path.startswith('/o/oauth2'):
				links.append(url)
		except ValueError:
			pass
	return next((u for u in links if urlsplit(u).hostname=='accounts.google.com'),links[0] if links else '')

def agy_login_error(text):
	plain=re.sub(r'https?://\S+', '', text.lower())
	for category,pattern in (
		('grantRejected',r'invalid_grant|invalid (authorization )?code|expired code|code was already'),
		('accessDenied',r'access_denied|permission_denied|not eligible|not available in|forbidden|restricted|not authorized|not allowed|403\b'),
		('authNetwork',r'deadline exceeded|timed? ?out|x509:|certificate|dial tcp|no such host|connection (refused|reset)|network is unreachable|tls handshake'),
		('profileAccess',r'permission denied|read-only file|keyring|failed to (save|write|store|persist)|no space left'),
		('exchangeFailed',r'token exchange|invalid_client|invalid_request|oauth2:'),
		('missingCode',r'no authorization code|login cancelled'),
		('authSetup',r'onboarding|user info|userinfo|user profile|loadcodeassist|license|terms of service')):
		if re.search(pattern,plain):
			return category
	return 'agyFailed'

# AGY print mode owns its language server. Closing its stdin ends background
# tools, even with a saved conversation ID. Hold the original NDJSON stream
# only while it has work. The SSH relay still owns each individual turn.
def agy_ref(req):
	args=req['cmd']
	return args[args.index('--conversation')+1] if '--conversation' in args else req.get('ref')


def agy_transcript(sid):
	if not isinstance(sid,str) or not re.fullmatch(r'[a-fA-F0-9-]{32,40}',sid):return
	root=Path.home()
	for name in ('.gemini','antigravity-cli','brain',sid,'.system_generated','logs','transcript.jsonl'):
		root=root/name
		if root.is_symlink():return
	return root


def agy_unseen(parts,shown):
	# Match each complete public response, preserving all whitespace within
	# it. Stream framing can use one newline where the transcript uses two.
	at=0
	for i,part in enumerate(parts):
		if i:
			if at==len(shown):return '\n\n'+'\n\n'.join(parts[i:])
			if shown[at] not in '\r\n':return ''
			start=at
			while at<len(shown) and shown[at] in '\r\n':at+=1
			if at==len(shown):return '\n'*max(0,2-(at-start))+'\n\n'.join(parts[i:])
		if not shown.startswith(part,at):
			if part.startswith(shown[at:]):return '\n\n'.join(parts[i:])[len(shown)-at:]
			return ''
		at+=len(part)
	return ''


def agy_wait_text(sid, prompt, started, previous=None, shown=''):
	# Background commands and timers can hold stdout open long after a public
	# answer was committed. Return only this exact request's completed text.
	try:
		path=agy_transcript(sid)
		if not path or not path.is_file():return ''
		stamp=path.stat()
		if stamp.st_mtime<started-1 or previous==(stamp.st_size,stamp.st_mtime_ns):return ''
		with path.open('rb') as f:
			f.seek(max(0,os.fstat(f.fileno()).st_size-256*1024))
			if f.tell():f.readline()
			lines=f.readlines()
		answer=[]
		for line in reversed(lines):
			row=json.loads(line)
			kind=row.get('type')
			if row.get('source')=='USER_EXPLICIT' and kind=='USER_INPUT':
				text=str(row.get('content',''))
				match=re.search(r'<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>',text,re.S)
				if not prompt or (match[1] if match else text).strip().replace('\r\n','\n')!=prompt.strip().replace('\r\n','\n'):return ''
				return agy_unseen(list(reversed(answer)),shown)
			if row.get('source')!='MODEL' or kind!='PLANNER_RESPONSE' or row.get('status')!='DONE':continue
			if not row.get('tool_calls') and isinstance(row.get('content'),str):
				text=row['content'].strip()
				if text and (not answer or answer[-1]!=text):answer.append(text)
	except (OSError,ValueError,TypeError,AttributeError):
		pass
	return ''


def agy_children(pid):
	# Linux lists direct children per thread. No system-wide ps, GPU probe
	# or command-line matching. Start time prevents PID reuse.
	found=set()
	try:
		for path in Path('/proc/%d/task'%pid).glob('*/children'):
			try:children=path.read_text().split()
			except OSError:continue
			for child in children:
				try:
					stat=Path('/proc',child,'stat').read_bytes().rsplit(b') ',1)[1].split()
					if stat[0]!=b'Z':found.add((child,stat[19]))
				except (OSError,IndexError):pass
	except OSError:pass
	return found


def agy_address(req,sid):
	import hashlib
	args=list(req['cmd'])
	if '--conversation' in args:
		pos=args.index('--conversation')
		del args[pos:pos+2]
	# Do not reuse a full-permission process in another account, directory,
	# model, permission mode or session. No address contains a user path.
	scope=(os.getuid(),str(Path.home()),req.get('profileHost'),os.getcwd(),args,sid)
	return '\0agcode.agy.'+hashlib.sha256(json.dumps(scope).encode()).hexdigest()


def agy_own_socket(channel):
	import socket,struct
	return struct.unpack('3i',channel.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1]==os.getuid()


def agy_serve(req,peer):
	import select,socket
	cli=subprocess.Popen(req['cmd'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
						 start_new_session=True)
	listener=None
	sid=agy_ref(req)
	jobs=set()
	buffer=bytearray()
	outputs=[cli.stdout,cli.stderr]
	try:
		while True:
			peer.settimeout(12)
			peer.sendall(b'R')
			with peer.makefile('rb') as stream:
				payload=stream.readline(4*1024*1024)
			if not payload.endswith(b'\n'):return
			prompt=json.loads(payload)['message']['content']
			peer.settimeout(None)
			started=time.time()
			previous=None
			path=agy_transcript(sid)
			if path:
				try:
					stamp=path.stat()
					previous=(stamp.st_size,stamp.st_mtime_ns)
				except OSError:pass
			# Snapshot before submitting. A fast command can already have
			# spawned by the time we read the first stdout frame.
			baseline=agy_children(cli.pid)
			cli.stdin.write(payload)
			cli.stdin.flush()
			waiting=False
			next_check=0
			shown=pending=''
			after_tool=False
			buffer.clear()
			ran=False
			finished=False
			while not finished:
				timeout=max(0,next_check-time.monotonic()) if waiting else None
				ready=select.select([peer,*outputs],[],[],timeout)[0]
				if peer in ready:
					# A bridge restart leaves the SSH lease open. Only a real
					# cancellation / dead adapter closes this local connection.
					if cli.poll() is None:cli.terminate()
					return
				if waiting and time.monotonic()>=next_check:
					# Re-parse only when the on-disk transcript changes.
					path=agy_transcript(sid)
					stamp=None
					if path:
						try:
							st=path.stat()
							stamp=(st.st_size,st.st_mtime_ns)
						except OSError:pass
					extra=agy_wait_text(sid,prompt,started,previous,shown) if stamp and stamp!=previous else ''
					previous=stamp or previous
					if extra:
						shown+=extra
						pending+=extra
						after_tool=False
						peer.sendall(json.dumps(dict(event='step_update',step_update=dict(
							step_type='agent_response',text_delta=extra,from_transcript=True))).encode()+b'\n')
					next_check=time.monotonic()+(2 if time.time()-started<30 else 10)
				if cli.stderr in ready:
					chunk=os.read(cli.stderr.fileno(),16384)
					if not chunk:outputs.remove(cli.stderr)
					else:peer.sendall(b'\0E'+json.dumps(chunk.decode(errors='replace')[-2500:]).encode()+b'\n')
				if cli.stdout not in ready:continue
				chunk=os.read(cli.stdout.fileno(),65536)
				if not chunk:
					peer.sendall(b'\0X%d\n'%cli.wait(timeout=3))
					return
				buffer.extend(chunk)
				while b'\n' in buffer:
					raw,_,buffer=buffer.partition(b'\n')
					try:data=json.loads(raw)
					except ValueError:continue
					if not isinstance(data,dict):continue
					result=data.get('result') or {}
					if not isinstance(result,dict):result={}
					sid=sid or data.get('conversation_id') or result.get('conversation_id')
					step=data.get('step_update') or {}
					if not isinstance(step,dict):step={}
					if step.get('step_type')=='tool':
						name=step.get('tool_name')
						after_tool=True
						if not waiting or next_check>time.monotonic()+2:
							waiting=True
							next_check=time.monotonic()+(0 if name=='schedule' else 2)
						if name=='run_command':
							ran=True
					elif step.get('step_type')=='agent_response' and step.get('text_delta'):
						# A late stream echo may be split into tokens. Consume only
						# bytes which were already delivered from the transcript.
						delta=step['text_delta']
						if pending:
							if pending.startswith(delta):
								pending=pending[len(delta):]
								continue
							if pending.startswith('\n') and pending.lstrip('\n'):
								match=pending.lstrip('\n')
								if match.startswith(delta.lstrip('\n')) or delta.lstrip('\n').startswith(match):
									pending=match
									delta=delta.lstrip('\n')
							if pending.startswith(delta):
								pending=pending[len(delta):]
								continue
							if delta.startswith(pending):delta=delta[len(pending):]
							pending=''
							step['text_delta']=delta
							raw=json.dumps(data).encode()
						shown+=delta
						after_tool=False
					# A fast result can beat the next transcript poll. Keep
					# the final text without echoing a completed preview.
					final=result.get('response')
					if data.get('event')=='result' and shown and isinstance(final,str) and final.strip():
						extra=''
						if final.startswith(shown):extra=final[len(shown):]
						elif (after_tool or pending) and not shown.rstrip().endswith(final.strip()) and not shown.startswith(final.strip()):
							extra='\n\n'+final
						if extra:
							peer.sendall(json.dumps(dict(event='step_update',step_update=dict(
								step_type='agent_response',text_delta=extra))).encode()+b'\n')
					peer.sendall(raw+b'\n')
					if data.get('event')=='result':
						finished=True
						break
			# One result is one turn. Ordinary turns release the CLI immediately.
			if ran:
				current=agy_children(cli.pid)
				# Keep only newly launched children, never a pre-existing MCP
				# server or helper whose lifetime matches the CLI itself.
				jobs.update(current-baseline)
			if jobs:jobs.intersection_update(agy_children(cli.pid))
			if not jobs or not sid:
				peer.sendall(b'\0X0\n')
				return
			if not listener:
				listener=socket.socket(socket.AF_UNIX)
				listener.bind(agy_address(req,sid))
				listener.listen(1)
			peer.sendall(b'\0K\n\0X0\n')
			peer.close()
			# Sleep in select. Drain asynchronous notifications between turns
			# without attributing them to the next prompt.
			next_reap=time.monotonic()+15
			while True:
				ready=select.select([listener,*outputs],[],[],max(0,next_reap-time.monotonic()))[0]
				for fd in outputs[:]:
					if fd in ready and not os.read(fd.fileno(),65536):
						if fd==cli.stdout:return
						outputs.remove(fd)
				if listener in ready:
					peer,_=listener.accept()
					if agy_own_socket(peer):break
					peer.close()
				if time.monotonic()>=next_reap:
					next_reap=time.monotonic()+15
					jobs.intersection_update(agy_children(cli.pid))
					if not jobs:return
	finally:
		if listener:listener.close()
		peer.close()
		cli.stdin.close()
		try:cli.wait(timeout=3)
		except subprocess.TimeoutExpired:
			cli.terminate()
			try:cli.wait(timeout=2)
			except subprocess.TimeoutExpired:cli.kill();cli.wait()


def agy_stream(req):
	import socket
	sid=agy_ref(req)
	channel=socket.socket(socket.AF_UNIX)
	if sid:
		try:channel.connect(agy_address(req,sid))
		except (ConnectionRefusedError,FileNotFoundError):channel.close()
		else:
			if not agy_own_socket(channel):raise PermissionError('Unexpected Antigravity owner')
	else:channel.close()
	if channel.fileno()<0:
		channel,peer=socket.socketpair()
		# Fork before starting any reader threads. The owner holds no SSH,
		# transcript, lease or terminal descriptors from the turn adapter.
		if os.fork()==0:
			try:
				channel.close()
				os.setsid()
				with open(os.devnull,'r+b') as f:
					for fd in range(3):os.dup2(f.fileno(),fd)
				for fd in os.listdir('/proc/self/fd'):
					if int(fd)>2 and int(fd)!=peer.fileno():
						try:os.close(int(fd))
						except OSError:pass
				agy_serve(req,peer)
			except Exception:
				try:peer.sendall(b'\0X1\n')
				except OSError:pass
			finally:os._exit(0)
		peer.close()
	# No prompt has been sent yet. A second pane must not silently enqueue
	# a write into a busy CLI or replay an ambiguous request.
	channel.settimeout(5)
	try:
		if channel.recv(1)!=b'R':raise ConnectionError('Antigravity stream unavailable')
	except socket.timeout:
		channel.close()
		emit(data=dict(type='error',message='이 대화에서 다른 요청이 실행 중입니다.'))
		sys.exit(1)
	channel.settimeout(None)

	class Stream:
		stderr=()
		code=1
		def __init__(self):
			self.stdin=self
			self.stdout=self.read()
		def write(self,data):channel.sendall(data)
		def close(self):pass # the owner keeps CLI stdin open until result
		def read(self):
			with channel,channel.makefile('rb') as pipe:
				for line in pipe:
					if line.startswith(b'\0X'):
						self.code=int(line[2:])
						break
					if line.startswith(b'\0E'):emit(diagnostic=json.loads(line[2:]))
					elif line.startswith(b'\0K'):emit(background=True)
					else:yield line
		def wait(self):return self.code
	def cancel(*_):
		try:channel.shutdown(socket.SHUT_RDWR)
		except OSError:pass
	signal.signal(signal.SIGTERM,cancel)
	signal.signal(signal.SIGHUP,cancel)
	return Stream(),cancel


def start_cli(request, stderr):
	child=subprocess.Popen(request['cmd'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
						   stderr=stderr,start_new_session=os.name!='nt')
	def stop(*_):
		if child.poll() is None:
			if os.name=='nt':
				subprocess.run(['taskkill','/PID',str(child.pid),'/T','/F'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
			else:
				try: os.killpg(child.pid,signal.SIGTERM)
				except ProcessLookupError: pass
	if os.name!='nt':
		signal.signal(signal.SIGHUP,stop)
		signal.signal(signal.SIGTERM,stop)
	return child,stop


def interactive_login(request):
	child,stop=start_cli(request,subprocess.STDOUT)
	def controls():
		try:
			with os.fdopen(os.dup(0),'rb',buffering=0) as pipe:
				while True:
					raw=pipe.readline(4098)
					if not raw or raw==b'stop\n': break
					code=raw.strip()
					if ((request['agent']=='claude' and re.fullmatch(rb'[A-Za-z0-9._~+/=-]+#[A-Za-z0-9._~+/=-]+',code)) or
						(request['agent']=='agy' and re.fullmatch(rb'[A-Za-z0-9._~+/=-]{8,4096}',code))):
						child.stdin.write(code+b'\n')
						child.stdin.flush()
		except OSError: pass
		finally: stop()
	threading.Thread(target=controls,daemon=True).start()
	text=''
	link=device=None
	try:
		while True:
			chunk=os.read(child.stdout.fileno(),8192)
			if not chunk: break
			text=(text+chunk.decode(errors='replace'))[-16384:]
			plain=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]','',text)
			if not link:
				match=re.search(r'https://[^\s<>"\x1b]+(?=[\s\x1b])',plain)
				if match:
					link=match.group()
					emit(loginUrl=link)
			if not device and request['agent']=='codex':
				match=re.search(r'(?<![\w/-])[A-Z0-9]{4,5}-[A-Z0-9]{4,5}(?![\w/-])',re.sub(r'https://\S+','',plain))
				if match:
					device=match.group()
					emit(deviceCode=device)
			if request['agent']=='claude' and re.search(r"doesn.t look like the full code|invalid (?:authentication )?code|paste .*again",plain,re.I):
				emit(invalidCode=True)
				text=''
		rc=child.wait()
		if request['agent']=='agy':
			if rc:
				verification=agy_verification(text,link)
				if verification is not None:
					emit(verificationUrl=verification)
				else:
					emit(loginError=agy_login_error(text))
			elif request['cmd'][-2:]==['login','--no-browser']:
				try:
					status=subprocess.run([*request['cmd'][:-2],'login','--status'],
						stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=8)
					if status.returncode:
						emit(loginError='authNotSaved')
						return 1
				except (OSError,subprocess.SubprocessError):
					emit(loginError='authUnverified')
					return 1
		return rc
	finally:
		stop()


def agy_acp(child, req, emit, cancel):
	import uuid
	writer=threading.Lock()
	pending, actions, denied={}, {}, set()
	answer=[]
	sid=req.get('ref')
	replay=bool(req.get('query'))
	history=[]
	prompting=False

	def send(**packet):
		with writer:
			child.stdin.write((json.dumps(dict(jsonrpc='2.0', **packet))+'\n').encode())
			child.stdin.flush()

	def listen():
		with os.fdopen(os.dup(0), 'rb') as pipe:
			for line in pipe:
				if line.strip() == b'stop':
					break
				try:
					cmd=json.loads(line)
					decision=cmd['decision']
					if decision not in ('accept','decline'):
						continue
					remote, uid, options=pending.pop(cmd['id'])
					key=options.get('reject_once' if decision=='decline' else 'allow_once')
					if decision=='decline' or not key:
						denied.add(uid)
					outcome=dict(outcome='selected',optionId=key) if key else dict(outcome='cancelled')
					send(id=remote,result=dict(outcome=outcome))
					emit(clear=cmd['id'])
				except (ValueError, KeyError, TypeError, OSError):
					continue
			cancel()

	def approval(remote, p):
		tool=p.get('toolCall') or {}
		args=tool.get('rawInput') or tool.get('args') or {}
		options={o['kind']:o['optionId'] for o in p.get('options',[])}
		command=args.get('CommandLine') or args.get('command')
		details=command or (json.dumps(args,ensure_ascii=False,indent=2) if args else tool.get('title'))
		if not details or not options.get('allow_once') or len(str(details)) > 20000:
			send(id=remote,result=dict(outcome=dict(outcome='cancelled')))
			return
		token=uuid.uuid4().hex
		pending[token]=remote, tool.get('toolCallId'), options
		emit(approval=dict(id=token,method='session/request_permission',once=True,
					  reason=tool.get('name'),command=details,cwd=args.get('Cwd') or os.getcwd()))

	def update(u):
		kind=u.get('sessionUpdate')
		if kind=='session_info_update' and not replay and claude_title(u.get('title')):
			emit(nativeTitle=claude_title(u['title']))
		elif kind=='agent_thought_chunk' and not replay:
			emit(phase='thinking')
		elif kind in ('agent_message_chunk','user_message_chunk'):
			text=(u.get('content') or {}).get('text') or ''
			if replay:
				if kind=='user_message_chunk':
					history.append(dict(id=uuid.uuid4().hex,prompt=text,answer='',activities={},tools=[],changes=[]))
					del history[:-40]
				elif history:history[-1]['answer']+=text
			elif text and kind=='agent_message_chunk':
				answer.append(text)
				emit(delta=text)
		elif kind=='usage_update' and u.get('size'):
			emit(usage=dict(last=dict(totalTokens=u.get('used')),modelContextWindow=u['size']))
		elif kind in ('tool_call','tool_call_update'):
			uid=u['toolCallId']
			info=dict(parameters=u.get('rawInput') or u.get('args'),output=u.get('rawOutput'))
			event=agy_action(dict(step_type='tool',step_index=uid,tool_name=u.get('name'),
									state=u.get('status'),tool_info=info),actions)
			if uid in denied or event.get('status')=='failed' and str(info['output']).startswith('permission check failed'):
				event.update(status='declined',output='권한이 거부되어 실행하지 않았습니다.')
			if event['status']=='completed':
				for diff in u.get('content') or []:
					if diff.get('type')=='diff' and isinstance(diff.get('newText'),str):
						event.update(type='Edit',path=diff['path'],truncated=False)
						edit_preview(event,dict(old_string=diff.get('oldText') or '',new_string=diff['newText']))
						event.pop('previewKind',None)
						event['positioned']=True
						break
			if replay:
				if history:
					rows=history[-1]['activities']
					event.setdefault('textOffset',len(history[-1]['answer'].encode('utf-16-le'))//2)
					rows[event['id']]=event
					if len(rows)>60:del rows[next((k for k,a in rows.items() if not a.get('patch')),next(iter(rows)))]
			else:emit(activity=event)

	def call(i, method, **params):
		send(id=i,method=method,params=params)
		for line in child.stdout:
			try:
				pkt=json.loads(line)
			except ValueError:
				continue
			op, p=pkt.get('method'), pkt.get('params') or {}
			current=prompting and p.get('sessionId')==sid
			if op=='session/request_permission':
				if current:
					approval(pkt['id'],p)
				else:
					send(id=pkt['id'],result=dict(outcome=dict(outcome='cancelled')))
			elif op and 'id' in pkt:
				send(id=pkt['id'],error=dict(code=-32601,message='Unsupported request'))
			elif op=='session/update' and (current or replay and p.get('sessionId')==sid):
				update(p['update'])
			elif not op and pkt.get('id')==i:
				if 'error' in pkt:
					raise ValueError(str(pkt['error'].get('message') or method)[:360])
				return pkt.get('result') or {}
		raise ValueError('CLI 연결이 끊겼습니다. agy acp 지원 여부와 SSH 연결을 확인하세요.')

	if not replay:threading.Thread(target=listen,daemon=True).start()
	try:
		init=call(1,'initialize',protocolVersion=1,clientCapabilities={})
		ref=req.get('ref')
		params=dict(cwd=os.getcwd(),mcpServers=[])
		if ref:
			params['sessionId']=ref
		resume='resume' if 'resume' in init.get('agentCapabilities',{}).get('sessionCapabilities',{}) else 'load'
		if replay:
			call(2,'session/load',**params)
			if req['query']=='files':
				emit(files=[],edits=[(t['prompt'][:140], [a for a in t['activities'].values() if a.get('patch')]) for t in history])
			else:emit(transcript=history)
			return 0
		session=call(2,'session/'+(resume if ref else 'new'),**params)
		sid=session['sessionId']
		model, effort=req.get('model'), req.get('effort')
		models=[o['modelId'] for o in session.get('models',{}).get('availableModels',[])]
		if model and model not in models:
			base, _, level=model.rpartition('-')
			if base in models:
				model, effort=base, level
		for i,(key,value) in enumerate([('mode','accept-edits'),('model',model),('thought_level',effort)],3):
			if value:
				call(i,'session/set_config_option',sessionId=sid,configId=key,value=value)
		emit(data=dict(conversation_id=sid),nativeTitle=claude_title(session.get('title')) or None)
		prompting=True
		result=call(6,'session/prompt',sessionId=sid,prompt=req['blocks'])
		if answer:
			emit(message=''.join(answer))
		if result.get('stopReason')!='end_turn':
			raise ValueError('응답 중단 · '+str(result.get('stopReason')))
		return 0
	except (OSError, KeyError, TypeError, ValueError) as e:
		emit(data=dict(type='error',message='Antigravity · '+str(e)))
		return 1


class ClaudeInput:
	# Answer can_use_tool through the same stdio stream.
	def __init__(self,child):
		self.child=child
		self.lock=threading.Lock()
		self.pending={}

	def send(self,obj):
		with self.lock:
			self.child.stdin.write((json.dumps(obj)+'\n').encode())
			self.child.stdin.flush()

	def result(self,uid,data):
		self.send(dict(type='control_response',response=dict(subtype='success',request_id=uid,response=data)))

	def respond(self,cmd):
		if not isinstance(cmd,dict):return
		token=cmd.get('id')
		item=self.pending.get(token)
		if not item:return
		uid,tool,params,rows=item
		choice=cmd.get('decision')
		if tool=='AskUserQuestion':
			if not isinstance(choice,dict):return
			answers={}
			for row in rows:
				answer=choice.get(row['id'])
				if not isinstance(answer,str) or not answer.strip() or len(answer)>12000:return
				answers[row['question']]=answer.strip()
			result=dict(behavior='allow',updatedInput={**params,'answers':answers})
		elif choice=='accept':
			result=dict(behavior='allow',updatedInput=params)
		elif choice=='decline':
			result=dict(behavior='deny',message='The user declined the tool request.')
		else:return
		if self.pending.pop(token,None):
			self.result(uid,result)
			emit(clear=token)

	def handle(self,data):
		import uuid
		kind=data.get('type')
		if kind=='control_response':
			if (data.get('response') or {}).get('subtype')=='error':
				emit(warning='Claude Code가 대화형 입력 초기화를 거부했습니다.')
			return True
		uid=data.get('request_id')
		if kind=='control_cancel_request':
			for token,item in list(self.pending.items()):
				if item[0]==uid:
					self.pending.pop(token,None)
					emit(clear=token)
			return True
		if kind!='control_request':return False
		req=data.get('request') or {}
		tool=req.get('tool_name')
		params=req.get('input') or {}
		if req.get('subtype')!='can_use_tool' or not isinstance(params,dict) or not isinstance(tool,str):
			self.send(dict(type='control_response',response=dict(subtype='error',request_id=uid,error='Unsupported request')))
			return True
		token=uuid.uuid4().hex
		rows=[]
		if tool=='AskUserQuestion':
			questions=params.get('questions')
			if isinstance(questions,list) and 0<len(questions)<=12:
				for i,q in enumerate(questions):
					if not isinstance(q,dict) or not isinstance(q.get('question'),str) or not q['question'].strip():break
					if not isinstance(q.get('options') or [],list):break
					options=[o for o in (q.get('options') or []) if isinstance(o,dict) and isinstance(o.get('label'),str)]
					rows.append(dict(id=str(i),header=q.get('header'),question=q['question'],options=options,
									 multiSelect=q.get('multiSelect') is True,isOther=True))
			if not rows or len(rows)!=len(questions) or len({q['question'] for q in rows})!=len(rows):
				self.result(uid,dict(behavior='deny',message='Invalid or ambiguous questions.'))
				return True
			card=dict(id=token,method=tool,questions=rows)
		else:
			details=json.dumps(params,ensure_ascii=False,indent=2)
			if len(details)>20000:
				self.result(uid,dict(behavior='deny',message='Tool input too large to review.'))
				return True
			card=dict(id=token,method='can_use_tool',once=True,reason=tool,command=tool+'\n'+details,cwd=os.getcwd())
		self.pending[token]=(uid,tool,params,rows)
		emit(approval=card)
		return True


def main():
	request=json.loads(sys.stdin.buffer.readline())
	if request.get('interactiveLogin'):
		try:
			configure_profile(request)
			os.chdir(Path.home())
			sys.exit(interactive_login(request))
		except FileNotFoundError:
			emit(loginError='missingCli')
		except PermissionError:
			emit(loginError='profileAccess')
		except ValueError:
			emit(loginError='profileUnsupported')
		sys.exit(1)
	args=request.get('cmd',[])  # Claude history can be read without starting a CLI.
	if request.get('agent')=='claude' and '--model' in args:
		pos=args.index('--model')+1
		args[pos]=claude_model_arg(args[pos])
	if request.get('agent')=='agy' and request.get('ref') and request.get('query') in ('files','read'):
		if not re.fullmatch(r'[\w.:-]{1,128}',request['ref']) or request.get('isBot'):return
		request.update(acp=True,cmd=[args[0],'acp'],input='')
	elif (request.get('agent')=='agy' and not request.get('query') and '--mode' in args and
			args[args.index('--mode')+1]=='accept-edits'):
		for flag,key in [('--model','model'),('--effort','effort'),('--conversation','ref')]:
			if flag in args:
				request[key]=args[args.index(flag)+1]
		request.update(acp=True,cmd=[args[0],'acp'],input=json.loads(request['input'])['message']['content'])
	if request.get('rpc') and args[-1:]==['app-server']:
		if not request.get('query'):
			# Session-local only. No changes to ~/.codex/config.toml.
			args[-1:-1]=['-c','features.default_mode_request_user_input=true']
		args[-1:]=['-c','thread_unload_delay_secs=0','app-server']
	# The file worker writes under the host user's home. A secondary
	# Antigravity account changes HOME only for the CLI, not for uploads.
	upload_home=Path.home()
	configure_profile(request)
	os.chdir(request['root'])
	if request.get('query')=='title':
		uid=request.get('ref')
		if request.get('agent')=='agy' and request.get('titleRefs'):
			titles=agy_session_titles(request,set(request['titleRefs'])|{uid})
			emit(nativeTitle=titles.get(uid,''),nativeTitles=titles)
		else:
			emit(nativeTitle=first_session_title(request,uid))
		return
	if request.get('query')=='addons':
		import runpy
		module=globals().get('_addon_module') or runpy.run_path(str(Path(__file__).with_name('addons.py')))
		return emit(addons=module['addon_request'](request,request.get('agyPrefix',args[0])))
	if request.get('agent')=='claude' and request.get('query') in ('threads','read'):
		try:
			emit(**claude_history(request))
		except ValueError as error:
			emit(warning=str(error))
		return
	if request.get('query') == 'files' and not (request.get('acp') or request.get('rpc') and request.get('ref')):
		try:
			names=git('ls-files','-co','--exclude-standard','-z','--','.').decode(errors='replace').split('\0')
		except (OSError,subprocess.SubprocessError):
			names=sorted(workspace_index()[0],key=priority)
		emit(files=[n for n in names[:SCAN_CAP] if n and not n.startswith('.')])
		return
	if request.get('query') == 'catalog' and not request.get('rpc'):
		try:
			extras=installed(request['agent'],request.get('agyPrefix',request['cmd'][0]),request.get('profileHome'))
		except (TypeError,AttributeError,OSError):
			extras={}
		if request['agent']=='claude':
			try:
				proc=subprocess.run([request['cmd'][0],'auth','status','--json'],stdin=subprocess.DEVNULL,
									stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=7)
				status=json.loads(proc.stdout)
				if isinstance(status.get('loggedIn'),bool):
					extras['identity']=dict(signedIn=status['loggedIn'],label=status.get('email'),
											plan=status.get('subscriptionType'))
			except (OSError,ValueError,AttributeError,subprocess.SubprocessError):
				pass
		if request['agent']=='agy':
			from concurrent.futures import ThreadPoolExecutor
			exe=request.get('agyPrefix',request['cmd'][0])
			extras['agySnap']=bool(request.get('agyPrefix')) or agy_snap(exe)
			with ThreadPoolExecutor(max_workers=1) as pool:
				account=pool.submit(agy_account,exe)
				try:
					raw=subprocess.check_output(cli_args(exe,'models'),stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
				except (OSError,subprocess.SubprocessError): raw=b''
				extras.update(account.result())
			models=agy_models(raw)
			emit(catalog={'models':models,**extras})
		else:
			models=claude_models(args[0])
			emit(catalog={'models':models,'fallback':any(m.get('fallback') for m in models),**extras})
		return
	try:
		tracker=None if request.get('login') or request.get('query') else Changes(attributed_only=True)
	except Exception:
		tracker=None
		emit(warning='File comparison unavailable')
	size=0
	offsets={}
	native_id=native_title=None
	def finish_title():
		uid=native_id or request.get('ref')
		if not uid or native_title or request.get('query') or request.get('login'):return
		# Resumed Claude sessions may have acquired a new JSONL title.
		# Avoid a blocking Antigravity list command on every resumed turn.
		if request['agent']!='claude' and (request.get('ref') or '--resume' in args or '--conversation' in args):return
		name=first_session_title(request,uid)
		if name:emit(nativeTitle=name)
	last_thought=0
	def report_activity(activity=None, **event):
		nonlocal size,native_id,native_title,last_thought
		if event.get('phase')=='thinking':
			now=time.monotonic()
			if last_thought and now-last_thought<5:return
			last_thought=now
		elif activity or event.get('phase') or event.get('message') or event.get('delta'):
			last_thought=0
		if event.get('nativeTitle'):native_title=event['nativeTitle']
		if event.get('data',{}).get('conversation_id'):native_id=event['data']['conversation_id']
		if event.get('message'):
			size+=len(event['message'].encode('utf-16-le'))//2+(2 if size else 0)
		elif request.get('acp') and event.get('delta'):
			size+=len(event['delta'].encode('utf-16-le'))//2
		if activity is not None:
			if request.get('rpc') or request.get('acp'):
				activity['textOffset']=offsets.setdefault(activity['id'],size)
			if tracker: tracker.note_activity(activity)
			event['activity']=activity
		emit(**event)
	try:
		prepare_attachments(request,upload_home)
	except (OSError,ValueError):
		emit(data=dict(type='error',message='이미지 첨부 파일이 없거나 만료되었습니다. 이미지를 다시 첨부해 주세요.'))
		sys.exit(1)
	interactive_claude=(request.get('agent')=='claude' and not request.get('query') and not request.get('login')
						and '-p' in request['cmd'] and '--output-format' in request['cmd'] and 'stream-json' in request['cmd'])
	if interactive_claude:
		if '--input-format' not in request['cmd']:
			request['cmd']+=['--input-format','stream-json']
			request['input']=json.dumps(dict(type='user',message=dict(role='user',content=request['input'])))+'\n'
		request['cmd']+=['--permission-prompt-tool','stdio']
	if (sys.platform=='linux' and request.get('agent')=='agy' and not request.get('query')
			and not request.get('login') and not request.get('acp') and '--input-format' in request['cmd']
			and 'stream-json' in request['cmd']):
		child,cancel=agy_stream(request)
	else:child,cancel=start_cli(request,subprocess.PIPE)
	control=os.dup(0)
	claude_input=ClaudeInput(child) if interactive_claude else None
	def listen():
		with os.fdopen(control,'rb') as pipe:
			for line in pipe:
				if line.strip()==b'stop':break
				if claude_input:
					try:claude_input.respond(json.loads(line))
					except (ValueError,KeyError,TypeError,OSError):continue
		cancel()
	if not request.get('rpc') and not request.get('acp'):
		threading.Thread(target=listen, daemon=True).start()
	def errors():
		for line in child.stderr:
			emit(diagnostic=line.decode(errors='replace')[:2500])
	err=threading.Thread(target=errors, daemon=True)
	err.start()
	done=threading.Event()
	def track():
		while not done.wait(1.5):
			try:
				tracker.refresh(background=True)
			except Exception:
				break
	if tracker:
		watcher=threading.Thread(target=track, daemon=True)
		watcher.start()
	if request.get('rpc') or request.get('acp'):
		if request.get('acp'):
			adapter=agy_acp
		elif 'rpc' not in globals():
			import runpy
			adapter=runpy.run_path(str(Path(__file__).with_name('rpc.py')))['rpc']
		else:
			adapter=globals()['rpc']
		try:
			code=adapter(child,request,report_activity,cancel)
		finally:
			done.set()
			try: child.stdin.close()
			except OSError: pass
			threading.Thread(target=child.stdout.read,daemon=True).start()
			try: child.wait(2)
			except subprocess.TimeoutExpired:
				cancel()
				try: child.wait(1)
				except subprocess.TimeoutExpired:
					child.kill()
					child.wait()
			if tracker:
				watcher.join()
				tracker.refresh()
				if tracker.limit:
					emit(warning='Partial comparison · workspace limit')
		if not code:finish_title()
		sys.exit(code)
	try:
		if claude_input:
			claude_input.send(dict(type='control_request',request_id='init',request=dict(subtype='initialize')))
			claude_input.send(json.loads(request['input']))
		else:
			child.stdin.write(request['input'].encode('utf8'))
			child.stdin.close()
	except BrokenPipeError:
		pass
	last_usage={}
	last_model=None
	actions={}
	task_ids={}
	for line in child.stdout:
		try:
			data=json.loads(line)
			if isinstance(data, dict):
				if request.get('agent')=='agy':
					step=data.get('step_update')
					if isinstance(step,dict) and step.get('step_type') in ('thought','thinking','agent_thought'):
						report_activity(phase='thinking')
						continue
					event=agy_action(step,actions)
					if event:
						report_activity(activity=event)
						continue
				if claude_input:
					if claude_input.handle(data):continue
					if data.get('type')=='result' and not child.stdin.closed:
						child.stdin.close()
				if request.get('agent')=='claude':
					parent=data.get('parent_tool_use_id')
					if parent:
						# Nested tool calls are part of this turn, even when their
						# presentation is folded into the subagent card.
						if tracker and data.get('type')=='assistant':
							for block in (data.get('message') or {}).get('content',[]):
								if isinstance(block,dict) and block.get('type')=='tool_use' and isinstance(block.get('input'),dict):
									tracker.note_activity({**block['input'],'type':block.get('name'),'status':'started'})
						event=actions.get(parent)
						if event and event['type']=='subagent' and data.get('type')=='assistant':
							text='\n'.join(str(b.get('text','')) for b in (data.get('message') or {}).get('content',[])
										   if isinstance(b,dict) and b.get('type')=='text')
							if text:
								emit(activity=claude_agent_update(event,None,text))
						continue
					if data.get('type')=='assistant':
						message=data.get('message') or {}
						blocks=message.get('content')
						if isinstance(blocks,list):
							message['content']=[b for b in blocks if not isinstance(b,dict) or b.get('type') not in ('thinking','redacted_thinking')]
					if data.get('type')=='stream_event':
						stream=data.get('event') or {}
						block=stream.get('content_block') or stream.get('delta') or {}
						if block.get('type') in ('thinking','thinking_delta','redacted_thinking','signature_delta'):
							report_activity(phase='thinking')
							continue
					subtype=data.get('subtype')
					if data.get('type')=='system' and subtype in ('task_started','task_updated','task_notification'):
						tid=data.get('task_id')
						uid=data.get('tool_use_id') or task_ids.get(tid)
						event=actions.get(uid)
						if event and event['type']=='subagent':
							if tid:
								task_ids[tid]=uid
								if len(task_ids)>60: del task_ids[next(iter(task_ids))]
							patch=data.get('patch') or {}
							emit(activity=claude_agent_update(event,data.get('status') or patch.get('status'),data.get('summary')))
							continue
				if data.get('type') in ('assistant','user'):
					content=(data.get('message') or {}).get('content')
					if isinstance(content,list):
						for block in content:
							if isinstance(block,dict):
								event=claude_action(block,actions,data.get('tool_use_result') or data.get('toolUseResult'))
								if event:
									report_activity(activity=event)
				if data.get('type') == 'assistant':
					for block in (data.get('message') or {}).get('content',[]):
						if not isinstance(block,dict) or block.get('type')!='image': continue
						source=block.get('source') or {}
						if source.get('type')=='base64':
							if 'generated_image' in globals():
								convert=globals()['generated_image']
							else:
								import runpy
								convert=runpy.run_path(str(Path(__file__).with_name('rpc.py')))['generated_image']
							markdown=convert({'result':source.get('data')})
							block.clear()
							block.update(type='text',text=markdown)
				native_id=native_id or data.get('session_id') or data.get('conversation_id') or (data['result'].get('conversation_id') if isinstance(data.get('result'),dict) else None)
				if data.get('type') in ('system','result','ai-title','custom-title','session_title','conversation_title','session_info_update'):
					name=claude_title(data.get('customTitle') or data.get('aiTitle') or data.get('session_title')
						or data.get('conversation_title') or (data.get('title') if data.get('subtype') in ('title','session_title','conversation_title')
						or data.get('type') in ('session_title','conversation_title','session_info_update') else None))
					if name and name!=native_title:
						native_title=name
						emit(nativeTitle=name)
				emit(data=data)
				if data.get('type') == 'assistant':
					message=data.get('message') or {}
					last_usage=message.get('usage') or {}
					last_model=message.get('model')
				if data.get('type') == 'result' and last_usage:
					models=data.get('modelUsage') or {}
					meta=models.get(last_model) or (next(iter(models.values())) if len(models)==1 else {})
					window=meta.get('contextWindow')
					total=sum(v for key in ('input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens')
								if isinstance((v := last_usage.get(key)),int) and v>0)
					if window and total:
						emit(usage=dict(last=dict(totalTokens=total),modelContextWindow=window))
		except ValueError:
			emit(diagnostic=line.decode(errors='replace')[:2500])
	code=child.wait()
	if not code:finish_title()
	for event in actions.values():
		if request.get('agent')=='agy' and event['status']=='inProgress':
			emit(activity={**event,'status':'interrupted' if code else 'unknown'})
		elif event['type']=='subagent' and event['status']=='inProgress':
			emit(activity=claude_agent_update(event,'interrupted'))
	err.join(timeout=1)
	done.set()
	if tracker:
		watcher.join()
		try:
			tracker.refresh()
			if tracker.limit:
				emit(warning='Partial comparison · workspace limit')
		except Exception:
			emit(warning='File comparison unavailable')
	sys.exit(code)


if __name__ == '__main__':
	main()

