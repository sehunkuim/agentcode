"""Discover slash commands without loading skill code or returning instructions."""
import json
import os
from pathlib import Path
import re
import stat


def _linked(info):
	return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def _dirs(root):
	try:
		if _linked(root.lstat()) or any(_linked(p.lstat()) for p in root.parents):
			return []
		with os.scandir(root) as entries:
			out = []
			for item in entries:
				if item.name.startswith('.') or not item.is_dir(follow_symlinks=False):
					continue
				if not _linked(item.stat(follow_symlinks=False)):
					out.append(root / item.name)
				if len(out) >= 512:
					break
		return sorted(out)
	except OSError:
		return []


def _read(file, size=16384):
	try:
		info = file.lstat()
		if _linked(info) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
			return ''
		if any(_linked(p.lstat()) for p in file.parents):
			return ''
		with file.open('rb') as stream:
			if not os.path.samestat(info, os.fstat(stream.fileno())):
				return ''
			return stream.read(size).decode('utf-8-sig', 'ignore')
	except OSError:
		return ''


def _config(path):
	try:
		text = _read(path, 1024 * 1024)
		if path.suffix == '.toml':
			try:
				import tomllib
			except ImportError:
				# SSH hosts on Python 3.8–3.10 have no TOML standard library.
				rows = []
				for chunk in re.split(r'(?m)^\s*\[\[skills\.config\]\]',text)[1:]:
					block = re.split(r'(?m)^\s*\[',chunk,1)[0]
					line = re.search(r'(?m)^\s*path\s*=\s*(.+)$',block)
					if line and re.search(r'(?m)^\s*enabled\s*=\s*false\b',block):
						rows.append(dict(path=_scalar(line[1]),enabled=False))
				return {'skills':{'config':rows}}
			data = tomllib.loads(text)
		else:
			data = json.loads(text)
		return data if isinstance(data, dict) else {}
	except (ValueError, RecursionError):
		return {}


def _scalar(value):
	if value.startswith('"'):
		try:
			result, _ = json.JSONDecoder().raw_decode(value)
			return result if isinstance(result, str) else ''
		except ValueError:
			return ''
	if value.startswith("'"):
		return value.strip("'").replace("''", "'")
	return value.split(' #', 1)[0].strip()


def _meta(text):
	# Read only top-level scalar fields, never YAML tags, aliases, or body text.
	if not text.strip():
		return None
	lines = text.splitlines()
	if lines[0].strip() != '---':
		return {}
	out = {}
	for i, line in enumerate(lines[1:], 1):
		if line.rstrip() in ('---', '...'):
			return out
		key, sep, value = line.partition(':')
		if not sep or key not in ('name','description','argument-hint','user-invocable','disable-slash-command','enabled','hidden'):
			continue
		value = value.strip()
		if value in ('>', '>-', '>+', '|', '|-', '|+'):
			block = []
			for part in lines[i+1:]:
				if part and not part[0].isspace():
					break
				block.append(part.strip())
			value = ' '.join(block)
		else:
			value = _scalar(value)
		out[key] = ' '.join(value.split())
	return None


