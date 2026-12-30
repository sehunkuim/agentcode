"""A workspace process shared by the local and SSH transports (one JSON line per request)."""
import base64, json, os, sys, subprocess, tempfile, stat, re, time
from pathlib import Path

def bot_base(remote):
    home = Path.home().resolve()/'agcode'
    choices = [Path('/agcode'), home] if remote and os.name == 'posix' else [home]
    for folder in choices:
        try:
            folder.mkdir(mode=0o700, exist_ok=True)
            if folder.resolve(strict=True)!=folder or not folder.is_dir():
                raise PermissionError('Unsafe bot workspace')
            if hasattr(os, 'getuid') and (folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o022):
                raise PermissionError('Bot workspace must be private')
            if not os.access(folder, os.W_OK | os.X_OK):
                raise PermissionError('Bot workspace is not writable')
            return dict(root=str(folder),fallback=folder!=choices[0])
        except OSError:
            if folder==home: raise


def bot_home(root, r):
    op = r['op']
    bot = r.get('bot', '')
    if not re.fullmatch(r'[a-f0-9-]{36}', bot): raise ValueError('Invalid bot ID')
    def soul(row):
        return '# '+row['name']+'\n\n'+row.get('role','')+'\n\n'+row.get('instructions','')+'\n'
    def memory(row):
        return '# Memory\n\n'+row.get('memory','')
    if op=='botCreate':
        if root.name!='agcode' or root not in (Path('/agcode'),Path.home().resolve()/'agcode'):
            raise ValueError('Invalid home')
        slug = re.sub(r'[^\w.-]+','-',r['name']).strip('-.')[:40] or 'bot'
        home = root/(slug+'-'+bot[:8])
        home.mkdir(mode=0o700)
        (home/'memory').mkdir(mode=0o700)
        seed={'bot.json':json.dumps(dict(id=bot,agent=r['agent']),ensure_ascii=False),
              'SOUL.md':soul(r),'memory.md':memory(r),
              'AGENTS.md':'Read SOUL.md for your role and memory.md for persistent notes. Store detailed notes in memory/. Change your role only when requested.\n',
              'CLAUDE.md':'@AGENTS.md\n'}
        for name, text in seed.items():
            with (home/name).open('x',encoding='utf8',newline='') as out:
                out.write(text)
        return dict(root=str(home))
    def read(name):
        path = root/name
        if path.resolve(strict=True)!=path or not path.is_file() or path.stat().st_nlink!=1:
            raise ValueError('Invalid bot file')
        with path.open(encoding='utf8') as file:
            text = file.read(65537)
        if len(text)>65536: raise ValueError(name+' is too large')
        return text
    if json.loads(read('bot.json')).get('id')!=bot: raise ValueError('Bot workspace does not match')
    if op=='botContext':
        return dict(soul=read('SOUL.md'),memory=read('memory.md'))
    updates={}
    for name, render in [('SOUL.md',soul),('memory.md',memory)]:
        old,new=render(r['before']),render(r['after'])
        if old==new: continue
        if read(name)!=old:
            raise ValueError(name+' was edited externally. Your file was left unchanged.')
        updates[name]=new
    for name,text in updates.items():
        with tempfile.NamedTemporaryFile(dir=root,mode='w',encoding='utf8',newline='',delete=False) as tmp:
            tmp.write(text)
        try:
            os.replace(tmp.name, root/name)
        finally:
            if os.path.exists(tmp.name): os.unlink(tmp.name)
    return True


def explorer_target(root, name):
    # A symlink must never make a rename or trash operation act on its referent.
    if not isinstance(name,str) or name.startswith('//') or '\\' in name:
        raise PermissionError('Invalid Explorer path')
    parts=name.lstrip('/').split('/')
    if any(k in ('','.','..') or (os.name=='nt' and (':' in k or k.endswith((' ','.')))) for k in parts):
        raise PermissionError('Invalid Explorer path')
    path=root.joinpath(*parts)
    path.relative_to(root)
    if path.resolve()!=path or path.is_symlink():
        raise PermissionError('Cannot modify links through Explorer')
    for base in (root, Path.home().resolve()):
        trash=base/'.agentcode'/'trash'
        if path==trash or path in trash.parents or trash in path.parents:
            raise PermissionError('Cannot modify the trash directory')
    return path


