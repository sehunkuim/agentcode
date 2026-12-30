// Offline AgentCode UI -> isolated chat service -> Python adapter -> CLI test double.
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {prepareWorkbench} from './test-workbench.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'agentcode-permission-'));
const bridge=path.resolve('dist/mock-permission.mjs');
const fixture=path.resolve('agy-permission-fixture.py');
const source=fs.readFileSync('chat.mjs','utf8')
 .replace(/import \{[^}]*\} from '\.\/backend\.mjs';/,"const knownHost=h=>h==='Local',find=()=> 'python';")
 .replace('./reviews.mjs','../reviews.mjs').replace("'turn.py'","'../turn.py'")
 .replaceAll('4174','4293').replace("[exe,'acp']","[exe,"+JSON.stringify(fixture)+"]")
 .replace("[exe,'--input-format'", "[exe,"+JSON.stringify(fixture)+",'--input-format'")
 .replace(/async function query[\s\S]+?const idPattern/,"async function query(r){return {agent:r.agent,catalog:{agySnap:r.agent==='agy',model:'gemini-4-neon-high',models:[{id:'gemini-4-neon',label:'Gemini Neon',efforts:['high'],variants:{high:'gemini-4-neon-high'}}]}}}\nconst idPattern");
assert(!source.includes('backend.mjs')&&source.includes('agy-permission-fixture.py'));
fs.writeFileSync(bridge,source);
const service=spawn(process.execPath,[bridge],{stdio:'inherit',windowsHide:true});
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1420,height:900}});
try{
 await prepareWorkbench(p);
 await p.route('**/api',async route=>{
  if(route.request().postDataJSON().op!=='init')return route.continue();
  const result=await (await route.fetch()).json();
  await route.fulfill({json:{...result,hosts:['Local'],profileChat:true}});
 });
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(16000);
 await p.route('**/client.js',r=>r.fulfill({contentType:'text/javascript',body:fs.readFileSync('client.js','utf8').replaceAll('4174','4293').replaceAll('4177','4293')}));
 await p.route('**/out/activity.js',r=>r.fulfill({path:'activity.js'}));
 await p.route('**/style.css',r=>r.fulfill({path:'style.css'}));
 await p.addInitScript(root=>{sessionStorage.workspace=JSON.stringify({host:'Local',root});localStorage.width='440'},root);
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.selectOption('#agent','agy');
 await p.waitForFunction(()=>document.getElementById('model').value==='gemini-4-neon');
 const submit=async text=>{await p.fill('#draft',text);await p.click('#send')};
 assert.equal(await p.inputValue('#mode'),'full');
 assert.match(await p.getAttribute('#modePicker','title'),/--dangerously-skip-permissions[\s\S]*Snap/);
 await submit('test-full');
 await p.getByText('CLI full confirmed',{exact:true}).waitFor();
 await p.reload();
 await p.getByText('CLI full confirmed',{exact:true}).waitFor();
 assert.equal(await p.inputValue('#mode'),'full');
 await submit('test-resume');
 await p.getByText('CLI resume confirmed',{exact:true}).waitFor();
 await p.click('#modePicker');
 assert.match(await p.locator('#composerMenu [data-value=full]').innerText(),/Snap/);
 await p.click('#composerMenu [data-value=read]');
 await submit('test-read');
 await p.getByText('CLI read confirmed',{exact:true}).waitFor();
 await p.click('#start');
 await p.click('#modePicker');
 await p.click('#composerMenu [data-value=edit]');
 console.log('PASS UI to CLI full (new, resume, reload), read, Snap hint');
 await submit('first');
 const card=p.locator('.singleApproval');
 await card.waitFor();
 assert.equal(await card.locator('button').count(),2);
 assert.match(await card.textContent(),/pytest/);
 assert.match(await p.innerText('.eventTime'),/승인 대기 중/);
 await card.screenshot({path:'dist/agy-approval.png'});
 await p.reload();
 await card.waitFor();
 await card.locator('.allowOnce').click();
 await p.getByText('approved once',{exact:true}).waitFor();
 assert.equal(await card.count(),0);
 assert(!/history must not leak/.test(await p.innerText('#agents')));
 await submit('failure');
 await p.getByText('test failed',{exact:true}).waitFor();
 assert.match(await p.locator('.turn').last().innerText(),/1 failed/);
 await submit('decline');
 await card.waitFor();
 await card.getByText('거부',{exact:true}).click();
 await p.waitForSelector('.deniedNote');
 const last=p.locator('.turn').last();
 await last.screenshot({path:'dist/agy-denied.png'});
 assert(!/failed|account|로그인/.test(await last.innerText()));
 assert.match(await last.innerText(),/권한 거부/);
 await p.click('.deniedNote button');
 assert.match(await p.inputValue('#draft'),/재시도하지/);
 await submit('stop');
 await card.waitFor();
 await p.click('#stopAgent');
 await card.waitFor({state:'detached'});
 await last.getByText('중지 요청으로 실행을 종료했습니다.',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 console.log('PASS one-time ACP approval after reload, session resume, actual failure, decline, recovery draft, stop');
} catch(e) {
 console.log('test fixture UI', (await p.locator('#agents').innerText()).slice(-430));throw e;
} finally {
 await browser.close();service.kill();fs.rmSync(root,{recursive:true,force:true});
}
