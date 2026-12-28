import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1720,height:960}});
const host='fixture',root='/workspace',account='00000000-0000-4000-8000-000000000001';
const rows=[...Array.from({length:17},(_,i)=>({host,root,id:'s'+i,agent:i<12?'agy':i<15?'codex':'claude',time:Date.now(),title:'Default session '+i})),{host,root,id:'custom',agent:'agy',account,title:'Other profile',time:Date.now()}];
const errors=[];
try{
 await prepareWorkbench(p);p.setDefaultTimeout(18000);
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/api',async r=>{
  const op=r.request().postDataJSON();
  if(op.op==='init')return r.fulfill({json:{...await(await r.fetch()).json(),hosts:['Local',host],profileChat:undefined}});
  return r.fulfill({json:{value:({info:{root,reviewWrite:true},git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[op.op]||{})}});
 });
 await p.addInitScript(({host,root,account})=>{
  sessionStorage.workspace=JSON.stringify({host,root});
  localStorage['agentcode.accounts']=JSON.stringify([{id:account,host,agent:'agy',name:'Profile B'}]);
  localStorage[JSON.stringify(['activeProfile',host,'agy',root])]=account;
  for(const side of ['','secondary:'])localStorage['agentcode.'+JSON.stringify(['agent',host,root,'',side])]='agy';
 },{host,root,account});
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list'||r.op==='get'){
   const scoped=rows.filter(s=>s.account===r.account&&ws.url().includes(r.account?':4180/':':4177/'));
   if(r.op==='list')return send({list:[...scoped,{...scoped[0],root:'/elsewhere',id:'other',title:'Outside'}]});
   const row=scoped.find(s=>s.id===r.id);if(!row)throw Error('Wrong session route');
   send({history:{...row,turns:[{id:'turn',prompt:'test',answer:'Loaded '+row.id,changes:[],time:Date.now()}]}});
  }
  if(r.op==='threads')send({threads:[],historyRequest:r.historyRequest,agent:r.agent});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.click('#splitChat');const right=p.frameLocator('#secondChat');
 await right.locator('#welcome').waitFor();
 for(const [pane,query] of [[p,'Default session'],[right,'Other profile']]){
  await pane.locator('#history').click();
  await pane.locator('.historySearch input').fill('Profile B');
  await pane.locator('.historyRow').filter({hasText:'Other profile'}).waitFor();
  await pane.locator('.historySearch input').fill(query);
  const row=pane.locator('.historyRow').first();await row.waitFor();
  assert.equal(await pane.locator('.historyRow').count(),pane===p?17:1);
  await row.click();await pane.locator('.turn .body').waitFor();
 }
 assert.match(await p.innerText('#messages'),/Loaded s/);
 assert.match(await right.locator('#messages').innerText(),/Loaded custom/);
 assert.deepEqual(errors,[]);
 console.log('PASS split profile search and account-specific opening in each direction');
}finally{await browser.close()}