def move_new(source, target):
    # Never overwrite an item created between the Explorer check and the move.
    if sys.platform.startswith('linux'):
        import ctypes
        rename=ctypes.CDLL(None,use_errno=True).renameat2
        if rename(-100,os.fsencode(source),-100,os.fsencode(target),1):  # AT_FDCWD, RENAME_NOREPLACE
            code=ctypes.get_errno()
            raise OSError(code,os.strerror(code),str(target))
    else:
        if os.name!='nt' and os.path.lexists(target):
            raise FileExistsError(str(target))
        source.rename(target)


def explorer_trash(root, path, request):
    # One private receipt directory per move. Restore only to the original
    # workspace path. Never fall back to recursive removal on a failed move.
    home=Path.home().resolve()
    stores={'home':home, 'workspace':root}
    receipt=request.get('receipt')
    restoring=request['op']=='restore'
    if restoring:
        m=re.fullmatch(r'(home|workspace)-[0-9a-f]{32}',receipt or '')
        if not m: raise PermissionError('Invalid trash receipt')
        location=m[1]
    else:
        import uuid
        st=path.lstat()
        if not stat.S_ISDIR(st.st_mode) and not stat.S_ISREG(st.st_mode):
            raise PermissionError('Not a regular file or folder')
        if stat.S_ISDIR(st.st_mode) and not request.get('recursive') and any(path.iterdir()):
            raise OSError('Folder is not empty')
        location='home' if st.st_dev==home.stat().st_dev else 'workspace'
        receipt=location+'-'+uuid.uuid4().hex
    store=stores[location]
    for part in ('.agentcode','trash',receipt):
        store/=part
        if store.resolve()!=store or store.is_symlink():
            raise PermissionError('Invalid trash path')
        if not restoring:
            store.mkdir(mode=0o700,exist_ok=part!=receipt)
        st=store.lstat()
        if not stat.S_ISDIR(st.st_mode) or (os.name=='posix' and
                (st.st_uid!=os.getuid() or st.st_mode & (0o022 if part=='.agentcode' else 0o077))):
            raise PermissionError('Private trash folder required')
    record=store/'original.json'
    item=store/'item'
    origin=dict(root=str(root),path=path.relative_to(root).as_posix())
    if restoring:
        if record.is_symlink() or item.is_symlink() or item.resolve()!=item or not record.is_file():
            raise PermissionError('Invalid trash entry')
        if record.stat().st_size>65536 or json.loads(record.read_text(encoding='utf8'))!=origin:
            raise PermissionError('Trash entry belongs to another location')
        move_new(item,path)
        try:
            record.unlink()
            store.rmdir()
        except OSError: pass
        return True
    try:
        with record.open('x',encoding='utf8') as out: json.dump(origin,out)
        move_new(path,item)
    except Exception:
        try:
            record.unlink()
            store.rmdir()
        except OSError: pass
        raise
    return dict(receipt=receipt,location=str(store))


# Only inspect the requested session's own CLI child. Cache its identity so
# unchanged transcripts cost a pair of small stat reads, not a process scan.
_agy_jobs={}


def agy_identity(pid):
    proc=Path('/proc',str(pid))
    if proc.stat().st_uid!=os.getuid():return
    fields=(proc/'stat').read_bytes().rsplit(b') ',1)[1].split()
    if fields[0] not in (b'Z',b'X',b'T',b't'):
        return int(fields[1]),fields[19]


def agy_find_job(ref,command):
    import shlex
    try:args=shlex.split(command)
    except ValueError:return
    while args and re.match(r'^[a-zA-Z_]\w*=',args[0]):args.pop(0)
    if not args:return
    def argv(proc):
        with (proc/'cmdline').open('rb') as f:
            return f.read(32768).decode(errors='replace').rstrip('\0').split('\0')
    if not Path('/proc').is_dir():return
    for proc in Path('/proc').iterdir():
        if not proc.name.isdigit():continue
        try:
            if proc.stat().st_uid!=os.getuid() or (proc/'comm').read_text().strip() not in ('agy','antigravity-cli'):continue
            cli=argv(proc)
            if '--conversation' not in cli or cli[cli.index('--conversation')+1]!=ref:continue
        except (OSError,IndexError,ValueError):continue
        for listing in (proc/'task').glob('*/children'):
            try:children=listing.read_text().split()
            except OSError:continue
            for pid in children:
                try:
                    identity=agy_identity(pid)
                    if not identity or identity[0]!=int(proc.name):continue
                    actual=argv(Path('/proc',pid))
                    # A shebang prepends its interpreter (e.g. Python + torchrun).
                    if actual==args or (os.path.isabs(args[0]) and actual[1:]==args):
                        return int(pid),identity
                except (OSError,IndexError,ValueError):continue


