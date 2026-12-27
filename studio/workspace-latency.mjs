import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome'});
const host='alpha',root='/sandbox',count=Number(process.env.SAMPLES||48);
// Run from studio. For a comparison, put the previous client.js and
// workspace-switch.js under dist/prewarm-old-<filename> and pass before after.
// SSH and AI are mocked. This measures page heap, excluding native host memory.
const modes=process.argv.slice(2);
try{
for(const mode of modes.length?modes:['after']){
 const p=await b.newPage({viewport:{width:1540,height:850}});
 p.setDefaultTimeout(40000);
 p.on('pageerror',e=>console.error(e.stack?.slice(0,300)));
 await prepareWorkbench(p);
 await p.route('**/client.js',r=>r.fulfill({path:mode==='before'?'dist/prewarm-old-client.js':'client.js'}));
 await p.route('**/out/workspace-switch.js',r=>r.fulfill({path:mode==='before'?'dist/prewarm-old-workspace-switch.js':'workspace-switch.js'}));
 await p.route('http://127.0.0.1:4176/session',r=>r.abort());
 const probes=new Set();
 const metrics=await p.context().newCDPSession(p);
 await metrics.send('Performance.enable');
 await p.addInitScript(w=>{localStorage.width='540';sessionStorage.workspace=JSON.stringify(w)},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local',host,'beta','gamma','delta'],profileChat:true}})}
  if(r.op==='info')probes.add(r.host);
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let select,broadcast;
 const turns=Array.from({length:80},(_,i)=>({id:String(i),time:Date.now(),prompt:'프로젝트 코드 검토 '+i,answer:'### 변경사항\n\n* **검토 완료** 소스 코드 분석\n* 파일 수정 내역 확인\n\n'+('데이터 무결성과 출력 형식을 확인합니다. '.repeat(8)),changes:[],activities:{},quota:[{minutes:10080,used:31}]}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),send=msg=>ws.send(JSON.stringify(msg));
  if(r.op==='list'){send({profiles:true,list:[]});broadcast=send;select=()=>send({selected:'benchmark'})}
  if(r.op==='get')send({history:{id:'benchmark',host,root,agent:'codex',title:'History',time:Date.now(),turns,running:false}});
  if(r.op==='threads')send({historyRequest:r.historyRequest,agent:r.agent,threads:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{model:'demo',effort:'medium',quota:[{minutes:10080,used:31}],models:[{id:'demo',label:'Demo',efforts:['low','medium','high']}]}});
 }));
 const begin=Date.now();
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);
 await p.waitForFunction(()=>document.body.dataset.preloaded==='true',null,{timeout:120000});
 const ready=Date.now()-begin;
 await p.waitForTimeout(2000);
 await metrics.send('HeapProfiler.collectGarbage');
 const mem=Object.fromEntries((await metrics.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
 console.log(mode,JSON.stringify({ready,hosts:probes.size,frames:await p.locator('iframe.workspaceFrame').count(),mb:Math.round(mem.JSHeapUsedSize/1048576),nodes:mem.Nodes,task:Math.round(mem.TaskDuration*1000)}));
 assert.equal(probes.size,4);if(mode==='after')assert.equal(await p.locator('iframe.workspaceFrame').count(),0);
 const draft=p.locator('#draft');
 await p.evaluate(()=>{
  const d=document.querySelector('#draft'),chan=new MessageChannel();
  window.samples=[];
  window.longs=[];
  new PerformanceObserver(list=>{for(const x of list.getEntries())window.longs.push([x.startTime,x.duration])}).observe({type:'longtask'});
  d.addEventListener('compositionupdate',e=>{
   if(!window.composing||!e.isTrusted||!e.data)return;
   const a={start:e.timeStamp,delay:performance.now()-e.timeStamp},i=window.samples.push(a)-1;
   requestAnimationFrame(()=>chan.port2.postMessage(i));
  },true);
  chan.port1.onmessage=e=>{const a=window.samples[e.data];if(a)a.frame=performance.now()-a.start};
  d.addEventListener('keydown',e=>{
   if(!e.isTrusted||e.key.length!==1)return;
   const a={start:e.timeStamp,delay:performance.now()-e.timeStamp},i=window.samples.push(a)-1;
   requestAnimationFrame(()=>chan.port2.postMessage(i));
  },true);
  d.addEventListener('input',()=>{const a=window.samples.at(-1);if(a)a.input=performance.now()-a.start});
 });
 for(const history of [turns.length,'stream']){
  let timer;
  if(history==='stream'){
   let i=0;
   timer=setInterval(()=>{
    const last=turns.at(-1);
    broadcast({session:{id:'benchmark',host,root,agent:'codex',title:'History',running:true},turn:{...last,answer:last.answer.repeat(3)+'\n\n'+('분석 중 '.repeat(i++%120))}});
   },90);timer.unref();
  }else
  if(history){select();await p.waitForSelector('#turn-79',{state:'attached'})}
  await draft.focus();
  await p.keyboard.type('test',{delay:40});
  await draft.fill('');
  await p.waitForTimeout(800);
  for(const ime of process.env.IME?['','-ime']:['']){
  await p.evaluate(composing=>{window.samples=[];window.longs=[];window.composing=composing},!!ime);
  if(ime){
   const session=await p.context().newCDPSession(p);
   for(let i=0;i<count;i++){
    const text=['ㅎ','하','한'][i%3];
    if(i%3===2)await session.send('Input.insertText',{text});
    else await session.send('Input.imeSetComposition',{text,selectionStart:1,selectionEnd:1});
    await p.waitForTimeout(36);
   }
   await session.detach();
  }else
  await p.keyboard.type('typing example '.repeat(count).slice(0,count),{delay:36});
  await p.waitForFunction(n=>window.samples.length===n&&window.samples.every(x=>x.frame!=null),count);
  const samples=await p.evaluate(()=>window.samples);
  assert.equal((await draft.inputValue()).length,ime?Math.ceil(count/3):count);
  const longs=await p.evaluate(()=>window.longs);
  const stats={};
  for(const metric of ['delay','input','frame']){
   const values=samples.map(s=>s[metric]).sort((a,b)=>a-b);
   stats[metric]=[.5,.95,1].map(x=>+values[Math.ceil(count*x)-1].toFixed(1))
  }
  console.log(mode+ime,history,count,JSON.stringify(stats),longs.length);
  fs.writeFileSync('dist/latency-'+mode+ime+'-'+history+'.json',JSON.stringify({count,stats,samples,longs}));
  await draft.fill('');
  }
  clearInterval(timer);
 }
 await p.close();
}
}finally{await b.close()}
