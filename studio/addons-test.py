import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from addons import addon_request


class Addons(unittest.TestCase):
	def setUp(self):
		sandbox = tempfile.TemporaryDirectory()
		self.addCleanup(sandbox.cleanup)
		self.home = Path(sandbox.name)
		self.account = self.home / 'second'
		self.account.mkdir()
		self.addCleanup(os.chdir, Path.cwd())
		os.chdir(self.home)
		env = patch.dict(os.environ, HOME=str(self.home), USERPROFILE=str(self.home),
			CODEX_HOME=str(self.account), CLAUDE_CONFIG_DIR=str(self.account))
		env.start()
		self.addCleanup(env.stop)
		self.cli = [sys.executable, '-I', '-c', """
import os, sys, json
from pathlib import Path
root = Path(os.environ['CODEX_HOME'])
assert root == Path(os.environ['CLAUDE_CONFIG_DIR'])
with (root/'calls').open('a') as f: print(json.dumps(sys.argv[1:]),file=f)
if 'fail' in sys.argv:
	print('test-secret',file=sys.stderr)
	sys.exit(2)
if sys.argv[1:3]==['mcp','list']:
	print(json.dumps([] if (root/'removed').exists() else [dict(name='demo',enabled=False,auth_status='unsupported',
		transport=dict(command='/test-secret/bin/node',type='stdio',args=['test-secret'],env={'TOKEN':'test-secret'}))]))
elif sys.argv[1:3]==['mcp','remove']:
	(root/'removed').touch()
	for path in [root/'.claude.json',Path.home()/'.gemini/config/mcp_config.json']:
		if path.exists():
			data=json.loads(path.read_text())
			data['mcpServers'].pop(sys.argv[-1])
			path.write_text(json.dumps(data))
elif '--available' in sys.argv:
	print(json.dumps(dict(installed=[dict(id='one@builtin',summary='useful',enabled=False)],
		available=[dict(pluginId='two@market',name='two',marketplaceName='market',
		description='https://example.org/?token=test-secret',source={'path':'test-secret'})])))
else:
	print('[]')
"""]

	def request(self, agent, kind='plugins', action='list', **fields):
		req = dict(agent=agent, addon=dict(kind=kind, action=action, **fields))
		result = addon_request(req, self.cli)
		self.assertNotIn('test-secret', json.dumps(result))
		return result

	def calls(self):
		return [json.loads(line) for line in (self.account / 'calls').read_text().splitlines()]

	def test_marketplace(self):
		for agent, command in [('codex', ['plugin', 'add']), ('claude', ['plugin', 'install', '--scope', 'user'])]:
			result = self.request(agent)
			self.assertEqual(result['installed'], [dict(name='one', source='builtin', enabled=False, description='useful')])
			self.assertEqual(result['available'], [dict(name='two', source='market')])
			self.assertIn('message', self.request(agent, action='install', name='two', source='market'))
			self.assertEqual(self.calls()[-2], [*command, 'two@market'])

	def test_agy_market(self):
		path = self.home / '.gemini/antigravity-cli/cache/marketplaces/demo'
		path.mkdir(parents=True)
		(path / 'marketplace.json').write_text('{"name":"demo","plugins":[{"name":"foo"}]}')
		self.assertEqual(self.request('agy')['available'], [dict(name='foo', source='demo')])
		self.request('agy', action='install', name='foo@demo')
		self.assertEqual(self.calls()[-2], ['plugin', 'install', 'foo@demo'])

	def test_agy_mcp(self):
		for directory in ('config', 'antigravity-cli'):
			path = self.account / '.gemini' / directory
			path.mkdir(parents=True)
			(path / 'mcp_config.json').write_text(json.dumps({'mcpServers':{directory:{'disabled':True}}}))
		result = addon_request(dict(agent='agy', profileHome=str(self.account), addon=dict(kind='mcp', action='list')), self.cli)
		self.assertEqual(result['installed'], [dict(name='config', enabled=False, disabled=True, scope='user', removable=True)])

	def test_http(self):
		url = 'https://example.org/mcp'
		for agent, argv in [('codex', ['demo2', '--url', url]), ('claude', ['--scope', 'user', '--transport', 'http', 'demo2', url]),
							 ('agy', ['--type', 'http', 'demo2', url])]:
			self.assertIn('message', self.request(agent, 'mcp', 'add', name='demo2', transport='http', url=url))
			self.assertIn(['mcp', 'add', *argv], self.calls())
		self.assertEqual(self.request('codex','mcp')['installed'], [dict(name='demo', enabled=False, disabled=True,
			transport='stdio', command='node', authStatus='unsupported', scope='unknown', removable=False)])

	def test_remove_claude(self):
		config = dict(mcpServers={'safe':dict(url='https://x:test-secret@example.org:9443/test-secret?q=test-secret',
			headers={'Authorization':'test-secret'}), 'shadowed':dict(command='node')},
			projects={str(self.home):dict(mcpServers={'private':dict(command=r'C:\test-secret\python.exe')})})
		(self.account / '.claude.json').write_text(json.dumps(config))
		(self.home / '.mcp.json').write_text(json.dumps(dict(mcpServers={'shadowed':{'type':'sse','url':'https://example.org/api'}})))
		rows = {row['name']:row for row in self.request('claude','mcp')['installed']}
		self.assertEqual(rows['safe']['origin'], 'https://example.org:9443')
		self.assertEqual(rows['safe']['scope'], 'user')
		self.assertTrue(rows['safe']['removable'])
		self.assertEqual(rows['private']['scope'], 'local')
		self.assertEqual(rows['private']['command'], 'python.exe')
		self.assertEqual(rows['shadowed']['scope'], 'project')
		self.assertEqual(rows['shadowed']['transport'], 'sse')
		for name in ['private','shadowed','bad','-o']:
			self.assertIn('error', self.request('claude','mcp','remove',name=name,removable=True,scope='user'))
		self.assertFalse((self.account / 'calls').exists())
		self.assertIn('message', self.request('claude','mcp','remove', name='safe'))
		self.assertEqual(self.calls(), [['mcp','remove','--scope','user','safe']])

	def test_remove_agy(self):
		legacy = self.home / '.gemini/antigravity-cli/mcp_config.json'
		legacy.parent.mkdir(parents=True)
		legacy.write_text('{"mcpServers":{"a":{"serverUrl":"http://[::1]:8123/test-secret"}}}')
		self.assertIn('error', self.request('agy','mcp','remove',name='a'))
		current = self.home / '.gemini/config/mcp_config.json'
		current.parent.mkdir(parents=True)
		current.write_text(legacy.read_text())
		row = self.request('agy','mcp')['installed'][0]
		self.assertEqual(row['origin'], 'http://[::1]:8123')
		self.assertTrue(row['removable'])
		self.assertIn('message', self.request('agy','mcp','remove',name='a'))
		self.assertEqual(self.calls(), [['mcp','remove','a']])

	@unittest.skipIf(sys.version_info < (3,11), 'Codex user ownership requires tomllib')
	def test_remove_codex(self):
		workspace = self.home / 'project'
		(workspace / '.codex').mkdir(parents=True)
		os.chdir(workspace)
		config = '[mcp_servers.demo]\ncommand="/test-secret/bin/node"\nargs=["test-secret"]\n'
		self.assertIn('error', self.request('codex','mcp','remove',name='demo'))
		(self.account / 'config.toml').write_text(config)
		self.assertTrue(self.request('codex','mcp')['installed'][0]['removable'])
		(workspace / '.codex/config.toml').write_text(config)
		self.assertIn('error', self.request('codex','mcp','remove',name='demo'))
		(workspace / '.codex/config.toml').write_text('')
		self.assertIn('message', self.request('codex','mcp','remove',name='demo'))
		self.assertEqual([args for args in self.calls() if 'remove' in args], [['mcp','remove','demo']])

	def test_stdio(self):
		for agent in ('codex', 'claude', 'agy'):
			args = ['--option', 'with space', '&&', 'echo foo']
			result = self.request(agent, 'mcp', 'add', name='new', transport='stdio', command='node', args=args)
			self.assertNotIn('error', result)
			self.assertEqual([r for r in self.calls() if r[:2] == ['mcp', 'add']][-1][-7:], ['new', '--', 'node', *args])

	def test_claude_account(self):
		(self.home / '.claude.json').write_text('{"mcpServers":{"first":{}}}')
		(self.account / '.claude.json').write_text('{"mcpServers":{"second":{"command":"test-secret"}}}')
		(self.home / '.mcp.json').write_text('{"mcpServers":{"project":{}}}')
		self.assertEqual({s['name'] for s in self.request('claude', 'mcp')['installed']}, {'second','project'})
		self.assertIn('error', self.request('claude', 'mcp', 'add', name='second', transport='stdio', command='node'))
		self.assertFalse((self.account / 'calls').exists())

	def test_invalid(self):
		for name in ['--force', 'bad@market@other', '../path', 'file://unsafe', 'pipe|bad', 'a b', []]:
			self.assertIn('error', self.request('agy', action='install', name=name))
		for url in ['file:///etc/passwd', 'https://user:test-secret@host', '--unsafe', 'https://host\nfoo']:
			self.assertIn('error', self.request('claude', 'mcp', 'add', name='x', transport='http', url=url))
		self.assertFalse((self.account / 'calls').exists())
		self.assertIn('error', self.request('agy', action='install', name='fail'))
		with patch('addons.subprocess.run', side_effect=subprocess.TimeoutExpired('test-secret', 15)):
			self.assertIn('error', self.request('codex'))


if __name__ == '__main__':
	unittest.main()