def agy_probe(path,step,job):
    info=dict(step=step)
    try:
        if job and agy_identity(job[0])==job[1]:info['pid']=job[0]
        tasks=path.parent.parent/'tasks'
        log=tasks/('task-%d.log'%step)
        if not tasks.is_symlink() and not log.is_symlink() and log.is_file():
            info['logAge']=max(0,int(time.time()-log.stat().st_mtime))
    except (OSError,IndexError,ValueError):pass
    return info


def agy_replies(r):
    """Recover public replies only. Never send native logs or tool payloads to the renderer."""
    from datetime import datetime
    import hashlib
    ref,account=r.get('ref'),r.get('account')
    uuid=r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
    if not isinstance(ref,str) or not re.fullmatch(uuid,ref) or r.get('bot'):return {}
    parts=[]
    if account:
        if not isinstance(account,str) or not re.fullmatch(uuid,account):return {}
        host=base64.urlsafe_b64encode(r['host'].encode()).decode().rstrip('=')
        parts=['.agentcode','accounts','host-'+host,'agy',account]
    requests=r.get('turns') or []
    if not isinstance(requests,list) or not 1<=len(requests)<=24:return {}
    path=Path.home()
    for part in (*parts,'.gemini','antigravity-cli','brain',ref,'.system_generated','logs','transcript.jsonl'):
        path=path/part
        if path.is_symlink():return {}
    if not path.is_file():return {}
    rows={}
    with path.open('rb') as f:
        stat=os.fstat(f.fileno())
        stamp=str(stat.st_mtime_ns)+'-'+str(stat.st_size)
        step=r.get('liveStep')
        active=sys.platform.startswith('linux') and type(step) is int and 0<=step<10**9
        latest=requests[-1] if isinstance(requests[-1],dict) else {}
        key=(path,stamp,step,str(latest.get('hash'))[:64],str(latest.get('time'))[:20]) if active else None
        same=r.get('stamp')==stamp
        if same and not active:return dict(stamp=stamp)
        if same and key in _agy_jobs:
            job,at=_agy_jobs[key]
            live=agy_probe(path,step,job)
            if live.get('pid') or time.monotonic()-at<60:return dict(stamp=stamp,live=live)
        command=None
        f.seek(max(0,stat.st_size-2097152))
        if f.tell():f.readline()
        target=target_index=None
        for line in f:
            try:row=json.loads(line)
            except ValueError:
                target=None
                continue
            if not isinstance(row,dict):continue
            if row.get('source')=='USER_EXPLICIT':
                target=None
                if row.get('type')!='USER_INPUT':continue
                text=str(row.get('content',''))
                match=re.search(r'<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>',text,re.S)
                prompt=(match[1] if match else text).strip().replace('\r\n','\n')
                fingerprint=hashlib.sha256(prompt.encode()).hexdigest()
                try:at=int(datetime.fromisoformat(row['created_at'].replace('Z','+00:00')).timestamp()*1000)
                except (ValueError,AttributeError,KeyError,OverflowError):continue
                candidates=[(abs(at-t['time']),i) for i,t in enumerate(requests) if isinstance(t,dict)
                    and t.get('hash')==fingerprint and type(t.get('time')) is int and -30000<=at-t['time']<=90000]
                if candidates:
                    distance,i=min(candidates)
                    if i not in rows or distance<rows[i][0]:
                        rows[i]=(distance,[])
                        target=rows[i][1]
                        target_index=i
                continue
            if (active and target is not None and target_index==len(requests)-1
                    and row.get('step_index')==step and row.get('status')=='RUNNING' and row.get('type')=='GENERIC'):
                content=str(row.get('content',''))[:16384]
                if ref+'/task-'+str(step)+'\n' in content:
                    prefix='Task Description: '
                    command=next((line[len(prefix):] for line in content.splitlines() if line.startswith(prefix)),None)
            if (target is not None and row.get('source')=='MODEL' and row.get('type')=='PLANNER_RESPONSE'
                and row.get('status')=='DONE' and not row.get('tool_calls') and isinstance(row.get('content'),str)):
                text=row['content'].strip()
                if text and (not target or text!=target[-1][1]):target.append((row.get('step_index'),text))
    result=dict(stamp=stamp)
    if active:
        job=agy_find_job(ref,command) if command else None
        if len(_agy_jobs)>=32:_agy_jobs.pop(next(iter(_agy_jobs)))
        _agy_jobs[key]=(job,time.monotonic())
        result['live']=agy_probe(path,step,job)
    if same:return result
    replies,positions={},{}
    for i,(_,lines) in rows.items():
        if not lines:continue
        replies[str(i)]='\n\n'.join(text for _,text in lines)[:120000]
        # The renderer indexes strings in UTF-16 code units.
        end=0
        for index,text in lines:
            end+=len(text.encode('utf-16-le',errors='surrogatepass'))//2
            if type(index) is int:positions.setdefault(str(i),[]).append([index,end])
            end+=2
    return dict(result,replies=replies,positions=positions)


