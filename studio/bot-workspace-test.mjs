import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,activeWorkspace,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1540,height:980}});
p.setDefaultTimeout(30000);
const managed=process.argv.includes('--managed'),homeBots=new Map();
const sent=[],history=new Map();
const local={name:'Atlas',host:'Local',root:'C:/Workspace/studio',agent:'codex',role:'프론트엔드 리뷰어',instructions:'컴포넌트의 접근성과 키보드 동작을 검토합니다.'};
const ssh={name:'Orbit',host:'atlas',root:'/home/demo/research',agent:'claude',role:'머신러닝 엔지니어',instructions:'학습 로그를 비교하고 성능 저하 원인을 정리합니다.'};
const ordinary={...ssh},mode=managed?'managed':'shared';
const sourceFiles=['client.js','style.css','out/bots.js','out/workspace-switch.js'];
try{
 await prepareWorkbench(p);
 await p.addLocatorHandler(p.locator('body:not(:has(dialog[open])) .monaco-dialog-box:visible').first(), async box=>{
  console.log('Mock dialog', (await box.innerText()).slice(0,120));
  await p.keyboard.press('Escape');
 },{noWaitAfter:true});
 p.on('pageerror',e=>console.log('ERROR',e.message.slice(0,150)));
 for(const path of sourceFiles)await p.route('**/'+path,r=>r.fulfill({path:path.replace('out/','')}));
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){
   const json=await (await route.fetch()).json();
   local.root=json.root;
   return route.fulfill({json:{...json,root:local.root,hosts:[local.host,ssh.host],profileChat:true}});
  }
  if(r.op==='botBase')return route.fulfill({json:{value:{root:r.host===ssh.host?'/agcode':'C:/Users/demo/agcode'}}});
  if(managed&&r.op==='botCreate'){
   assert.equal(r.host,ssh.host);
   assert.equal(r.root,'/agcode');
   homeBots.set(r.bot,r);
   ssh.root=r.root+'/'+r.name+'-'+r.bot.slice(0,8);
   return route.fulfill({json:{value:{root:ssh.root}}});
  }
  if(managed&&r.op==='botContext'){
   assert.equal(r.root,ssh.root);
   const row=homeBots.get(r.bot);
   return route.fulfill({json:{value:{soul:row.role+' '+row.instructions,memory:'disk-memory'}}});
  }
  if(r.op==='launch')return route.fulfill({json:{error:'Terminal disabled for fixture'}});
  if(r.path?.startsWith('/.'))return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const root=r.root==='~'||!r.root?(r.host===ssh.host?ordinary.root:local.root):r.root;
  const value={info:r.capabilities?{root,reviewWrite:true}:root,cliStatus:{codex:true,claude:true},
   git:{files:[],branches:['main'],branch:'main'},list:r.preview?{root,entries:[]}:[['train.py',1],['README.md',1]],
   stat:{type:r.path?.includes('.')?1:2,mtime:1,ctime:1,size:0},read:'',syntax:[]}[r.op]??{};
  return route.fulfill({json:{value}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({profiles:true,list:[]});
  if(r.op==='threads')send({threads:[],agent:r.agent,historyRequest:r.historyRequest});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[],quota:[]}});
  if(r.op==='send'){
   sent.push(r);
   const id='fixture-'+(r.bot||'ordinary');
   history.set(id,{id,host:r.host,root:r.root,agent:r.agent,bot:r.bot,time:Date.now(),turns:[{
    id:'turn'+sent.length,prompt:r.text,answer:r.host==='Local'?'컴포넌트 접근성 검토를 시작합니다.':'연구 폴더에서 학습 로그를 확인하겠습니다.',tools:[],changes:[],images:[],time:Date.now()
   }]});
   send({selected:id});
  }
  if(r.op==='get')send({history:history.get(r.id)||null});
 }));
 await p.addInitScript(w=>{
  if(window===top){
   localStorage.width='476';
   localStorage['lastFolder:'+w.host]=w.root;
   localStorage.folders=JSON.stringify([{host:w.host,root:w.root}]);
  }
 },ordinary);
 await p.route('http://127.0.0.1:4182/**',r=>r.abort());
 await p.route('http://127.0.0.1:4176/**',r=>r.abort());
 async function front(host,botName){
  await p.waitForFunction(({host,botName})=>{
   const frame=document.querySelector('iframe.workspaceFrame.front');
   const doc=frame?.contentDocument||document;
   const selected=doc.querySelector('#botList [data-bot][data-active=true]');
   return document.body.dataset.workspaceHost===host && (botName?selected?.textContent.includes(botName):!selected&&!!doc.querySelector('#hostList [aria-current]'));
  },{host,botName});
  return activeWorkspace(p,host);
 }
 async function verifyLast(){
  const state=await p.evaluate(()=>({last:localStorage['lastFolder:atlas'],workspace:JSON.parse(sessionStorage.workspace),folders:JSON.parse(localStorage.folders)}));
  assert.equal(state.last,ordinary.root);
  assert.deepEqual(state.workspace,{host:ordinary.host,root:ordinary.root});
  assert.deepEqual(state.folders.filter(w=>w.host===ordinary.host),[state.workspace]);
 }

 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 async function create(view,bot){
  console.log('creating',bot.host);await view.click('#addBot');
  await view.fill('#botName',bot.name);
  await view.selectOption('#botHost',bot.host);
  if(managed&&bot===ssh)await view.waitForFunction(()=>document.getElementById('botRoot').value==='/agcode'&&!document.getElementById('saveBot').disabled);
  else await view.fill('#botRoot',bot.root);
  await view.selectOption('#botAgent',bot.agent);
  await view.fill('#botRole',bot.role);
  await view.fill('#botInstructions',bot.instructions);
  if(bot===ssh)await view.locator('#popup').screenshot({path:'dist/bot-create-'+mode+'.png'});
  await view.click('#saveBot');console.log('saving',bot.host);
  const f=await front(bot.host,bot.name);
  await f.locator('#botList [data-bot][data-active=true]').filter({hasText:bot.name}).waitFor();
  return f;
 }
 async function ask(f,bot,prompt){
  await f.fill('#draft',prompt);
  await f.click('#send');
  await f.locator('.turn .body').waitFor();
  const packet=sent.at(-1);
  assert(packet.bot);
  if(managed&&bot===ssh)assert(packet.botContext.includes('disk-memory'));
  for(const name of ['agent','host','root'])assert.equal(packet[name],bot[name]);
  assert.equal(packet.text,prompt);
  assert(packet.botContext.includes(bot.role));
  assert(packet.botContext.includes(bot.instructions));
  assert(!packet.botContext.includes((bot===ssh?local:ssh).role));
 }
 const localBot=await create(p,local);
 await localBot.click('#hostList [data-host=atlas]');
 const normal=await front(ssh.host);
 await normal.fill('#draft','일반 작업');
 await normal.click('#send');
 await normal.locator('.turn .body').waitFor();
 assert(!sent[0].bot&&!sent[0].botContext);
 assert.equal(sent[0].root,ordinary.root);
 await normal.fill('#draft','일반 채팅 초안');
 await verifyLast();
 const remote=await create(normal,ssh);
 assert.notEqual(remote,normal);
 await verifyLast();
 assert.equal(managed,ssh.root!==ordinary.root);
 assert.equal(homeBots.size,managed?1:0);
 assert.equal(await remote.inputValue('#draft'),'');
 assert.equal(await remote.locator('.turn').count(),0);
 await ask(remote,ssh,'어제와 오늘 학습 결과를 비교해 줘.');
 await remote.fill('#draft','봇 미전송 초안');
 await p.screenshot({path:'dist/bot-active-'+mode+'.png'});
 await remote.click('#hostList [data-host=atlas]');
 const resumed=await front(ssh.host);
 assert.equal(resumed,normal);
 await verifyLast();
 assert.equal(await resumed.inputValue('#draft'),'일반 채팅 초안');
 assert.equal(await resumed.locator('.turn .question').textContent(),'일반 작업');
 assert(!await resumed.locator('#agent').isDisabled());
 await resumed.locator('#botList [data-bot]').filter({hasText:ssh.name}).click();
 const again=await front(ssh.host,ssh.name);
 assert.equal(again,remote);
 assert.equal(await again.inputValue('#draft'),'봇 미전송 초안');
 assert.equal(await again.locator('.turn .question').textContent(),'어제와 오늘 학습 결과를 비교해 줘.');
 await verifyLast();
 await again.locator('#botList [data-bot]').filter({hasText:local.name}).click();
 const home=await front(local.host,local.name);
 assert.equal(home,localBot);
 await ask(home,local,'화면 접근성을 검토해 줘.');
 assert.equal(sent.length,3);
 assert.notEqual(sent[1].bot,sent[2].bot);
 console.log('PASS',mode,'isolated Local and SSH bot, lastFolder, ordinary session, both drafts, resident identity, context');
}finally{await browser.close()}
