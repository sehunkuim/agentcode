import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome'});
const host='alpha',root='/sandbox';
const phase=process.argv[2]||'after';
assert(['before','after'].includes(phase));
try{

 const p=await b.newPage({viewport:{width:1540,height:850}});
 p.setDefaultTimeout(40000);
 p.on('pageerror',e=>console.error(e.stack?.slice(0,300)));
 await prepareWorkbench(p);
 for(const [file,ext] of [['client.js','js'],['style.css','css']])await p.route('**/'+file,r=>r.fulfill({path:phase==='before'?'dist/before-stream.'+ext:file}));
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

 const send=(turn,running=true)=>broadcast({session:{id:'benchmark',host,root,agent:'codex',title:'History',running},turn});
 const file='src/example.py';
 const diff='@@ -1,4 +1,4 @@\n def example():\n-    total = 0\n+    total = 1\n     return total\n # done';
 const marker=Array.from({length:25},(_,i)=>'기존 문단 '+i+' · 학습 로그와 설정을 확인합니다.').join('\n\n');
 const start={...turns[19],id:'20',answer:marker,partial:'아래 결과를 확인해 주세요.',changes:[{file,added:1,removed:1,patch:diff,reviewId:'r'}],activities:{a:{id:'a',type:'fileChange',files:[file],status:'completed',textOffset:0}}};
 send(start);
 await p.waitForSelector('#turn-20 .edits .codeLine');
 await pinned();
 await p.waitForTimeout(200);
 await p.evaluate(()=>{
  const root=document.getElementById('stream'), el=q=>document.querySelector('#turn-20 '+q);
  const initial=el('.body p'),r=document.createRange();r.selectNodeContents(initial);
  const selection=window.getSelection();selection.removeAllRanges();selection.addRange(r);
  const turn=document.getElementById('turn-20'), file=el('.edits'),prompt=el('.question');
  let y=root.scrollTop, height=root.scrollHeight, maxDrop=0,drops=0,back=0,peakGap=0,frames=0,missing=0,replaced=0;
  const observer=new MutationObserver(ms=>{for(const m of ms)for(const n of m.removedNodes)if(n.id==='turn-20')replaced++});
  observer.observe(root,{subtree:true,childList:true});
  let frame;
  function sample(){
   frames++;
   if(root.scrollTop<y-2){drops++;back+=y-root.scrollTop}
   maxDrop=Math.max(maxDrop,y-root.scrollTop); y=root.scrollTop;
   peakGap=Math.max(peakGap,root.scrollHeight-root.clientHeight-y);
   if(!el('.edits .codeLine')||!el('.body')?.textContent.includes('기존 문단 24'))missing++;
   frame=requestAnimationFrame(sample);
  }
  sample();
  window.stopTrace=()=>{
   cancelAnimationFrame(frame);observer.disconnect();
   return {frames,drops,back,maxDrop,peakGap,missing,replaced,keptTurn:turn.isConnected,keptDiff:file.isConnected,
     keptPrompt:prompt.isConnected,keptSelection:selection.toString().includes('기존 문단 0'),growth:root.scrollHeight-height};
  };
 });
 let partial=start.partial;
 for(let i=0;i<36;i++){
  partial+=(i%5===0?'\n\n':' ')+('테스트 문장 '+i+'입니다.');
  send({...start,partial});
  await p.waitForTimeout(73);
 }
 send({...start,partial:'',answer:marker+'\n\n'+partial,finishedAt:Date.now()},false);
 await p.waitForTimeout(500);
 const trace=await p.evaluate(()=>window.stopTrace());
 console.log(phase,trace);
 fs.writeFileSync('dist/stream-'+phase+'.json',JSON.stringify(trace));
 if(phase!=='before'){
  assert(trace.frames>10);
  assert(trace.keptTurn&&trace.keptDiff&&trace.keptPrompt&&trace.keptSelection);
  assert.equal(trace.missing,0);
  assert.equal(trace.replaced,0);
  assert(trace.maxDrop<=2);
  await pinned();
 }
 await p.close();
}finally{await b.close()}