def codex_replay(r):
    """Read public completed items from one native rollout. Never resume a CLI."""
    import datetime, shlex
    def valid(value):
        return isinstance(value,str) and re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}',value)
    ref,account,turns=r.get('ref'),r.get('account'),r.get('turns')
    if r.get('bot') or not valid(ref) or not isinstance(turns,list) or not 1<=len(turns)<=24 or not all(map(valid,turns)):return {}
    if not isinstance(r.get('root'),str) or not r['root']:return {}
    profile=['.codex']
    if account is not None:
        if not valid(account) or not isinstance(r.get('host'),str):return {}
        host=base64.urlsafe_b64encode(r['host'].encode()).decode().rstrip('=')
        profile=['.agentcode','accounts','host-'+host,'codex',account]
    # UUIDv7 names encode creation time. Check adjacent dates for timezone
    # differences, avoiding an unbounded walk of the user's session library.
    if ref[14]!='7':return {}
    try:
        date=datetime.datetime.fromtimestamp(int(ref[:13].replace('-',''),16)/1000,datetime.timezone.utc).date()
        root=Path(r['root']).expanduser().resolve(strict=True)
        for offset in (0,-1,1):
            day=date+datetime.timedelta(days=offset)
            folder=Path.home()
            for name in (*profile,'sessions',*day.strftime('%Y/%m/%d').split('/')):
                folder=folder/name
                if folder.is_symlink() or not folder.is_dir():break
            else:
                path=next(folder.glob('rollout-*-'+ref+'.jsonl'),None)
                if path and not path.is_symlink() and path.is_file() and path.stat().st_nlink==1:
                    with path.open('rb') as stream:
                        return codex_completed(stream,root,ref,set(turns),shlex.join)
    except (OSError,OverflowError,ValueError,RuntimeError):pass
    return {}


