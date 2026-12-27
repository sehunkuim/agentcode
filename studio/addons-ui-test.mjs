import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1460,height:895}});
p.setDefaultTimeout(27000);
const errors=[],requests=[];
const workspace={host:'alpha',root:'/sandbox'};
try{
 await prepareWorkbench(p);
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(workspace=>{sessionStorage.workspace=JSON.stringify(workspace);},workspace);
 await p.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op==='init')return r.fulfill({json:{...await (await r.fetch()).json(),hosts:['Local','alpha'],profileChat:true}});
  const result={info:{root:workspace.root,reviewWrite:true},git:{files:[],branches:[]},stat:{type:2,mtime:1,ctime:1,size:0},list:[],cliStatus:{codex:true,claude:true,agy:true}};
  return r.fulfill({json:req.op==='launch'?{error:'Test only'}:{value:result[req.op]||{}}});
 });
 const available=Array.from({length:7545},(_,i)=>({name:'tool-'+i,source:'fixture',description:'Sample plugin'}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='threads')send({agent:r.agent,threads:[],historyRequest:r.historyRequest});
  if(r.op==='addons'){
   requests.push(r);
   const {kind,action,name}=r.addon;
   const installed=[{name:'Existing',enabled:true}];
   if(action!=='list')installed.push({name,enabled:true});
   send({addons:{installed,available:kind==='plugins'?available:[]}});
  }
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 async function open(cmd){
  await p.fill('#draft',cmd);await p.press('#draft','Enter');
  await p.waitForSelector('.addonManager[aria-busy=false]');
 }
 for(const agent of ['codex','claude','agy']){
  await p.locator('#agent').selectOption(agent,{force:true});
  await open('/plugins');
  assert.equal(await p.locator('#inventory .installAddon').count(),40);
  assert.equal(await p.inputValue('#inventoryFilter'),'');
  assert.match(await p.innerText('#inventory'),/Existing/);
  assert.equal(requests.at(-1).agent,agent);
  assert.equal(requests.at(-1).host,workspace.host);
  await p.fill('#inventoryFilter','tool-7544');
  await p.click('.installAddon');await p.click('#decisionAccept');
  await p.waitForSelector('.addonManager[aria-busy=false]');
  assert.equal(requests.at(-1).addon.source,'fixture');assert.equal(requests.at(-1).addon.action,'install');
  assert.equal(requests.at(-1).addon.name,'tool-7544');
  await p.click('#dismiss');
 }
 await open('/mcp');
 assert(await p.locator('#inventory .installAddon').count()>=4);
 await p.locator('#inventory .installAddon').first().click();await p.click('#decisionAccept');
 await p.waitForSelector('.addonManager[aria-busy=false]');
 assert.equal(requests.at(-1).addon.transport,'http');
 await p.click('#addonAdd');
 await p.fill('#addonName','sample');
 await p.fill('#addonUrl','file:///not-a-service');
 await p.click('#addonApply');await p.waitForSelector('.addonStatus.error');
 await p.selectOption('#addonTransport','stdio');
 await p.fill('#addonCommand','demo');
 await p.fill('#addonArgs','--name\nhello world');
 await p.click('#addonApply');await p.click('#decisionAccept');await p.waitForSelector('.addonManager[aria-busy=false]');
 assert.deepEqual(requests.at(-1).addon.args,['--name','hello world']);
 assert.equal(requests.at(-1).agent,'agy');
 assert.deepEqual(errors,[]);
 console.log('PASS three providers, 7545 entries without search, filters, install, HTTP and stdio MCP, invalid URL');
}catch(e){
 console.log(errors,requests.map(x=>x.agent+' '+x.addon.action), (await p.locator('#popup').textContent().catch(()=>'')).slice(0,200));
 await p.screenshot({path:'dist/addons-test.png'});throw e;
}finally{await browser.close();}
