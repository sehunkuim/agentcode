import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1480,height:930}});
page.setDefaultTimeout(18000);
try{
 await prepareWorkbench(page);
 const errors=[],sends=[];
 let primary,secondary;
 const second={...sessionDefaults(),id:'two',agent:'claude',running:true};
 function sessionDefaults(){return {host:'alpha',root:'/sandbox',time:Date.now()}}
 page.on('pageerror',err=>errors.push(err.message));
 const server={host:'alpha',root:'/sandbox'},session={...server,time:Date.now(),id:'shown',title:'Codex',agent:'codex',ref:'fixture',running:false};
 await page.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init')return route.fulfill({json:{...await (await route.fetch()).json(),hosts:['Local','alpha','beta','gamma'],profileChat:true}});
  if(!['alpha','beta','gamma'].includes(r.host))return route.continue();
  const value={info:{root:server.root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 await page.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[session]});
  if(r.op==='threads')send({threads:[],agent:r.agent,historyRequest:r.historyRequest});
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
  if(r.op==='get'&&r.id==='shown'){
   primary=send;
   send({history:{...session,turns:[{id:'h0',time:session.time,prompt:'restore me',answer:'',error:'thread sample already has an active writer',changes:[],activities:{}}]}});
  }
  if(r.op==='get'&&r.id==='two')send({history:{...second,turns:[{id:'h2',prompt:'second',answer:'',time:second.time,changes:[],activities:{}}]}});
  if(r.op==='send'){sends.push(r);secondary=send;send({selected:'two'});}
 }));
 await page.addInitScript(server=>{
  sessionStorage.workspace=JSON.stringify(server);
  sessionStorage.chatId='shown';
  localStorage['agentcode.bots']=JSON.stringify([{id:'pilot',name:'Pilot',host:'beta',root:'/sandbox/bot',agent:'codex'}]);
 },server);
 const row=n=>page.locator('#hostList [data-host="'+n+'"]');
 const order=async names=>assert.deepEqual(await page.locator('#hostList button').evaluateAll(rows=>rows.map(x=>x.dataset.host||'+')),['+','Local',...names]);
 await page.goto('http://127.0.0.1:4173/');
 await page.waitForSelector('#turn-h0');
 await page.locator('#turn-h0 .deniedNote button').click();
 assert.equal(await page.locator('#draft').inputValue(),'restore me');
 await page.waitForFunction(()=>document.body.dataset.preloaded==='true',null,{timeout:90000});
 await row('gamma').dragTo(row('alpha'));
 await order(['gamma','alpha','beta']);
 await row('beta').press('Alt+ArrowUp');
 await order(['gamma','beta','alpha']);
 assert.equal(await page.locator('#draft').inputValue(),'restore me');
 assert.equal(await page.locator('#hostList [aria-current=location]').getAttribute('data-host'),'alpha');
 await page.reload();
 await page.waitForSelector('#turn-h0');
 await order(['gamma','beta','alpha']);
 assert.deepEqual(sends,[]);
 assert.deepEqual(errors,[]);
 console.log('PASS real workbench rail drag/keyboard/reload, active SSH and draft stay put, blocked writer restoration without sending');
 const activity=(send,s,id,running)=>send({session:{...s,running},turn:{id,prompt:id,time:s.time,answer:running?'Working':'Done',changes:[],activities:{}}});
 const badge=host=>row(host).evaluate(el=>{
  const {animationName,clipPath,width,height,backgroundColor}=getComputedStyle(el,'::after');
  return {animationName,clipPath,width,height,backgroundColor,animations:el.getAnimations({subtree:true}).length};
 });
 activity(primary,session,'h1',true);
 await page.locator('#hostList [data-host=alpha][data-running=true]').waitFor();
 const running=await badge('alpha');
 assert.equal(running.animationName,'none');
 assert.equal(running.animations,0);
 assert.equal(running.width,'7px');
 assert.equal(running.height,'8px');
 assert.match(running.clipPath,/polygon/);
 assert.equal((await badge('beta')).clipPath,'none');
 await page.locator('#hostList').screenshot({path:'dist/ssh-running.png'});
 await row('beta').click({button:'right'});
 await page.click('#removeHost');
 await row('beta').waitFor({state:'detached'});
 assert.equal(await page.locator('#botList [data-bot=pilot]').getAttribute('data-unavailable'),'false');
 assert.equal((await badge('alpha')).clipPath,running.clipPath);
 await page.click('#restoreHiddenHost');
 await order(['gamma','beta','alpha']);
 console.log('PASS hiding an SSH icon preserves independent bots and running state');
 await page.click('#splitChat');
 const pane=page.frameLocator('#secondChat');
 await pane.locator('#draft').fill('second');
 await pane.locator('#send').click();
 await page.waitForFunction(()=>document.querySelector('[data-host=alpha]').title.includes('2개'));
 await page.click('#closeChat');
 activity(primary,session,'h1',false);
 await page.locator('#hostList [data-host=alpha][data-unread=true][data-running=true]').waitFor();
 await page.locator('#toggleTargets').click();
 await page.locator('#hostList').screenshot({path:'dist/ssh-running-compact.png'});
 const compact=await badge('alpha');
 assert.equal(compact.width,'6px');
 assert.equal(compact.height,'7px');
 assert.equal(compact.animations,0);
 assert.match(compact.clipPath,/polygon/);
 assert.equal(compact.backgroundColor,'rgb(255, 211, 77)');
 assert.notEqual(running.backgroundColor,compact.backgroundColor);
 activity(secondary,second,'h2',false);
 await page.locator('#hostList [data-host=alpha][data-running=false]').waitFor();
 assert.equal((await badge('alpha')).clipPath,'none');
 assert.equal((await badge('alpha')).backgroundColor,'rgb(255, 211, 77)');
 assert.equal(await row('alpha').getAttribute('data-unread'),'true');
 assert.deepEqual(errors,[]);
 console.log('PASS static SSH activity badge, two agents, combined unread state, final completion');
}finally{await browser.close()}