def codex_completed(stream,root,ref,requested,join):
    first=json.loads(stream.readline(1024*1024))
    if not isinstance(first,dict) or first.get('type')!='session_meta':return {}
    meta=first.get('payload')
    if not isinstance(meta,dict) or meta.get('id')!=ref or not isinstance(meta.get('cwd'),str):return {}
    if not meta['cwd'] or not Path(meta['cwd']).is_absolute() or Path(meta['cwd']).resolve(strict=True)!=root:return {}
    # Ignore a partial first turn if only the tail fits. Per-item bounds also
    # prevent large tool transcripts or inline attachments from flooding the UI.
    size=os.fstat(stream.fileno()).st_size
    start=max(stream.tell(),size-16*1024*1024)
    if start>stream.tell():
        stream.seek(start-1)
        while stream.tell()<size and not stream.readline(min(size-stream.tell(),1024*1024)).endswith(b'\n'):
            pass
    rows={}
    budget=2*1024*1024
    while stream.tell()<size:
        raw=stream.readline(min(size-stream.tell(),1024*1024))
        if not raw.endswith(b'\n'):
            while raw and not raw.endswith(b'\n') and stream.tell()<size:
                raw=stream.readline(min(size-stream.tell(),1024*1024))
            continue
        if b'event_msg' not in raw:continue
        try:record=json.loads(raw)
        except ValueError:continue
        if not isinstance(record,dict) or record.get('type')!='event_msg':continue
        event=record.get('payload')
        if not isinstance(event,dict) or event.get('type')!='item_completed' or event.get('thread_id')!=ref:continue
        tid,item=event.get('turn_id'),event.get('item')
        if not isinstance(tid,str) or tid not in requested or not isinstance(item,dict):continue
        kind,uid=item.get('type'),item.get('id')
        if kind=='UserMessage':rows.setdefault(tid,dict(text=[],offset=0,edits={},seen=set()))
        row=rows.get(tid)
        if not row or not isinstance(uid,str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,180}',uid) or uid in row['seen']:continue
        if kind=='AgentMessage' and isinstance(item.get('content'),list):
            text=''.join(c['text'] for c in item['content'] if isinstance(c,dict) and c.get('type')=='Text' and isinstance(c.get('text'),str))
            if not text:continue
            row['offset']+=len(text.encode('utf-16-le',errors='surrogatepass'))//2+(2 if row['text'] else 0)
            if row['offset']>256000:rows.pop(tid);requested.discard(tid);continue
            row['text'].append(text)
        elif kind=='CommandExecution' and len(row['edits'])<300 and budget>0:
            args=item.get('command')
            if not isinstance(args,list) or not args or not all(isinstance(v,str) for v in args):continue
            status=item.get('status')
            if status not in ('completed','failed','declined','interrupted'):continue
            command=join(args)[:24000]
            output=item.get('aggregated_output')
            if not isinstance(output,str):output=''
            parsed=item.get('parsed_cmd')
            actions=[{k:a[k][:1024] for k in ('type','path','name','query') if isinstance(a.get(k),str)}
                     for a in parsed[:12] if isinstance(a,dict)] if isinstance(parsed,list) else []
            for action in actions:
                if action.get('type')=='list_files':action['type']='listFiles'
            entry=dict(id=uid,type='commandExecution',command=command,label=command[:1800],status=status,
                       cwd=item['cwd'][:1024] if isinstance(item.get('cwd'),str) else '',
                       actions=actions,textOffset=row['offset'],order=len(row['seen']),
                       output=output if len(output)<=3200 else output[:1600]+'\n…\n'+output[-1600:])
            if type(item.get('exit_code')) is int:entry['exit']=item['exit_code']
            if output and status=='completed' and 'tokens truncated' not in output:
                entry['outputLines']=output.count('\n')+int(not output.endswith('\n'))
            budget-=len(json.dumps(entry))
            row['edits'][uid]=entry
        else:continue
        row['seen'].add(uid)
    return dict(edits={k:r['edits'] for k,r in rows.items() if r['edits']},
                replies={k:'\n\n'.join(r['text']) for k,r in rows.items() if r['text']})


