// Exercise VS Code's own panel and split paths, without spawning any user processes.
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1500,height:960}});
const host='alpha',root='/workspace',launches=[],errors=[],sockets=[];
page.setDefaultTimeout(20000);
const server=new WebSocketServer({host:'127.0.0.1',port:0});
await once(server,'listening');
server.on('connection',ws=>{sockets.push(ws);ws.send('ready> ');});
try{
 await prepareWorkbench(page);
 await page.route('**/client.js',r=>r.fulfill({contentType:'text/javascript',body:readFileSync('client.js','utf8').replace("const owner=shellBridge();","const owner='http://127.0.0.1:"+server.address().port+"';")}));
 await page.addInitScript(w=>{sessionStorage.workspace=JSON.stringify(w);},{host,root});
 const fail=t=>{if(/No terminal backend|No terminal profile provider|Could not create terminal|failed to launch|No pty host/i.test(t)){errors.push(t);console.log(t.slice(0,450))}};
 page.on('console',m=>fail(m.text()));page.on('pageerror',e=>fail(e.message));
 await page.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op==='init')return r.fulfill({json:{...await(await r.fetch()).json(),hosts:['Local',host],profileChat:true}});
  if(req.op==='launch'){launches.push(req);return r.fulfill({json:{id:'fixture-'+launches.length}})}
  if(req.path&&req.path!=='/')return r.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[req.op]||{};
  return r.fulfill({json:{value}});
 });
 await page.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);if(r.op==='list')ws.send('{"list":[]}');
  if(r.op==='threads')ws.send(JSON.stringify({historyRequest:r.historyRequest,agent:r.agent,threads:[]}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:[]}}));
 }));

 const cmd=id=>page.evaluate(id=>window.commands.executeCommand(id),id);
 const verify=async (count,stage)=>{
  for(let i=0;i<75&&sockets.length<count;i++)await page.waitForTimeout(160);
  await page.waitForTimeout(550);
  for(const note of await page.locator('.notification-list-item-message').allTextContents())fail(note);
  console.log(stage,'launches',launches.length,'connected',sockets.length,'errors',errors.length);
  assert.equal(sockets.length,count);
  assert.equal(launches.length,count);
  assert(launches.every(r=>r.host===host&&r.root===root&&r.agent==='shell'));
 };
 await page.goto('http://127.0.0.1:4173/');
 await page.waitForSelector('#welcome');
 assert.equal(await page.evaluate(()=>window.agentcodeVirtualSsh),true);
 await verify(1,'startup');
 await cmd('workbench.action.terminal.new');
 await verify(2,'new');
 await cmd('workbench.action.terminal.split');
 await verify(3,'split');
 await cmd('workbench.action.terminal.focus');
 await verify(3,'focus');
 await page.reload();await page.waitForSelector('#welcome');await verify(4,'restored panel');
 await page.reload();await page.waitForSelector('#welcome');await verify(5,'second restore');
 await cmd('workbench.action.terminal.killAll');
 await page.waitForTimeout(400);
 await cmd('workbench.action.terminal.focus');
 await verify(6,'reopen');
 assert.deepEqual(errors,[]);
 console.log('PASS virtual SSH terminal startup, new, split and focus');
}finally{await browser.close();for(const ws of sockets)ws.terminate();server.close()}
