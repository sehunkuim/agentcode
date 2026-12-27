import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1350,height:800}});
const errors=[],logins=[];
const host='demo-ssh',root='/sandbox';
const fixture={host,root,agent:'codex',id:'busy',title:'Test',running:true};
const turn={id:'fixture',prompt:'work',time:Date.now(),answer:'start',changes:[],activities:{}};
let relay;
try {
 page.setDefaultTimeout(24000);
 page.on('pageerror',err=>errors.push(err.message));
 await prepareWorkbench(page);
 await page.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await page.route('**/out/bots.js',r=>r.fulfill({path:'bots.js'}));
 await page.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op==='init')return r.fulfill({json:{...await (await r.fetch()).json(),hosts:['Local',host],profileChat:true}});
  const result={info:{root,reviewWrite:true},git:{files:[],branches:[]},stat:{type:2,mtime:1,ctime:1,size:0},list:[],cliStatus:{codex:true,claude:true,agy:true}};
  return r.fulfill({json:req.op==='launch'?{error:'Test only'}:{value:result[req.op]||{}}});
 });
 await page.addInitScript(({host,root})=>{sessionStorage.workspace=JSON.stringify({host,root});sessionStorage.chatId='busy';},{host,root});
 await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:\d+\/(?:auth)?$/,ws=>ws.onMessage(data=>{
  const req=JSON.parse(data),send=msg=>ws.send(JSON.stringify(msg));
  if(req.op==='login'){
   logins.push(req);
   send({url:'https://accounts.google.com/fixture'});
  }
  if(req.op==='code')send({status:'grantRejected'});
  if(req.op==='list')send({profiles:true,list:[]});
  if(req.op==='get'){relay=send;send({history:{...fixture,turns:[turn]}});}
  if(req.op==='catalog')send({agent:req.agent,catalog:{models:[],identity:{signedIn:false}}});
  if(req.op==='threads')send({threads:[],agent:req.agent,historyRequest:req.historyRequest});
 }));
 await page.goto('http://127.0.0.1:4173/');
 await page.waitForSelector('#turn-fixture');
 const open=()=>page.click('#accountStrip [data-provider=agy]');
 const add=async name=>{
  await page.click('#addAccount');
  await page.waitForSelector('#decision input',{timeout:3000});
  await page.fill('#decision input',name);
  await page.click('#decisionAccept');
 };
 await open();
 await add('One');
 await page.locator('#accountPanel [role=status]').filter({hasText:'계정을 추가했습니다'}).waitFor();
 await page.locator('.accountCard').filter({hasText:'One'}).getByText('Sign in').click();
 await page.locator('#accountPanel [role=status]').filter({hasText:'진행 중인 요청'}).waitFor();
 assert.equal(await page.inputValue('#agent'),'codex');
 assert.equal(logins.length,0);
 assert(await page.isVisible('#turn-fixture'));
 console.log('PASS add while busy without interrupting the live session');
 relay({session:{...fixture,running:false},turn:{...turn,answer:'done'}});
 await page.waitForFunction(()=>document.querySelector('#turn-fixture').textContent.includes('done'));
 await page.locator('.accountCard').filter({hasText:'One'}).getByText('Sign in').click();
 await page.waitForSelector('#decision.cliLogin a:visible');
 await page.keyboard.press('Escape');
 await page.waitForSelector('#decision',{state:'detached'});
 await open();
 await add('Two');
 await page.waitForSelector('#decision.cliLogin a:visible');
 const saved=await page.evaluate(()=>JSON.parse(localStorage['agentcode.accounts']));
 assert.equal(saved.length,2);
 assert.deepEqual(logins.map(r=>r.account),saved.map(r=>r.id));
 assert(logins.every(r=>r.agent==='agy'&&r.host===host));
 await page.keyboard.press('Escape');
 await page.waitForSelector('#decision',{state:'detached'});
 await open();
 await add('Two');
 await page.locator('#accountPanel [role=status]').filter({hasText:'이미'}).waitFor();
 await page.locator('.accountCard').filter({hasText:'Two'}).getByText('Sign in').click();
 await page.waitForSelector('#decision.cliLogin a:visible');
 assert.equal(logins.length,3);
 assert.equal(logins.at(-1).account,saved[1].id);
 await page.fill('#decision input','fake-code-123');
 await page.click('#decisionAccept');
 await page.locator('#decision .loginStatus[data-state=error]').waitFor();
 await page.getByRole('button',{name:'다시 시도'}).click();
 await page.waitForSelector('#decision.cliLogin a:visible');
 assert.equal(logins.length,4);
 assert.equal(logins.at(-1).account,saved[1].id);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage['agentcode.accounts']).length),2);
 assert.deepEqual(errors,[]);
 console.log('PASS new account sign-in, cancel, duplicate feedback, retry on original profile');
} finally {await browser.close();}
