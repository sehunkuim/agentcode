import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome'});
const host='alpha',root='/sandbox',count=Number(process.env.SAMPLES||48);
const modes=process.argv.slice(2);
try{
for(const mode of modes.length?modes:['new']){
 const p=await b.newPage({viewport:{width:1540,height:850}});
 p.setDefaultTimeout(11000);
 p.on('pageerror',e=>console.error(e.stack?.slice(0,300)));
 await prepareWorkbench(p);
 for(const [file,ext] of [['client.js','js'],['style.css','css']])await p.route('**/'+file,r=>r.fulfill({path:mode==='v0'?'dist/before-input.'+ext:mode==='v1'?'dist/latency-v1.'+ext:file}));
 await p.addInitScript(w=>{localStorage.width='540';sessionStorage.workspace=JSON.stringify(w)},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local',host],profileChat:true}})}
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let select,broadcast;
 const turns=Array.from({length:20},(_,i)=>({id:String(i),time:Date.now(),prompt:'프로젝트 코드 검토 '+i,answer:'### 변경사항\n\n* **검토 완료** 소스 코드 분석\n* 파일 수정 내역 확인\n\n'+('데이터 무결성과 출력 형식을 확인합니다. '.repeat(8)),changes:[],activities:{},quota:[{minutes:10080,used:31}]}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),send=msg=>ws.send(JSON.stringify(msg));
  if(r.op==='list'){send({profiles:true,list:[]});broadcast=send;select=()=>send({selected:'benchmark'})}
  if(r.op==='get')send({history:{id:'benchmark',host,root,agent:'codex',title:'History',time:Date.now(),turns,running:false}});
  if(r.op==='threads')send({historyRequest:r.historyRequest,agent:r.agent,threads:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{model:'demo',effort:'medium',quota:[{minutes:10080,used:31}],models:[{id:'demo',label:'Demo',efforts:['low','medium','high']}]}});
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);

 select();
 await p.waitForSelector('#turn-19',{state:'attached'});
 const scroll=p.locator('#stream');
 const metrics=()=>scroll.evaluate(n=>({y:n.scrollTop,gap:n.scrollHeight-n.clientHeight-n.scrollTop,pinned:document.querySelector('#latest').hidden}));
 const pinned=async()=>p.waitForFunction(()=>{const n=document.querySelector('#stream');return n.scrollHeight-n.clientHeight-n.scrollTop<=2&&document.querySelector('#latest').hidden});
 const body=Array.from({length:40},(_,i)=>'Reading marker '+i+' response content.').join('\n\n');
 const emit=(running,answer,id='20')=>broadcast({session:{id:'benchmark',host,root,agent:'codex',title:'History',running},turn:{...turns[19],id,answer}});
 await pinned();
 emit(true,body);
 await p.waitForSelector('#turn-20');
 await pinned();
 await scroll.hover();
 await p.mouse.wheel(0,-390);
 await p.waitForSelector('#latest');
 await p.waitForTimeout(150);
 const before=await metrics();
 assert(before.gap>250);
 emit(true,body+'\n\nmore');
 await p.waitForTimeout(200);
 assert(Math.abs((await metrics()).y-before.y)<=2);
 const marker=p.getByText('Reading marker 23 response content.',{exact:true}).first();
 const y=async()=>marker.evaluate(n=>n.getBoundingClientRect().top);
 const top=await y();
 emit(false,'New header\n\n'+body);
 await p.waitForTimeout(320);
 assert(Math.abs(await y()-top)<=2,'anchor moved '+(await y()-top));
 emit(true,'queued','21');
 await p.waitForSelector('#turn-21');
 await p.setViewportSize({width:1540,height:800});
 await p.waitForTimeout(200);
 assert(!(await metrics()).pinned);
 await p.click('#latest');
 await pinned();
 await scroll.focus();
 await p.keyboard.press('PageUp');
 await p.waitForTimeout(450);
 assert(!(await metrics()).pinned);
 await p.keyboard.press('End');
 await pinned();
 await p.emulateMedia({reducedMotion:'reduce'});
 emit(true,body,'21');
 await p.waitForTimeout(200);
 await pinned();
 await scroll.evaluate(n=>{n.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));n.scrollTop-=200;});
 await p.waitForTimeout(100);
 await scroll.evaluate(n=>n.dispatchEvent(new PointerEvent('pointerup',{bubbles:true})));
 assert(!(await metrics()).pinned);
 await scroll.evaluate(n=>{n.scrollTop=50;});
 await p.waitForSelector('#turn-0',{state:'attached'});
 assert((await metrics()).y>50);
 console.log('PASS mock SSH streaming follow, wheel unpin, anchor restoration, queued message, resize, latest, keyboard, reduced motion, pointer drag, history prepend');
 await p.close();
}
}finally{await b.close()}

