import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1650,height:900}});
const time=Date.now(),root='/sandbox';
const row={root,host:'alpha',agent:'codex',title:'Stored remote',id:'stored',time};
const requests=[];
let stalled=false;
const legacy=process.argv.includes('--legacy');
try {
 await prepareWorkbench(p);p.setDefaultTimeout(8500);
 p.on('pageerror',e=>console.error(e.message.slice(0,150)));
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/out/bots.js',r=>r.fulfill({path:'bots.js'}));
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local','alpha','beta'],profileChat:legacy?undefined:true}})}
  if(!['alpha','beta'].includes(r.host))return route.continue();
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=packet=>ws.send(JSON.stringify(packet));
  requests.push(r);
  if(stalled&&r.op==='list')return;
  if(stalled&&r.op==='threads')return send({historyRequest:r.historyRequest,warning:'Offline'});
  if(r.op==='list')send({list:[row]});
  if(r.op==='threads')send({historyRequest:legacy?undefined:r.historyRequest,agent:r.agent,threads:r.agent==='claude'?[{id:'native',title:'SSH CLI '+r.host,time:time/1000}]:[]});
  if(r.op==='read')send({selected:r.ref==='previous'?'restored':'imported',historyRequest:legacy?undefined:r.historyRequest});
  if(r.op==='get'){
   if(r.id==='expired')return send({requestedId:r.id,history:null});
   send({requestedId:'stale',history:null});
   send({requestedId:r.id,history:{...row,host:r.host,id:r.id,agent:r.id==='stored'?'codex':'claude',turns:[{id:'turn',prompt:'Question',answer:'Answer '+r.id,time,tools:[],changes:[],images:[]}]}});
  }
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
 }));

 await p.route('**/out/chat-layout.js',r=>r.fulfill({path:'chat-layout.js'}));
 await p.addInitScript(root=>{sessionStorage.workspace=JSON.stringify({host:'alpha',root});},root);
 await p.route('**/style.css',r=>r.fulfill({path:'style.css'}));
 await p.goto('http://127.0.0.1:4173/');
 await p.waitForFunction(()=>!!document.getElementById('history')?.onclick);await p.locator('#history').click();
 await p.locator('.historyRow').filter({hasText:'SSH CLI alpha'}).waitFor();
 await p.click('#dismiss');
 stalled=true;
 await p.click('#splitChat');
 const right=p.frameLocator('#secondChat');
 await right.locator('#welcome').waitFor();
 for(const [i,pane] of [p,right].entries()){
  if(i)await pane.locator('#history').click();
  else {await pane.locator('#draft').fill('/resume');await pane.locator('#draft').press('Enter');}
  const box=await p.locator('#popup[open]').boundingBox();
  assert(box&&Math.abs(box.x+box.width/2-825)<2&&Math.abs(box.y+box.height/2-450)<2);
  assert.equal(await right.locator('#popup[open]').count(),0);
  await p.locator('.historySearch input').fill('Stored');
  await p.locator('.historyRow').filter({hasText:'Stored remote'}).waitFor();
  await p.locator('.historySearch input').fill('SSH CLI');
  await p.locator('.historyRow').filter({hasText:'SSH CLI alpha'}).waitFor();
  await p.locator('.historySearch input').fill(i?'SSH CLI':'Stored');
  stalled=false;
  await p.locator('.historyRow').first().click();
  await pane.locator('.turn .body').filter({hasText:i?'Answer imported':'Answer stored'}).waitFor();
  stalled=true;console.log('PASS history',i);
 }
 await p.fill('#draft','left draft');
 await right.locator('#draft').fill('right draft');
 await p.click('#closeChat');
 assert(!await p.locator('#agents').isVisible());
 assert(await right.locator('#draft').isVisible());
 assert.equal(await right.locator('#draft').inputValue(),'right draft');
 await right.locator('#splitChat').click();
 assert.equal(await p.inputValue('#draft'),'left draft');
 await right.locator('#closeChat').click();
 assert(await p.locator('#agents').isVisible());
 assert(!await p.locator('#secondChat').isVisible());
 await p.click('#splitChat');
 assert.equal(await right.locator('#draft').inputValue(),'right draft');
 await p.click('#closeChat');
 stalled=false;
 await p.reload();
 await right.locator('#splitChat').waitFor();
 assert(!await p.locator('#agents').isVisible());
 await right.locator('#splitChat').click();
 await p.locator('#draft').waitFor();
 console.log('PASS independent close, drafts, re-split and reload');
}catch(e){
 console.log(requests.map(x=>[x.op,x.agent,x.host]).slice(-14));
 for(const frame of p.frames())if(frame===p.mainFrame()||frame.url().includes('chat-pane')) console.log((await frame.locator('#popup').innerText({timeout:400}).catch(()=>'' )).slice(0,350));
 throw e;
}finally{await browser.close()}
