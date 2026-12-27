// Isolated OpenSSH profile and test server. No SSH or desktop sessions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {prepareWorkbench, activeWorkspace, mockChat} from './test-workbench.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentcode-ssh-test-'));
const dir = path.join(temp,'.ssh');
const config = path.join(dir,'config');
const fragment = path.join(dir,'parts dir','demo.conf');
const origin = 'http://127.0.0.1:4573';
let server, browser;
try {
	fs.mkdirSync(path.dirname(fragment), {recursive:true});
	fs.writeFileSync(config, '\uFEFFHost=alpha "alpha-two" * !omit # comment\r\nInclude "parts dir/*.conf" missing\r\n');
	fs.writeFileSync(fragment, 'Include config\nHost ignored-*\nHost beta\n');
	server = spawn(process.execPath,['server.mjs'], {
		cwd:import.meta.dirname, windowsHide:true,
		env:{...process.env,USERPROFILE:temp,HOME:temp,AGENTCODE_WORKSPACE:temp,AGENTCODE_TEST_PORT:'4573',AGENTCODE_INSTALLED:'1'},
		stdio:['ignore','pipe','inherit']
	});
	await Promise.race([once(server.stdout,'data'), once(server,'exit').then(()=>{ throw Error('Server exited'); })]);
	const list = async () => (await (await fetch(origin+'/api', {
		method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({op:'init',hostsOnly:true})
	})).json());
	assert.deepEqual(await list(),{hosts:['Local','alpha','alpha-two','beta']});
	fs.unlinkSync(fragment);
	assert.deepEqual(await list(),{hosts:['Local','alpha','alpha-two']});
	fs.writeFileSync(config,'Host *\n');
	console.log('PASS BOM, quotes, comments, wildcard filtering, include glob, cycle, removal');
	browser=await chromium.launch({channel:'chrome'});
	const page=await browser.newPage({viewport:{width:1400,height:860}});
	page.setDefaultTimeout(30000);
	await prepareWorkbench(page);
	await page.route('**/out/remote-ssh/extension.js',route=>route.fulfill({path:path.join(import.meta.dirname,'remote-ssh','extension.js')}));
	await page.route('http://127.0.0.1:4176/**',route=>route.abort());
	await page.routeWebSocket(mockChat,ws=>ws.onMessage(()=>{}));
	let remoteConfig = 'Host demo-fixture\n';
	const configWrites = [];
	await page.route('**/api',async route=>{
		const r=route.request().postDataJSON();
		if(r.op==='init')return route.continue();
		if(r.host==='after-picker' && r.root==='~' && !r.capabilities) {
			if(r.op==='info')return route.fulfill({json:{value:'/home/fixture'}});
			if(r.path==='/.ssh/config') {
				if (r.op==='write') {
					configWrites.push(r);
					remoteConfig=Buffer.from(r.data,'base64').toString();
					return route.fulfill({json:{value:true}});
				}
				if(remoteConfig===null)return route.fulfill({json:{error:'No config',code:'FileNotFoundError'}});
				const value=r.op==='stat'?{type:1,size:remoteConfig.length,mtime:10,ctime:10}:Buffer.from(remoteConfig).toString('base64');
				return route.fulfill({json:{value}});
			}
		}
		const value=r.op==='info'?{root:temp,reviewWrite:true}:r.op==='list'?[]:
			r.op==='git'?{files:[],branches:['main'],branch:'main'}:{};
		return route.fulfill({json:r.op==='launch'?{error:'Disabled for test'}:{value}});
	});
	await page.goto(origin);
	await page.waitForFunction(()=>document.body.dataset.preloaded==='true');
	const started = await page.evaluate(()=>performance.timeOrigin);
	await page.fill('#draft','unsent draft');
	fs.writeFileSync(config,'Host example-one\nInclude "parts dir/*.conf"\n');
	await page.locator('#hostList button').first().click();
	const quick = page.locator('.quick-input-widget:visible');
	await quick.getByText('example-one',{exact:true}).first().waitFor();
	const search=quick.locator('input').first();
	await search.fill('example');
	fs.writeFileSync(fragment,'Host example-two\n');
	await quick.getByText('example-two',{exact:true}).first().waitFor();
	fs.writeFileSync(config,'Include "parts dir/*.conf"\n');
	await quick.getByText('example-one',{exact:true}).first().waitFor({state:'detached'});
	assert.equal(await search.inputValue(),'example');
	await page.keyboard.press('Escape');
	await quick.waitFor({state:'hidden'});
	fs.writeFileSync(config,'Host after-picker\n');
	await page.waitForSelector('#hostList [data-host=after-picker]');
	assert.equal(await page.locator('#hostList [data-host=example-two]').count(),0);
	assert.equal(await page.inputValue('#draft'),'unsent draft');
	assert.equal(await page.evaluate(()=>performance.timeOrigin),started);
	console.log('PASS live picker, filter, sidebar, draft and window preserved');
	await page.locator('#hostList button').first().click();
	await quick.getByText('after-picker',{exact:true}).first().click();
	const remote=await activeWorkspace(page,'after-picker');
	const openConfig=()=>remote.evaluate(()=>window.commands.executeCommand('agentcode.ssh.config'));
	await openConfig();
	const editor=remote.locator('.monaco-editor[data-uri*="ssh-config:"] .view-lines').first();
	await editor.getByText('demo-fixture',{exact:false}).first().waitFor();
	await editor.click();
	await page.keyboard.press('Control+a');
	await page.keyboard.type('Host edited');
	await page.keyboard.press('Control+s');
	await page.waitForTimeout(700);
	assert.equal(configWrites.length,1);
	assert.equal(remoteConfig.trim(),'Host edited');
	await remote.evaluate(()=>window.commands.executeCommand('workbench.action.closeActiveEditor'));
	remoteConfig=null;
	await openConfig();
	await editor.waitFor();
	assert.equal(configWrites.length,1);
	await editor.click();
	await page.keyboard.type('Host created');
	await page.keyboard.press('Control+s');
	await page.waitForTimeout(700);
	assert.equal(configWrites.length,2);
	assert.equal(configWrites[1].overwrite,false);
	assert.equal(remoteConfig.trim(),'Host created');
	console.log('PASS server config edit and explicit creation outside workspace');
	await remote.fill('#draft','still working');
	fs.writeFileSync(config,'Host renamed\n');
	await remote.waitForSelector('#hostList [data-host=renamed]');
	assert.equal(await remote.locator('#hostList [data-host=after-picker][data-active=true]').count(),1);
	await remote.click('#hostList [data-host=Local]');
	await activeWorkspace(page,'Local');
	await page.click('#hostList [data-host=after-picker]');
	assert.equal(await activeWorkspace(page,'after-picker'),remote);
	assert.equal(await remote.inputValue('#draft'),'still working');
	console.log('PASS removed active alias stays accessible with the same draft');
	const stale='#hostList [data-host=after-picker]';
	await remote.click(stale,{button:'right'});
	await remote.click('#removeHost');
	await remote.locator(stale).waitFor({state:'detached',timeout:2200});
	await activeWorkspace(page,'Local');
	await page.waitForSelector('#restoreHiddenHost');
	assert.equal(await page.locator(stale).count(),0);
	assert.equal(await page.inputValue('#draft'),'unsent draft');
	await page.click('#restoreHiddenHost');
	await page.click(stale);
	assert.equal(await activeWorkspace(page,'after-picker'),remote);
	assert.equal(await remote.inputValue('#draft'),'still working');
	assert.equal(fs.readFileSync(config,'utf8').trim(),'Host renamed');
	console.log('PASS explicit removal of a stale, open alias with a draft');
} finally {
	await browser?.close();
	if(server && server.exitCode===null) {
		const done=once(server,'exit');
		server.kill();
		await done;
	}
	fs.rmSync(temp,{recursive:true,force:true});
}