def _locations(agent, home):
	cwd = Path.cwd()
	if agent == 'agy':
		for base in ('.gemini/antigravity-cli', '.gemini'):
			yield home / base / 'skills', 'user', ''
	if agent == 'claude':
		config = Path(os.environ.get('CLAUDE_CONFIG_DIR') or home / '.claude')
		yield config / 'skills', 'user', ''
	roots = [cwd]
	if agent != 'agy':
		for p in (cwd, *cwd.parents):
			if (p / '.git').exists():
				roots = [cwd, *list(cwd.parents)[:len(cwd.parts)-len(p.parts)]]
				break
	for root in roots:
		for folder in (['.claude'] if agent == 'claude' else
				['.agents','.agent','_agents','_agent'] if agent == 'agy' else ['.agents']):
			yield root / folder / 'skills', 'project', ''
	if agent == 'agy':
		for folder in ('.gemini/config', '.agents', '.gemini/antigravity'):
			yield home / folder / 'skills', 'user', ''
		for base in (cwd / '.agents', home / '.gemini/config'):
			for plugin in _dirs(base / 'plugins'):
				yield plugin / 'skills', 'plugin', plugin.name
		return
	if agent == 'codex':
		config = Path(os.environ.get('CODEX_HOME') or home / '.codex')
		yield home / '.agents/skills', 'user', ''
		yield config / 'skills', 'user', ''
		settings = _config(config / 'config.toml').get('plugins', {})
	else:
		settings = _config(config / 'settings.json').get('enabledPlugins', {})
	if not isinstance(settings, dict):
		return
	for key, value in settings.items():
		if not re.fullmatch(r'[\w.-]+@[\w.-]+', key) or not (value is True or
				isinstance(value, dict) and value.get('enabled') is True):
			continue
		plugin, market = key.split('@')
		if plugin.startswith('.') or market.startswith('.'):
			continue
		versions = _dirs(config / 'plugins/cache' / market / plugin)
		if versions:
			yield max(versions, key=lambda p: p.stat().st_mtime) / 'skills', 'plugin', plugin


def _command_files(root):
	# Legacy Claude commands use the Markdown filename for invocation. Restrict
	# searches to the actual commands directory and one level of groups.
	for parent in [root, *_dirs(root)[:64]]:
		try:
			if _linked(parent.lstat()) or any(_linked(p.lstat()) for p in parent.parents):
				continue
			with os.scandir(parent) as entries:
				for entry in entries:
					if entry.name.endswith('.md') and not entry.name.startswith('.') and entry.is_file(follow_symlinks=False):
						yield parent / entry.name
		except OSError:
			continue


def _candidates(agent, locations):
	for root, source, plugin in locations:
		for folder in _dirs(root):
			paths = [folder] if (folder / 'SKILL.md').is_file() else _dirs(folder)
			for directory in paths:
				yield directory / 'SKILL.md', source, plugin, False
	if agent == 'claude':
		for root, source, plugin in locations:
			for file in _command_files(root.parent / 'commands'):
				yield file, source, plugin, True


def _discover(agent, home):
	found = {}
	disabled = set()
	hidden = set()
	if agent == 'claude':
		config = Path(os.environ.get('CLAUDE_CONFIG_DIR') or home / '.claude')
		for file in (config / 'settings.json',Path('.claude/settings.json'),Path('.claude/settings.local.json')):
			overrides = _config(file).get('skillOverrides')
			if isinstance(overrides, dict):
				hidden.update(name for name,state in overrides.items() if state == 'off')
	if agent == 'codex':
		cfg = _config(Path(os.environ.get('CODEX_HOME') or home / '.codex') / 'config.toml')
		skills = cfg.get('skills')
		rows = skills.get('config') if isinstance(skills,dict) else None
		for item in rows if isinstance(rows,list) else []:
			if isinstance(item, dict) and item.get('enabled') is False and isinstance(item.get('path'), str):
				path = item['path']
				disabled.add(home / path[2:] if path.startswith('~/') else Path(path))
	budget = 2048
	locations = list(_locations(agent, home))
	for file, source, plugin, legacy in _candidates(agent, locations):
		if plugin and not re.fullmatch(r'[\w][\w.-]{0,100}', plugin):
			continue
		if budget <= 0 or len(found) >= 512:
			return sorted(found.values(), key=lambda row: row['name'].casefold())
		budget -= 1
		directory = file.parent
		meta = _meta(_read(file))
		if meta is None or meta.get('user-invocable','').lower() == 'false' or meta.get('hidden','').lower() == 'true':
			continue
		if agent == 'agy' and meta.get('disable-slash-command','').lower() == 'true':
			continue
		name = file.stem if legacy else directory.name if agent == 'claude' else meta.get('name') or directory.name
		if not re.fullmatch(r'[\w][\w.-]{0,99}', name):
			continue
		if agent == 'claude' and plugin:
			name = plugin + ':' + name
		if name in found or name in hidden:
			continue
		row = dict(name=name, description=meta.get('description','')[:512], source=source,
			enabled=file not in disabled and directory not in disabled and meta.get('enabled','').lower() != 'false')
		if legacy:
			row['legacy'] = True
		if meta.get('argument-hint'):
			row['argumentHint'] = meta['argument-hint'][:128]
		if source == 'project' and Path.cwd() in file.parents:
			row['path'] = file.relative_to(Path.cwd()).as_posix()
		found[name] = row
	return sorted(found.values(), key=lambda row: row['name'].casefold())