def dispatch(r):
    if r['op']=='codexReplay':return codex_replay(r)
    if r['op']=='agyReplies':return agy_replies(r)
    if r['op']=='botBase': return bot_base(r['host']!='Local')
    root = Path(r['root']).expanduser().resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(str(root))
    def target(name):
        p = (root / name.lstrip('/')).resolve()
        # Reject paths that escape the workspace through '..' or symlinks.
        p.relative_to(root)
        return p
    def git(*args):
        proc = subprocess.run(['git', '--no-pager', *args], cwd=root, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=50)
        if proc.returncode:
            raise ValueError(proc.stderr.decode(errors='replace')[:1000])
        return proc.stdout
    op = r['op']
    media = Path.home() / '.cache' / 'vscode-custom-ide' / 'attachments'
    p = (explorer_target(root,r.get('path','')) if op in ('mkdir','rename','trash','restore')
         else target(r.get('path','')))
    def encode(b):
        if len(b)>16*1024*1024:
            raise ValueError('16 MiB preview limit')
        return base64.b64encode(b).decode()
    if op in ('botCreate','botContext','botUpdate'): return bot_home(root,r)
    if op == 'info':
        if r.get('capabilities'):
            return dict(root=str(root), reviewWrite=True)
        return str(root)
    if op == 'cliStatus':
        # The same login-shell PATH as turn.py. Never start a CLI or read its account.
        probe = ('export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"; '
                 'for tool in codex claude agy; do '
                 'if path=$(type -P "$tool"); then echo "found:$tool"; '
                 'if [ "$tool" = agy ]; then printf "agy-path:%s\\n" "$path"; fi; '
                 'else echo "missing:$tool"; fi; done')
        result = subprocess.run(['bash', '-lc', probe], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8, check=True)
        lines = result.stdout.splitlines()
        status = {tool: ('found:' + tool).encode() in lines for tool in ('codex','claude','agy')
                  if any((prefix + tool).encode() in lines for prefix in ('found:', 'missing:'))}
        path = next((line[9:] for line in reversed(lines) if line.startswith(b'agy-path:/')), None)
        if status.get('agy') and path:
            binary = Path(os.fsdecode(path))
            status['agySnap'] = binary.resolve().name == 'snap' or str(binary).startswith('/snap/')
            status['agyPath'] = str(binary)
        return status
    if op == 'syntax':
        import ast
        text=r['text']
        if not isinstance(text,str) or len(text)>500000:
            raise ValueError('Invalid source size')
        try:
            ast.parse(text)
        except SyntaxError as e:
            return dict(line=max(0,(e.lineno or 1)-1),column=max(0,(e.offset or 1)-1),message=e.msg[:300])
        return None
    if op == 'findSource':
        name=r.get('name','')
        if not name or name.startswith('/') or '..' in name.split('/') or '\\' in name:
            raise ValueError('Invalid filename')
        # Fallback for untracked and ignored files. Never follow directory links.
        found=[]
        until=time.monotonic()+2.5
        leaf=name.rsplit('/',1)[-1]
        # Only an explicit click on a shell path should include ignored venvs.
        ignored={'.git','.hg','.svn','node_modules','__pycache__'}
        environment=r.get('environment') is True and leaf.endswith(('.py','.pyi'))
        if not environment: ignored.add('.venv')
        for base,dirs,names in os.walk(root,followlinks=False):
            dirs[:]=[d for d in dirs if d not in ignored]
            if environment:
                dirs.sort(key=lambda d: d not in {'.venv','venv','rt','lib','site-packages'})
            if leaf in names:
                f=Path(base)/leaf
                path=f.relative_to(root).as_posix()
                if (path==name or path.endswith('/'+name)) and not f.is_symlink():
                    found.append(path)
            if len(found)>=100 or time.monotonic()>until: break
        return found
    if op == 'stat':
        s=p.stat()
        return dict(type=2 if stat.S_ISDIR(s.st_mode) else 1, size=s.st_size, mtime=int(s.st_mtime*1000), ctime=int(s.st_ctime*1000))
    if op == 'list':
        with os.scandir(p) as items:
            entries = [[i.name,2 if i.is_dir() else 1] for i in items if not i.is_symlink()]
        return dict(root=str(p),entries=entries) if r.get('preview') else entries
    if op == 'read':
        if not p.is_file() or p.stat().st_size>16*1024*1024: raise ValueError('Not a regular file or over 16 MiB')
        return encode(p.read_bytes())
    if op == 'write':
        if not r['create'] and not p.exists(): raise FileNotFoundError(str(p))
        data=base64.b64decode(r['data'],validate=True)
        if p.exists() and not p.is_file(): raise ValueError('Not a regular file')
        previous = None
        if r.get('review') and len(data) <= 120000 and b'\0' not in data:
            try:
                if not p.exists():
                    previous = ''
                elif p.stat().st_size + len(data) <= 240000:
                    with p.open('rb') as old:
                        raw = old.read(240001 - len(data))
                    if len(raw) + len(data) <= 240000 and b'\0' not in raw:
                        previous = raw.decode('utf-8')
            except (OSError, UnicodeError):
                pass
        def opener(name, flags):
            return os.open(name, flags, 0o600 if r.get('sshConfig') else 0o666)
        with open(p, 'wb' if r['overwrite'] else 'xb', opener=opener) as f:
            f.write(data)
        return dict(previous=previous) if r.get('review') else True
    if op == 'mkdir':
        p.mkdir(mode=0o700 if r.get('sshConfig') else 0o777)
        return True
    if op == 'rename':
        move_new(p,explorer_target(root,r['to']))
        return True
    if op in ('trash','restore'):
        return explorer_trash(root,p,r)
    if op == 'previewImage':
        # Only managed, raster image files may be previewed outside the selected folder.
        name = r['image']
        if re.fullmatch(r'studio-[\w-]+\.(?:png|jpg|gif|webp)', name):
            image = media / name
            if not image.exists(): image = Path(tempfile.gettempdir()) / name
            if image.is_symlink(): raise ValueError('Invalid image')
        else:
            image = Path(name).expanduser()
            if not image.is_absolute(): image = root / image
            image = image.resolve(strict=True)
            dirs = [root, Path(os.environ.get('CODEX_HOME') or Path.home()/'.codex')/'generated_images',
                    Path.home()/'.gemini'/'antigravity'/'brain',
                    Path.home()/'.gemini'/'antigravity-cli'/'brain']
            if not any(d.resolve() in image.parents for d in dirs): raise ValueError('Outside image directories')
        if not image.is_file() or image.stat().st_size > 16*1024*1024: raise ValueError('Image unavailable')
        data = image.read_bytes()
        if not data.startswith((b'\x89PNG', b'\xff\xd8\xff', b'GIF8')) and data[8:12]!=b'WEBP':
            raise ValueError('Unsupported image')
        return encode(data)
    if op == 'image':
        data=base64.b64decode(r['data'],validate=True)
        if len(data)>16*1024*1024: raise ValueError('Image exceeds 16 MiB')
        suffix=next((ext for sig,ext in [(b'\x89PNG','png'),(b'\xff\xd8\xff','jpg'),(b'GIF8','gif'),(b'RIFF','webp')] if data.startswith(sig)),None)
        if not suffix or suffix=='webp' and data[8:12]!=b'WEBP': raise ValueError('PNG, JPEG, GIF or WebP only')
        media.mkdir(mode=0o700, parents=True, exist_ok=True)
        for old in media.glob('studio-*.*'):
            try:
                if (re.fullmatch(r'studio-[a-z0-9_]{8}\.(?:png|jpg|gif|webp)', old.name)
                        and not old.is_symlink() and old.stat().st_mtime < time.time()-86400):
                    old.unlink()
            except OSError:
                pass
        with tempfile.NamedTemporaryFile(dir=media,delete=False,suffix='.'+suffix,prefix='studio-') as f:
            f.write(data)
            return f.name
    if op == 'trees':
        return [t[9:] for t in git('worktree','list','--porcelain','-z').decode().split('\0') if t.startswith('worktree ')]
    if op in ('addTree','switch'):
        branch=r['branch']
        git('check-ref-format','--branch',branch)
        setting=subprocess.run(['git','config','--get','checkout.workers'],cwd=root,stdout=subprocess.DEVNULL)
        workers=['-c','checkout.workers='+str(min(4,os.cpu_count() or 1))] if setting.returncode==1 else []
        if op=='addTree':
            repo=Path(git('rev-parse','--show-toplevel').decode().strip())
            dest=repo.with_name(repo.name+'-'+branch.replace('/','-'))
            if dest.exists(): raise FileExistsError(str(dest))
            git(*workers,'worktree','add','--no-track','-b',branch,str(dest),'HEAD')
            return str(dest)
        if git('status','--porcelain'): raise ValueError('Commit or stash changes before switching branches.')
        return git(*workers,'switch','--no-guess','--',branch).decode()
    if op == 'git':
        if not any((parent/'.git').exists() for parent in (root,*root.parents)):
            return dict(repository=False,branch='',branches=[],files=[])
        branches=git('for-each-ref','--format=%(refname:short)','refs/heads/').decode().splitlines()
        status=git('--no-optional-locks','status','--porcelain=v1','--no-renames','-z','--','.').decode().split('\0')
        prefix=git('rev-parse','--show-prefix').decode().strip()
        return dict(branch=git('branch','--show-current').decode().strip(),branches=branches,
                    files=[[s[:2],s[3+len(prefix):]] for s in status if s and s[3:].startswith(prefix)][:250])
    if op == 'base':
        return encode(git('show','HEAD:./'+p.relative_to(root).as_posix()))
    if op == 'patch':
        if p.is_file() and p.stat().st_size>2*1024*1024: return 'Large file · open the editor to compare'
        return git('--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--unified=2','HEAD','--',p.relative_to(root).as_posix())[:32000].decode(errors='replace')
    raise ValueError('Unsupported operation')

# A lost SSH route need not deliver EOF. Bound the remote worker lifetime
# independently of the client's 90s idle timeout and 60s request timeout.
remote_worker = '--ssh-worker' in sys.argv and os.name == 'posix'
if remote_worker:
    import signal
    signal.alarm(135)
for line in sys.stdin.buffer:
    if remote_worker:
        signal.alarm(135)
    try:
        req=json.loads(line)
        reply={'value':dispatch(req)}
    except Exception as e:
        reply={'error':str(e),'code':type(e).__name__}
    print(json.dumps(dict(reply,id=req['id'])),flush=True)

