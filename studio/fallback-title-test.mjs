// No SSH or CLI calls. Simulate unnamed headless sessions in the actual workbench.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1620,height:910}});
p.setDefaultTimeout(12000);
const workspace={host:'demo',root:'/sandbox'};
const samples=[
 ['인공지능이란 무엇일까','개념에 대해 설명합니다.','인공지능의 의미'],
 ['데이터 경로 확인할까','경로를 확인했습니다.','데이터 경로 확인'],
 ['이거 분석해줘','## 학습 파이프라인 성능\n\n학습 속도를 분석했습니다.','학습 파이프라인 성능'],
 ['12 * 3 = 몇이야','36입니다.','산술 계산 · 12 * 3'],
 ['unidentified','어떤 내용을 확인할까요?','요청 내용 확인'],
 ['이 파일 검토해줘','제시하신 `demo.py` 파일을 검토했습니다.','demo.py · 검토']
];
const errors=[],seen=[],time=Date.now();
const rows=samples.map(([prompt],i)=>({...workspace,id:'id'+i,ref:'ref'+i,agent:'codex',title:prompt.slice(0,54),nativeTitle:prompt,time:time-i}));
let index=0,deliver,historyOnly=false;
try{
 await p.routeWebSocket(/.*/,ws=>ws.close());
 await p.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.origin==='http://127.0.0.1:4173'&&r.request().method()==='GET'&&
     (u.pathname==='/'||u.pathname.startsWith('/out/')||u.pathname.startsWith('/extensions/')||/\.(css|mjs|js|png|svg|json|woff2?)$/.test(u.pathname)))return r.continue();
  return r.abort();
 });
 await prepareWorkbench(p);
 p.on('pageerror',e=>errors.push(e.message));
 for(const file of ['client.js','style.css'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 await p.route('**/api',async r=>{
  const data=r.request().postDataJSON();
  if(data.op==='init'){
   const json=await(await r.fetch({url:'http://127.0.0.1:4173/api',method:'POST',postData:{op:'init'}})).json();
   return r.fulfill({json:{...json,hosts:['Local','demo'],profileChat:true}});
  }
  return r.fulfill({json:{value:({info:workspace,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[data.op]||{})}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:rows});
  if(r.op==='catalog')send({agent:r.agent,catalogRequest:r.catalogRequest,catalog:{models:[]}});
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='title')send({ref:r.ref,nativeTitle:''});
  if(r.op==='send')errors.push('unexpected send');
  if(r.op==='get'){
   const s=rows.find(row=>row.id===r.id);
   if(!s||r.observeOnly)return;
   const i=rows.indexOf(s);
   const turn={id:'t'+i,prompt:samples[i][0],answer:'',time,changes:[],tools:[]};
   deliver=()=>send({session:{...s,running:false},turn:{...turn,answer:samples[i][1]}});
   send({history:{...s,running:!historyOnly,turns:[turn]}});
  }
 }));
 await p.addInitScript(w=>{
  if(window!==top)return;
  sessionStorage.workspace=JSON.stringify(w);localStorage.width='755';
  if(!localStorage.fixture){localStorage.fixture='1';sessionStorage.chatId='id0';localStorage.agent='codex';}
 },workspace);
 await p.goto('http://127.0.0.1:4173/');
 const title=()=>p.textContent('#place');
 const header=async row=>{
  await p.waitForSelector('#turn-t'+row);
  deliver();
  await p.waitForFunction(id=>document.querySelector('#turn-t'+id+' .answer')?.textContent?.length>0||!document.getElementById('state').textContent,row);
  await p.waitForFunction(([expect,orig])=>expect?document.getElementById('place').textContent===expect:document.getElementById('place').textContent!==orig,[samples[row][2]||'',samples[row][0]]);
  const name=await title();
  assert.notEqual(name,samples[row][0]);
  seen.push(name);
 };
 for(;index<rows.length;index++){
  if(index){
   await p.click('#history');
   const entry=p.locator('.historyRow').nth(index);
   await entry.click();
  }
  await header(index);
 }
 console.log('PASS',seen.length,'unnamed sessions received different visible titles on completion');
 historyOnly=true;
 await p.reload();
 await p.waitForSelector('#turn-t'+(index-1));
 assert.equal(await title(),seen.at(-1));
 await p.click('#history');
 const visible=await p.locator('.historyRow strong').allTextContents();
 assert.deepEqual(visible,seen);
 assert.deepEqual(errors,[]);
 console.log('PASS titles survived reload and matched history before opening any other conversation');
}catch(e){console.error('Failed at row',index,'with',errors.length,'page errors');throw e}
finally{await browser.close()}