def _create(agent, name, description, body):
	if (not isinstance(name,str) or len(name)>64 or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', name)
			or re.fullmatch(r'con|prn|aux|nul|com[0-9]|lpt[0-9]',name)):
		raise ValueError('스킬 이름은 영문 소문자와 숫자를 하이픈으로 연결해 64자 이내로 입력하세요.')
	if not isinstance(description,str) or not description.strip() or len(description)>1024:
		raise ValueError('설명을 1~1024자로 입력하세요.')
	if not isinstance(body,str) or not body.strip() or len(body)>65536 or '\0' in body:
		raise ValueError('스킬 지침을 1~65536자로 입력하세요.')
	desc = json.dumps(' '.join(description.split()), ensure_ascii=False)
	data = f'---\nname: {name}\ndescription: {desc}\n---\n\n{body.strip()}\n'.encode()
	folders = ['.claude' if agent == 'claude' else '.agents','skills',name]
	# Pin each ancestor while creating files on SSH/POSIX. Never reuse the
	# final directory, even if a previous skill is empty or a dangling link.
	if os.name == 'posix':
		flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
		fd = os.open('.', flags)
		try:
			for index, part in enumerate(folders):
				try:
					os.mkdir(part, dir_fd=fd)
				except FileExistsError:
					if index == 2:
						raise
				child = os.open(part, flags, dir_fd=fd)
				os.close(fd)
				fd = child
			with os.fdopen(os.open('SKILL.md',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o644,dir_fd=fd),'wb') as f:
				f.write(data)
		finally:
			os.close(fd)
	else:
		path = Path.cwd()
		for index, part in enumerate(folders):
			path /= part
			path.mkdir(exist_ok=index<2)
			if _linked(path.lstat()):
				raise OSError()
		with (path / 'SKILL.md').open('xb') as f:
			f.write(data)


def skill_request(request, exe):
	try:
		agent = request.get('agent')
		home = Path(request.get('profileHome') or Path.home())
		addon = request.get('addon') or {}
		if agent not in ('codex','claude','agy') or addon.get('kind') != 'skills' or addon.get('action') not in ('list','create'):
			return {'error':'지원하지 않는 스킬 요청입니다.'}
		result = {}
		if addon['action'] == 'create':
			name = addon.get('name')
			if any(row['name'] == name for row in _discover(agent, home)):
				return {'error':'이미 같은 이름의 스킬이 있습니다.'}
			_create(agent,name,addon.get('description'),addon.get('body'))
			result['message'] = '프로젝트에 스킬을 만들었습니다.'
		result['installed'] = _discover(agent, home)
		return result
	except FileExistsError:
		return {'error':'이미 같은 이름의 폴더가 있습니다.'}
	except (ValueError, TypeError, AttributeError) as error:
		return {'error':str(error) if type(error) is ValueError and str(error).startswith(('스킬 ', '설명을 ')) else '스킬 입력값을 확인하세요.'}
	except OSError:
		return {'error':'스킬 폴더의 경로와 읽기·쓰기 권한을 확인하세요.'}
