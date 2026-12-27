"""CLI adapters. The caller sets cwd and selects the account before calling."""
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit


class AddonError(Exception):
	pass


def _run(exe, args, read=True):
	prefix = exe if isinstance(exe, list) else [exe]
	if not prefix or Path(prefix[0]).name.lower() in ('cmd', 'cmd.exe') or str(prefix[0]).lower().endswith(('.bat', '.cmd')):
		raise AddonError('CLI 실행 파일을 직접 지정하세요.')
	try:
		proc = subprocess.run([*prefix, *args], shell=False, stdin=subprocess.DEVNULL,
			stdout=subprocess.PIPE if read else subprocess.DEVNULL, stderr=subprocess.DEVNULL,
			timeout=25 if read else 30, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
	except subprocess.TimeoutExpired:
		raise AddonError('CLI 응답 시간이 초과되었습니다. 새로고침해 설치 상태를 확인하세요.') from None
	except OSError:
		raise AddonError('CLI를 실행하지 못했습니다. 설치와 권한을 확인하세요.') from None
	if proc.returncode:
		raise AddonError('CLI 명령 실패 (종료 코드 %d). CLI 버전과 로그인, 입력값을 확인하세요.' % proc.returncode)
	if not read:
		return
	try:
		return json.loads(proc.stdout.decode('utf-8-sig'))
	except ValueError:
		raise AddonError('CLI 목록을 읽지 못했습니다. CLI를 업데이트하세요.') from None


def _config(file):
	try:
		if not file.is_file() or not file.stat().st_size:
			return {}
		if file.stat().st_size <= 16 * 1024 * 1024:
			data = json.loads(file.read_text(encoding='utf-8-sig'))
			if isinstance(data, dict):
				return data
	except (ValueError, OSError):
		pass
	raise AddonError('선택한 계정의 설정 파일을 읽지 못했습니다.')


def _valid(name):
	return isinstance(name, str) and re.fullmatch(r'[\w][\w.-]{0,127}', name) is not None


def _origin(url):
	if not isinstance(url, str) or re.search(r'[\s\\\x00-\x1f]', url):
		return None
	try:
		parts = urlsplit(url)
		if parts.scheme not in ('http', 'https') or not parts.hostname:
			return None
		host = parts.hostname.encode('idna').decode('ascii')
		if not re.fullmatch(r'[a-zA-Z0-9_.:-]+', host):
			return None
		if ':' in host:
			host = '[' + host + ']'
		if parts.port and parts.port != (443 if parts.scheme == 'https' else 80):
			host += ':' + str(parts.port)
		return parts.scheme + '://' + host
	except ValueError:
		return None


def _mcp_item(name, row, scope, removable, disabled=False):
	disabled = bool(disabled or row.get('disabled') or row.get('enabled') is False)
	item = dict(name=name, enabled=not disabled, disabled=disabled, scope=scope,
				removable=bool(removable and scope == 'user'))
	details = row['transport'] if isinstance(row.get('transport'), dict) else row
	kind = details.get('type')
	url = details.get('url') or details.get('serverUrl') or details.get('httpUrl')
	cmd = details.get('command')
	if kind in ('http', 'streamable_http', 'sse') or url:
		item['transport'] = 'sse' if kind == 'sse' else 'http'
		origin = _origin(url)
		if origin:
			item['origin'] = origin
	elif kind == 'stdio' or cmd:
		item['transport'] = 'stdio'
		if isinstance(cmd, str):
			base = re.split(r'[\\/]', cmd)[-1]
			if _valid(base) and not re.search(r'(?i)secret|token|password|api[_-]?key|[\w-]{40,}', base):
				item['command'] = base
	auth = row.get('auth_status') or row.get('authStatus')
	if auth in ('unsupported', 'not_logged_in', 'oauth', 'bearer_token', 'authenticated',
				'unauthenticated', 'logged_in', 'needs_auth', 'connected', 'none'):
		item['authStatus'] = auth
	return item


def _codex_servers(path):
	# CLI output alone has no scope. Never infer ownership from the effective
	# list, or from regex matches in a TOML file. Older Python can still list.
	try:
		import tomllib
		if not path.exists():
			return {}
		if path.stat().st_size <= 4 * 1024 * 1024:
			with path.open('rb') as handle:
				table = tomllib.load(handle).get('mcp_servers', {})
			if isinstance(table, dict):
				return table
	except (ImportError, OSError, ValueError):
		pass
	return None


def _codex_mcp(exe, home):
	rows = _run(exe, ['mcp', 'list', '--json'])
	if not isinstance(rows, list):
		raise AddonError('Codex MCP 목록 형식을 확인하세요.')
	user_path = Path(os.environ.get('CODEX_HOME') or home / '.codex') / 'config.toml'
	user = _codex_servers(user_path)
	project = {}
	ambiguous = False
	cwd = Path.cwd()
	for folder in (cwd, *cwd.parents):
		if folder == home:
			break
		path = folder / '.codex' / 'config.toml'
		if path == user_path:
			continue
		servers = _codex_servers(path)
		if servers is None:
			ambiguous = True
		else:
			project.update(servers)
	result = []
	for row in rows:
		if not isinstance(row, dict) or not _valid(row.get('name')):
			continue
		name = row['name']
		config = (user or {}).get(name)
		details = row.get('transport')
		scope = 'unknown'
		if not ambiguous and isinstance(details, dict):
			for candidate, value in [('project', project.get(name)), ('user', config)]:
				if not isinstance(value, dict):
					continue
				if ((value.get('url') and value['url'] == details.get('url')) or
						(value.get('command') and value['command'] == details.get('command') and
						 value.get('args', []) == details.get('args', []))):
					scope = candidate
				break
		removable = user_path.is_absolute() and not user_path.is_symlink() and name not in project
		result.append(_mcp_item(name, row, scope, removable))
	return result


def _mcp(agent, exe, home):
	if agent == 'codex':
		return _codex_mcp(exe, home)
	# Claude's mcp list connects to the servers. Merely opening this panel
	# must never launch a project's stdio commands or probe its endpoints.
	layers = []
	disabled = set()
	if agent == 'claude':
		root = Path(os.environ.get('CLAUDE_CONFIG_DIR', home / '.claude'))
		current = root / '.claude.json' if 'CLAUDE_CONFIG_DIR' in os.environ else home / '.claude.json'
		config = _config(current)
		cwd = Path.cwd()
		projects = config.get('projects', {})
		local = projects.get(str(cwd), projects.get(cwd.as_posix(), {}))
		layers = [('user', config), ('project', _config(cwd / '.mcp.json')), ('local', local)]
		for cfg in (config, local):
			disabled.update(cfg.get('disabledMcpServers', []))
	else:
		current = home / '.gemini' / 'config' / 'mcp_config.json'
		if current.exists():
			layers.append(('user', _config(current)))
		else:
			for name in ['antigravity', 'antigravity-cli']:
				layers.append(('unknown', _config(home / '.gemini' / name / 'mcp_config.json')))
	servers = {}
	removable = current.is_absolute() and not current.is_symlink()
	if agent == 'agy' and any(os.environ.get(key) for key in ('ANTIGRAVITY_GEMINI_DIR', 'ANTIGRAVITY_CONFIG_REL_DIR', 'GEMINI_HOME')):
		removable = False
	for scope, cfg in layers:
		for name, value in cfg.get('mcpServers', {}).items():
			if _valid(name) and isinstance(value, dict):
				servers[name] = _mcp_item(name, value, scope, removable, name in disabled)
	return list(servers.values())


def _plugin(row, installed):
	if not isinstance(row, dict):
		return
	raw = row.get('pluginId') or row.get('id') or row.get('name')
	if not isinstance(raw, str):
		return
	name, _, source = raw.partition('@')
	source = source or row.get('marketplaceName') or row.get('marketplace') or ''
	if not _valid(name) or (source and not _valid(source)):
		return
	item = dict(name=name)
	if source:
		item['source'] = source
	if installed:
		item['enabled'] = row.get('enabled') is not False
	description = row.get('description') or row.get('summary')
	# Never send raw manifests, paths, command lines or credential-bearing links.
	if isinstance(description, str) and not re.search(
			r'://|[\\/<>{}@]|(?:bearer|password|token|secret|api[_ -]?key)\b|[\w-]{36,}', description, re.I):
		item['description'] = ' '.join(description.split())[:160]
	return item


def _markets(home):
	loaded = set()
	for root in (home / '.gemini' / 'antigravity-cli', home / '.gemini' / 'antigravity'):
		for path in root.glob('cache/marketplaces/*/marketplace.json'):
			name = path.parent.name
			if not _valid(name) or name in loaded:
				continue
			try:
				if root.resolve() not in path.resolve().parents:
					continue
				manifest = _config(path)
			except (AddonError, OSError):
				continue
			if manifest.get('name') != name or not isinstance(manifest.get('plugins'), list):
				continue
			loaded.add(name)
			for row in manifest['plugins']:
				if isinstance(row, dict):
					yield dict(name=row.get('name'), marketplaceName=name, description=row.get('description'))


# Offline examples from https://antigravity.google/docs/marketplace/?tab=cli
_EXAMPLES = {
	'antigravity-plugins-official': ['firebase', 'github', 'chrome-devtools-plugin', 'flutter', 'gdocs', 'gsheets'],
	'antigravity-plugins-partners': ['cloudflare', 'context7', 'canva', 'stripe'],
}


def _public_markets():
	# The CLI only exposes installed plugins. A fresh machine may have no
	# catalog cache yet. Read the two public catalogs, never a plugin payload.
	import urllib.request
	for folder, market in [('plugins', 'antigravity-plugins-official'), ('plugins-partners', 'antigravity-plugins-partners')]:
		try:
			with urllib.request.urlopen('https://www.gstatic.com/antigravity/' + folder + '/marketplace.json', timeout=4) as res:
				manifest = json.loads(res.read(2 * 1024 * 1024))
			if manifest.get('name') != market:
				continue
			for row in manifest['plugins'][:2500]:
				if isinstance(row, dict):
					yield dict(name=row.get('name'), marketplaceName=market, description=row.get('description'))
		except (OSError, ValueError, KeyError, TypeError, AttributeError):
			continue


def _list(agent, exe, home, kind):
	if kind == 'mcp':
		return dict(installed=_mcp(agent, exe, home), available=[])
	args = ['plugin', 'list', '--json']
	if agent != 'agy':
		args.append('--available')
	catalog_issue = None
	try:
		data = _run(exe, args)
	except AddonError:
		if agent == 'agy':
			raise
		data = _run(exe, args[:-1])
		catalog_issue = '마켓 목록을 가져오지 못해 설치된 항목만 표시합니다. 새로고침하거나 CLI 버전을 확인하세요.'
	if isinstance(data, list):
		data = dict(installed=[r for r in data if isinstance(r, dict) and r.get('installed') is not False],
					available=[r for r in data if isinstance(r, dict) and r.get('installed') is False])
	if not isinstance(data, dict) or not isinstance(data.get('installed'), list):
		raise AddonError('CLI 플러그인 목록을 확인할 수 없습니다.')
	result = dict(installed=[], available=[])
	if catalog_issue:
		result['message'] = catalog_issue
	seen = set()
	installed_names = set()
	for section in ('installed', 'available'):
		rows = data.get(section, [])
		if section == 'available' and agent == 'agy':
			rows = [*rows, *_markets(home)]
			if not rows:
				rows = list(_public_markets())
			if not rows:
				rows = [dict(name=name, marketplaceName=market) for market, names in _EXAMPLES.items() for name in names]
				result['message'] = '마켓 캐시가 없어 대표 플러그인만 표시합니다. 설치하려면 Antigravity에 로그인하세요.'
		for row in rows:
			item = _plugin(row, section == 'installed')
			if not item or (section == 'available' and row.get('installPolicy') in ('NOT_AVAILABLE', 'DISABLED')):
				continue
			key = (item['name'], item.get('source'))
			if key in seen or (section == 'available' and item['name'] in installed_names):
				continue
			seen.add(key)
			if section == 'installed' and not item.get('source'):
				installed_names.add(item['name'])
			if section == 'available' and len(result[section]) >= 600:
				item.pop('description', None)
			result[section].append(item)
	if not result['available'] and agent == 'agy':
		result['message'] = '등록된 마켓에 표시할 항목이 없습니다. 플러그인 이름 또는 이름@마켓을 입력하세요.'
	return result


def _mcp_args(agent, addon):
	name, transport = addon.get('name'), addon.get('transport')
	if not _valid(name) or transport not in ('http', 'stdio'):
		raise AddonError('MCP 이름과 연결 방식을 확인하세요.')
	args = ['mcp', 'add']
	if agent == 'claude':
		args.extend(['--scope', 'user', '--transport', transport])
	if agent == 'agy':
		args.extend(['--type', transport])
	args.append(name)
	if transport == 'http':
		url = addon.get('url')
		try:
			if isinstance(url, str) and len(url) <= 2048 and not re.search(r'[\s\\\x00-\x1f]', url):
				parsed = urlsplit(url)
				if (parsed.scheme in ('http', 'https') and parsed.hostname and parsed.username is None
						and parsed.port != 0 and not parsed.fragment):
					return args + (['--url'] if agent == 'codex' else []) + [url]
		except ValueError:
			pass
		raise AddonError('사용자 정보가 없는 HTTP 또는 HTTPS 주소를 입력하세요.')
	cmd, argv = addon.get('command'), addon.get('args', [])
	if (not isinstance(cmd, str) or not cmd or cmd.startswith('-') or not isinstance(argv, list)
			or len(argv) > 128 or any(not isinstance(arg, str) or re.search(r'[\0\r\n]', arg) for arg in [cmd, *argv])
			or len(cmd) + sum(map(len, argv)) > 12000):
		raise AddonError('실행 파일과 인수를 각각 입력하세요.')
	return args + ['--', cmd, *argv]


def _plugin_args(agent, addon):
	name = addon.get('name')
	if not isinstance(name, str):
		raise AddonError('플러그인 이름을 입력하세요.')
	name, sep, market = name.partition('@')
	source = addon.get('source') or market
	if not _valid(name) or (sep and (not market or source != market)) or (source and not _valid(source)):
		raise AddonError('플러그인 이름 또는 이름@마켓을 확인하세요.')
	if agent == 'codex' and not source:
		raise AddonError('Codex 플러그인은 이름@마켓 형식으로 입력하세요.')
	spec = name + ('@' + source if source else '')
	if agent == 'agy' and Path(spec).exists():
		raise AddonError('같은 이름의 로컬 파일이 있습니다. 마켓 이름을 확인하세요.')
	return ['plugin', 'add' if agent == 'codex' else 'install'] + (['--scope', 'user'] if agent == 'claude' else []) + [spec]


def addon_request(request, exe):
	"""Return only UI-safe metadata. Never interpolate errors from CLI output."""
	try:
		if request.get('addon', {}).get('kind') == 'skills':
			import runpy
			return runpy.run_path(str(Path(__file__).with_name('skills.py')))['skill_request'](request, exe)
		agent, addon = request['agent'], request['addon']
		kind, action = addon['kind'], addon['action']
		if agent not in ('claude', 'codex', 'agy') or kind not in ('plugins', 'mcp'):
			raise AddonError('지원하지 않는 CLI 또는 항목입니다.')
		home = Path(request.get('profileHome') or Path.home())
		if action == 'list':
			return _list(agent, exe, home, kind)
		if kind == 'mcp' and action == 'add':
			args = _mcp_args(agent, addon)
			if any(item['name'] == addon['name'] for item in _mcp(agent, exe, home)):
				raise AddonError('이미 등록된 MCP 이름입니다. 다른 이름을 입력하세요.')
			message = 'MCP 서버를 등록했습니다.'
		elif kind == 'mcp' and action == 'remove':
			name = addon.get('name')
			if not _valid(name):
				raise AddonError('MCP 서버 이름을 확인하세요.')
			# Re-read the active profile. Never trust scope or permissions sent
			# by the UI, especially after switching workspaces or accounts.
			matches = [row for row in _mcp(agent, exe, home) if row['name'] == name]
			if len(matches) != 1 or not matches[0]['removable']:
				raise AddonError('현재 계정의 사용자 설정에서 확인된 MCP 서버만 삭제할 수 있습니다.')
			args = ['mcp', 'remove'] + (['--scope', 'user'] if agent == 'claude' else []) + [name]
			message = 'MCP 서버 등록을 삭제했습니다.'
		elif kind == 'plugins' and action == 'install':
			args = _plugin_args(agent, addon)
			message = '플러그인을 설치했습니다.'
		else:
			raise AddonError('지원하지 않는 작업입니다.')
		_run(exe, args, read=False)
		try:
			result = _list(agent, exe, home, kind)
		except AddonError:
			return dict(installed=[], available=[], message=message + ' 목록은 새로고침해 주세요.')
		if action == 'remove' and any(item['name'] == name and item['scope'] == 'user' for item in result['installed']):
			return dict(result, error='삭제 후에도 사용자 설정에 서버가 남아 있습니다. CLI 설정을 확인하세요.')
		result['message'] = message
		return result
	except AddonError as error:
		return dict(error=str(error), installed=[], available=[])
	except (OSError, TypeError, ValueError, AttributeError, KeyError):
		return dict(error='CLI 설정과 요청 형식을 확인하세요.', installed=[], available=[])
