import {execFileSync} from 'node:child_process';
const activities=JSON.parse(execFileSync('python',['agy-activity-test.py'],{encoding:'utf8'}));
﻿import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1440,height:900}});
p.setDefaultTimeout(26000);
p.on('pageerror',e=>console.log('ERROR',e.stack?.slice(0,400)));
try{
 await prepareWorkbench(p);
 await p.route('**/api',async r=>{
  if(r.request().postDataJSON()?.op!=='init')return r.continue();
  const json=await (await r.fetch()).json(); json.hosts=['Local'];
  return r.fulfill({json});
 });
 await p.routeWebSocket(mockChat,ws=>{
  let history;
  ws.onMessage(raw=>{
   const r=JSON.parse(raw);
   const send=o=>ws.send(JSON.stringify(o));
   if(r.op==='list')send({list:[],profiles:true});
   if(r.op==='catalog')send({catalog:{models:[],quota:[]},agent:r.agent});
   if(r.op==='send'){
    history={id:'demo',host:r.host,root:r.root,agent:r.agent,running:true,turns:[{id:'one',time:Date.now()-15000,prompt:'Continue',answer:'',images:[],tools:[],activities,changes:[]}]};
    send({selected:history.id});
   }
   if(r.op==='get')send({history});
  });
 });
 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.selectOption('#agent','agy');
 await p.fill('#draft','Continue');
 await p.click('#send');
 const rows=p.locator('.eventList [data-action]');
 await rows.first().waitFor();
 assert.equal(await rows.count(),6);
 assert.equal(await rows.locator('button.eventTarget').count(),5);
 assert.equal(await rows.nth(1).locator('.eventLines').textContent(),'#L12-48');
 assert.equal(await rows.nth(5).locator('.eventLive').textContent(),'Analyzing');
 assert.match(await rows.nth(4).innerText(),/test_config.py/);
 assert.match(await rows.nth(2).innerText(),/ROOT/);
 await rows.nth(3).locator('.eventVerb').click();
 await p.waitForSelector('.eventDiff');
 assert.match(await p.innerText('.eventDiff'),/ROOT = 1/);
 await rows.nth(4).locator('.eventVerb').click();
 await p.mouse.move(0,0);
 const frame=await p.locator('#agents').boundingBox();
 const bottom=await rows.last().boundingBox();
 await p.screenshot({path:'dist/agy-activity.png',clip:{...frame,height:bottom.y+bottom.height-frame.y+24}});
 console.log('PASS Antigravity stream to chat, metadata retained, progress, file links and diffs');
}finally{await b.close()}
