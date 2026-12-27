import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from skills import skill_request


class SkillTest(unittest.TestCase):
	def setUp(self):
		tmp = tempfile.TemporaryDirectory()
		self.addCleanup(tmp.cleanup)
		root = Path(tmp.name).resolve()
		self.home = root / 'demo'
		self.home.mkdir()
		self.project = root / 'workspace'
		self.project.mkdir()
		self.addCleanup(os.chdir, Path.cwd())
		os.chdir(self.project)
		env = patch.dict(os.environ, dict(CLAUDE_CONFIG_DIR=str(self.home/'.claude'),
			CODEX_HOME=str(self.home/'.codex'),HOME=str(self.home),USERPROFILE=str(self.home)))
		env.start()
		self.addCleanup(env.stop)

	def request(self, agent='codex', **kw):
		return skill_request(dict(agent=agent,profileHome=str(self.home),
			addon=dict(kind='skills', action='create' if kw else 'list', **kw)),None)

	def write(self,path,metadata):
		path = Path(path) / 'SKILL.md'
		path.parent.mkdir(parents=True,exist_ok=True)
		path.write_text('---\n'+metadata+'\n---\nPRIVATE_BODY',encoding='utf-8')
		return path

	def test_create(self):
		for agent, folder in [('claude','.claude'),('codex','.agents'),('agy','.agents')]:
			kw = dict(name='test-'+agent,description='요약: "x"\n---\nname: injected',body='PRIVATE_BODY')
			data = self.request(agent,**kw)
			self.assertNotIn('PRIVATE_BODY',str(data))
			row = next(item for item in data['installed'] if item['name']==kw['name'])
			self.assertEqual(row['description'],'요약: "x" --- name: injected')
			self.assertEqual(row['path'],f"{folder}/skills/{kw['name']}/SKILL.md")
			self.assertIn('error',self.request(agent,**dict(kw,body='overwrite')))
			self.assertIn('PRIVATE_BODY',Path(row['path']).read_text(encoding='utf-8'))

	def test_meta(self):
		self.write('.agents/skills/a','name: alpha\ndescription: >-\n  A useful\n  skill\nargument-hint: "[file]"')
		self.write('.agents/skills/b','user-invocable: false')
		self.write('.agents/skills/c','hidden: true')
		self.write('.agents/skills/d','enabled: false')
		self.write(self.home/'.agents/skills/alpha','description: will lose')
		data = self.request()['installed']
		self.assertEqual([x['name'] for x in data],['alpha','d'])
		self.assertEqual(data[0]['description'],'A useful skill')
		self.assertEqual(data[0]['argumentHint'],'[file]')
		self.assertFalse(data[1]['enabled'])

	def test_profile(self):
		self.write(self.home/'.gemini/config/skills/demo/v1','name: alpha')
		self.write(self.home/'.gemini/antigravity-cli/skills/x','name: alpha\ndescription: agy')
		self.write('.agents/skills/alpha','description: workspace')
		self.assertEqual(self.request('agy')['installed'],[dict(name='alpha',description='agy',source='user',enabled=True)])
		root = self.home/'.claude'
		self.write(root/'plugins/cache/demo/p/1/skills/a','description: Review')
		(root/'settings.json').write_text(json.dumps({'enabledPlugins':{'p@demo':True}}))
		self.assertEqual(self.request('claude')['installed'][0]['name'],'p:a')

	def test_commands(self):
		self.write('.claude/skills/check','name: Display title\ndescription: primary')
		root = Path('.claude/commands')
		(root/'tools').mkdir(parents=True)
		(root/'tools/deploy.md').write_text('---\ndescription: publish\nargument-hint: "[env]"\n---\nPRIVATE_BODY')
		(root/'check.md').write_text('PRIVATE_BODY')
		(root/'internal.md').write_text('---\nuser-invocable: false\n---\nPRIVATE_BODY')
		rows = self.request('claude')['installed']
		self.assertEqual([x['name'] for x in rows],['check','deploy'])
		self.assertEqual(rows[0]['description'],'primary')
		self.assertEqual(rows[1]['argumentHint'],'[env]')
		self.assertEqual(rows[1]['path'],'.claude/commands/tools/deploy.md')
		self.assertTrue(rows[1]['legacy'])
		self.assertNotIn('PRIVATE_BODY',str(rows))
		self.assertFalse(self.request('agy')['installed'])

	def test_antigravity_internal_skill(self):
		self.write('.agents/skills/hidden','disable-slash-command: true')
		self.write('.agents/skills/public','disable-slash-command: false')
		self.assertEqual([s['name'] for s in self.request('agy')['installed']],['public'])
		self.assertEqual([s['name'] for s in self.request('codex')['installed']],['hidden','public'])

	def test_override(self):
		self.write('.claude/skills/internal','description: hidden')
		Path('.claude/settings.json').write_text(json.dumps({'skillOverrides':{'internal':'off'}}))
		self.assertFalse(self.request('claude')['installed'])

	def test_disabled(self):
		file = self.write(self.home/'.codex/skills/check','description: checks')
		(self.home/'.codex/config.toml').write_text('[[skills.config]]\npath='+json.dumps(str(file))+'\nenabled=false')
		self.assertFalse(self.request()['installed'][0]['enabled'])

	def test_reject(self):
		for name in ('../x','a/b','a\\b','a:stream','--','-x','nul','x'*65,'','x\ny'):
			self.assertIn('error',self.request(name=name,description='description',body='body'))
		self.assertFalse(Path('.agents').exists())

	def test_links(self):
		secret = self.write(self.home/'outside/hidden','name: secret')
		p = Path('.agents/skills')
		p.mkdir(parents=True)
		def link(target, path):
			if os.name == 'nt':
				# Junctions exercise reparse-point handling without admin mode.
				import _winapi
				_winapi.CreateJunction(str(target),str(path.absolute()))
			else:
				path.symlink_to(target,target_is_directory=True)
		link(secret.parent,p/'escape')
		self.assertEqual(self.request()['installed'],[])
		if os.name == 'nt':
			(p/'escape').rmdir()
		else:
			(p/'escape').unlink()
		p.rmdir()
		link(secret.parent.parent,p)
		self.assertIn('error',self.request(name='new',description='desc',body='body'))
		self.assertFalse((secret.parent.parent/'new').exists())


if __name__ == '__main__':
	unittest.main()
