import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1350,height:800}});
const errors=[],logins=[];
const host='demo-ssh',root='/sandbox';
const agent=process.argv.includes('--agy')?'agy':'codex';
const fixture={host,root,agent,id:'busy',title:'Test',running:true};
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
   if(req.agent!=='agy'){send({status:'success'});return;}
   send({url:'https://accounts.google.com/fixture'});
  }
  if(req.op==='code')send({status:logins.length===1?'success':'grantRejected'});
  if(req.op==='stop'||req.op==='send')errors.push(req.op);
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
 await page.waitForSelector('#decision.cliLogin a:visible');
 assert.equal(logins.length,1);
 assert.equal(await page.inputValue('#agent'),agent);
 assert.match(await page.textContent('.loginScope'),/One/);
 await page.fill('#decision input','fake-code-123');
 await page.click('#decisionAccept');
 await page.waitForSelector('#decision .loginStatus[data-state=ok]');
 await page.keyboard.press('Escape');
 await page.waitForSelector('#decision',{state:'detached'});
 assert.equal(await page.inputValue('#agent'),agent);
 assert(await page.isVisible('#turn-fixture'));
 console.log('PASS independent sign-in during a running '+agent+' turn');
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
 await page.keyboard.press('Escape');
 await page.waitForSelector('#decision',{state:'detached'});
 for(const provider of ['claude','codex']){
  await page.click('#accountStrip [data-provider='+provider+']');
  await add(provider);
  await page.waitForSelector('#decision .loginStatus[data-state=ok]');
  const login=logins.at(-1);
  assert.equal(login.agent,provider);
  assert(login.account&&login.host===host);
  assert.equal(await page.inputValue('#agent'),agent);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#decision',{state:'detached'});
  await page.click('#accountStrip [data-provider='+provider+']');
  await page.locator('#accountPanel').getByText('Sign in',{exact:true}).first().click();
  await page.waitForSelector('#decision .loginStatus[data-state=ok]');
  assert.equal(logins.at(-1).agent,provider);
  assert.equal(logins.at(-1).account,undefined);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#decision',{state:'detached'});
 }
 console.log('PASS add and sign in to Claude and Codex during active turn');
 relay({session:{...fixture,running:false},turn:{...turn,answer:'done'}});
 await page.waitForFunction(()=>document.querySelector('#turn-fixture')?.textContent.includes('done'));
 assert.equal(await page.inputValue('#agent'),agent);
 assert.deepEqual(errors,[]);
 console.log('PASS new account sign-in, cancel, duplicate feedback, retry on original profile');
} finally {await browser.close();}
