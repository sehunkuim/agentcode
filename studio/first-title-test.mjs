// Older live hosts may still return the first user prompt in a cached chat.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1580,height:930}});
p.setDefaultTimeout(45000);
const w={host:'fixture',root:'/sandbox'}, ref='codex-thread',time=Date.now();
const provider=process.argv[2]||'codex';
const session={...w,id:'cached',ref,title:'안녕',nativeTitle:'안녕',agent:provider,time};
const turn={id:'turn',time,answer:'Done',prompt:'안녕',changes:[],tools:[]};
let title='CLI pipeline assessment',unexpected=0,deliver,reads=0;
session.running=true;
try{
 await prepareWorkbench(p);
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.addInitScript(w=>{if(window===top){sessionStorage.workspace=JSON.stringify(w);sessionStorage.chatId='cached';localStorage.width='760';}},w);
 await p.route('**/api',async r=>{
  const op=r.request().postDataJSON();
  if(op.op==='init')return r.fulfill({json:{...await(await r.fetch()).json(),hosts:['Local','fixture'],profileChat:true}});
  return r.fulfill({json:{value:({info:w,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[op.op]||{})}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(message=>{
  const r=JSON.parse(message),send=obj=>ws.send(JSON.stringify(obj));
  if(r.op==='list')send({list:provider==='agy'?[session,
   {...session,id:'peer',ref:'peer-ref',title:'Earlier prompt',nativeTitle:undefined,running:false},
   {...session,id:'foreign',root:'/another',ref:'foreign-ref',title:'Another folder',nativeTitle:undefined,running:false}]:[session]});
  if(r.op==='get'){deliver=send;send({history:{...session,turns:[turn]}});}
  if(r.op==='title'){
   assert.equal(r.ref,ref);assert.equal(r.agent,provider);
   send({ref,nativeTitle:!session.running&&++reads>=2?title:'',
    nativeTitles:provider==='agy'?{'peer-ref':'같은 폴더의 제목','foreign-ref':'Wrong workspace'}:undefined});
  }
  if(r.op==='threads'){
   const named=!session.running&&r.agent===provider&&reads>=2;
   send({agent:r.agent,historyRequest:r.historyRequest,
    threads:r.agent===provider?[{id:ref,time:time/1000,named,title:named?title:session.title}]:[]});
  }
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='send')unexpected++;
 }));
 await p.goto('http://127.0.0.1:4173/');
 const label=async()=>p.waitForFunction(t=>document.getElementById('place')?.textContent.includes(t),title);
 await p.waitForSelector('#turn-turn');
 assert.equal(await p.textContent('#place'),'가벼운 인사');
 session.running=false;
 deliver({session,turn});
 await label();
 assert.equal(reads,2);
 console.log('PASS late CLI title arrived after first answer without opening history');
 assert.equal(await p.inputValue('#mode'),'full');
 await p.waitForSelector('#turn-turn');
 assert.equal(await p.locator('#turn-turn .question').textContent(),turn.prompt);
 if(provider!=='agy'){
 title='Renamed in CLI';
 await p.fill('#draft','/resume');await p.press('#draft','Enter');
 await p.locator('.historyRow').filter({hasText:title}).waitFor();
 assert.equal(await p.locator('.historyRow').count(),1);
 await p.locator('.historyRow').filter({hasText:title}).click();
 await label();
 await p.reload();await label();
 assert.equal(unexpected,0);
 console.log(provider,'PASS /resume title after import, CLI rename, dedup and reload, original prompt intact, no real send');
 }
 if(provider==='agy'){
  await p.fill('#draft','/resume');await p.press('#draft','Enter');
  await p.locator('.historyRow').filter({hasText:'같은 폴더의 제목'}).waitFor();
  assert.equal(await p.locator('.historyRow').filter({hasText:'Wrong workspace'}).count(),0);
  await p.keyboard.press('Escape');
  console.log('PASS Antigravity background title sync and workspace isolation');
 }
 await p.waitForSelector('#turn-turn');
 const next={...turn,id:'turn2',prompt:'다음 단계',time:time+1000};
 title='두 번째 대화 정리';
 session.running=true;
 deliver({session,turn:next});
 await p.waitForSelector('#turn-turn2');
 session.running=false;
 deliver({session,turn:next});
 await label();
 const rename=async()=>{
  await p.fill('#draft','/rename');await p.press('#draft','Enter');
  await p.waitForSelector('#decision input');
 };
 await rename();
 assert.equal(await p.inputValue('#decision input'),title);
 await p.fill('#decision input','직접 정한 이름');
 await p.click('#decisionAccept');
 await p.waitForFunction(()=>document.querySelector('#place').textContent==='직접 정한 이름');
 title='새로운 CLI 제목';
 session.nativeTitle=title;
 deliver({session,turn:{...next,id:'turn3',prompt:'확인'}});
 await p.waitForSelector('#turn-turn3');
 assert.equal(await p.textContent('#place'),'직접 정한 이름');
 await rename();await p.click('#decisionReset');
 await label();
 assert.equal(await p.locator('#turn-turn .question').textContent(),turn.prompt);
 console.log(provider,'PASS greeting, second turn rename, manual override/reset and native live update');
 assert.equal(unexpected,0);
}finally{await browser.close()}
