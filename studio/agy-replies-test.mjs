import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const home=fs.mkdtempSync(path.join(os.tmpdir(),'agy-replies-'));
const ref=randomUUID(),now=Date.now();
const log=path.join(home,'.gemini','antigravity-cli','brain',ref,'.system_generated','logs','transcript.jsonl');
fs.mkdirSync(path.dirname(log),{recursive:true});
function lookup(req){
 const {stdout,status}=spawnSync('python',['-I','-u','files.py'],{env:{...process.env,HOME:home,USERPROFILE:home},input:JSON.stringify({...req,id:'demo'})+'\n',encoding:'utf8',timeout:4500});
 assert.equal(status,0);
 return JSON.parse(stdout).value;
}
const q='파일 전송 상태를 알려 줘';
const user=(content,time)=>({source:'USER_EXPLICIT',type:'USER_INPUT',created_at:new Date(time).toISOString(),content:'<USER_REQUEST>\n'+content+'\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>'});
const reply=(content,extra={})=>({source:'MODEL',type:'PLANNER_RESPONSE',status:'DONE',content,thinking:'private',...extra});
fs.writeFileSync(log,[user(q,now-300000),reply('이전 답변'),user('다른 요청',now-9000),reply('private'),user(q,now+100),reply('private',{status:'RUNNING'}),reply('private',{tool_calls:[{name:'run_command'}]}),reply('백그라운드에서 다운로드 진행 중')].map(r=>JSON.stringify(r)).join('\n')+'\n');
let requests=0,thirdTime=0,hold,release,closed=0,failOnce=false;
const b=await chromium.launch({channel:'chrome'});
const host='alpha',root='/sandbox';
try{

 const p=await b.newPage({viewport:{width:1540,height:850}});
 p.setDefaultTimeout(40000);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await prepareWorkbench(p);
 await p.route('**/out/activity.js',r=>r.fulfill({path:'activity.js'}));
 for(const file of ['client.js','style.css'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 await p.addInitScript(w=>{localStorage.width='540';sessionStorage.workspace=JSON.stringify(w)},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='agyReplies'){
   requests++;
   assert(!JSON.stringify(r).includes(q));
   const value=lookup(r);
   if(thirdTime&&r.turns.some(t=>t.time===thirdTime)){
    if(failOnce){failOnce=false;return route.abort('connectionreset');}
    if(hold){hold();hold=null;await new Promise(resolve=>release=resolve);}
    return route.fulfill({json:{value}});
   }
   if(requests>2){
    assert.equal(r.liveStep,undefined);
    assert.equal(Object.values(value.replies).at(-1),first+'\n\n'+second);
    return route.fulfill({json:{value}});
   }
   if(r.liveStep===12){
    assert.deepEqual(value.positions[0],[[11,first.length],[13,first.length+2+second.length]]);
    assert.equal(value.replies[0],first+'\n\n'+second);
    assert(!JSON.stringify(value).includes('private'));
    return route.fulfill({json:{value:{...value,live:{step:12,pid:1234,logAge:18}}}});
   }
   assert.deepEqual(Object.values(value.replies),['이전 답변','백그라운드에서 다운로드 진행 중']);
   assert.deepEqual(lookup({...r,stamp:value.stamp}),{stamp:value.stamp});
   assert.deepEqual(lookup({...r,account:randomUUID()}),{});
   assert.deepEqual(lookup({...r,ref:'../other'}),{});
   return route.fulfill({json:{value}});
  }
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local',host],profileChat:true}})}
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let select,broadcast,disconnect;const histories=new Map();
 const first='분산 학습 검증 완료 ✅ 🚀',second='두 번째 작업을 시작했습니다.';
 const task={id:'cmd',status:'inProgress',type:'commandExecution',command:'python3 -u download.py'};
 const current={id:'now',time:now,prompt:q,answer:'',changes:[],activities:{cmd:task}};
 const turns=[{...current,id:'before',time:now-300000,error:'Stopped',stopped:true,activities:{}},current];
 const session={id:'pending',host,root,agent:'agy',title:'Download',ref,time:now,running:true};
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),send=m=>ws.send(JSON.stringify(m));
  if(r.op==='list'){send({profiles:true,list:[]});broadcast=send;select=(id=session.id)=>send({selected:id});disconnect=()=>ws.close();}
  if(r.op==='get'){if(r.id==='multi')closed++;send({history:histories.get(r.id)||{...session,turns}});}
  if(r.op==='threads')send({historyRequest:r.historyRequest,agent:r.agent,threads:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);
 select();
 const body=p.locator('#turn-now .body');
 await body.waitFor({timeout:8000});
 assert.equal(await body.innerText(),'백그라운드에서 다운로드 진행 중');
 assert.equal(await p.locator('#turn-before .body').innerText(),'이전 답변');
 assert.match(await p.locator('.runStatus').innerText(),/답변 도착/);
 for(const answer of ['','백그라운드에서','백그라운드에서 다운로드 진행 중']){
  broadcast({session,turn:{...current,answer}});
  await p.waitForTimeout(250);
  assert.equal(await body.innerText(),'백그라운드에서 다운로드 진행 중');
 }
 broadcast({session:{...session,running:false},turn:{...current,answer:'다운로드 완료'}});
 await p.waitForFunction(()=>document.querySelector('#turn-now .body')?.innerText==='다운로드 완료',null,{timeout:4000});
 assert.equal(requests,1);

 // The provider completes an earlier task and starts another under the
 // same prompt. A legacy chat snapshot still contains only the first text.
 const when=Date.now(),follow='다음 작업도 진행해 줘';
 fs.appendFileSync(log,[user(follow,when),reply(first,{step_index:11}),
  {source:'SYSTEM',type:'SYSTEM_MESSAGE',content:'private'},reply(second,{step_index:13})].map(r=>JSON.stringify(r)).join('\n')+'\n');
 const later={...current,id:'later',time:when,prompt:follow,answer:first+'\n',activities:{
  'agy:10':{...task,id:'agy:10',status:'completed'},
  'agy:12':{...task,id:'agy:12',command:'OMP_NUM_THREADS=4 /opt/env/bin/torchrun --standalone --nproc_per_node=2 train.py'},
 }};
 broadcast({session,turn:later});
 const icon=p.locator('#turn-later .eventLive.verified');
 await icon.waitFor({timeout:5500});
 const checkOrder=async()=>{
  const rows=await p.locator('#turn-later > .workBlock,#turn-later > .body').evaluateAll(nodes=>nodes.map(n=>n.classList.contains('body')?n.innerText:n.querySelector('[data-action]')?.dataset.action));
  assert.deepEqual(rows,['agy:10',first,'agy:12',second]);
 };
 await checkOrder();
 assert.match(await p.locator('.runStatus').innerText(),/답변 도착 · 서버 실행 중/);
 assert.match(await p.locator('.runStatus small').innerText(),/로그 0:\d+ 전/);
 assert.match(await icon.getAttribute('title'),/1234/);
 assert.deepEqual(await icon.evaluate(n=>[getComputedStyle(n).whiteSpace,getComputedStyle(n,'::before').animationName]),['nowrap','agentRunning']);
 await p.emulateMedia({reducedMotion:'reduce'});
 assert.equal(await icon.evaluate(n=>getComputedStyle(n,'::before').animationName),'none');
 broadcast({session,turn:later});
 await p.waitForTimeout(250);
 await checkOrder();
 broadcast({session:{...session,recovering:true},turn:later});
 await p.waitForSelector('.runStatus.needsInput',{timeout:3000});
 assert.equal(await p.locator('.verified').count(),0);
 broadcast({session:{...session,running:false},turn:{...later,activities:{'agy:12':{...later.activities['agy:12'],status:'completed'}}}});
 await p.locator('.runStatus').waitFor({state:'hidden',timeout:3500});
 assert.equal(await p.locator('.eventLive.verified').count(),0);
 assert.deepEqual(await p.locator('#turn-later .body').allInnerTexts(),[first,second]);
 console.log('PASS two replies around background tool, stale first text, live indicator, reduced motion, reconnect and finish');
 // Same request, three public answers. Older snapshots join them using
 // one newline while the transcript reader uses two. Preserve code spacing.
 thirdTime=Date.now();
 const parts=['첫 답변 🚀','두 번째 답변\n\n    x = 1','마지막 답변 📌'];
 const question='진행 상황 보고';
 fs.appendFileSync(log,[user(question,thirdTime),...parts.map((text,i)=>reply(text,{step_index:21+2*i}))].map(r=>JSON.stringify(r)).join('\n')+'\n');
 const triple={...current,id:'triple',time:thirdTime,prompt:question,answer:parts.slice(0,2).join('\n')+'\n',activities:Object.fromEntries(
  [20,22,24].map(n=>['agy:'+n,{...task,id:'agy:'+n,status:'completed'}]))};
 const many={...session,id:'multi',turns:[triple]};
 histories.set('multi',many);
 histories.set('away',{...session,id:'away',running:false,ref:randomUUID(),turns:[{...current,id:'other',answer:'다른 세션',activities:{}}]});
 const checkTriple=async()=>{
  await p.waitForFunction(t=>[...document.querySelectorAll('#turn-triple > .body')].some(n=>n.answer===t),parts[2],{timeout:5500});
  assert.deepEqual(await p.locator('#turn-triple > .body').evaluateAll(nodes=>nodes.map(n=>n.answer)),parts);
 };
 const held=new Promise(resolve=>hold=resolve);
 select('multi');
 await Promise.race([held,new Promise((_,reject)=>setTimeout(()=>reject(Error('history lookup did not arrive')),5500).unref())]);
 select('away');
 await p.waitForSelector('#turn-other .body',{timeout:3500});
 release();
 await p.waitForTimeout(140);
 assert.equal(await p.locator('#turn-triple').count(),0);
 assert.equal(await p.locator('#turn-other .body').innerText(),'다른 세션');
 select('multi');
 await checkTriple();
 for(const sep of ['\n','\r\n','\n\n']){
  broadcast({session:many,turn:{...triple,answer:parts.slice(0,2).join(sep)}});
  await p.waitForTimeout(160);
  await checkTriple();
 }
 const before=closed;
 many.running=false;
 failOnce=true;
 await disconnect();
 for(let i=0;i<55&&closed===before;i++)await p.waitForTimeout(100);
 assert(closed>before,'expected reconnect and history read');
 await checkTriple();
 assert.equal(failOnce,false);
 // A distinct stream with a real code change must win over a recovered preview.
 const revised=triple.answer.replace('x = 1','x = 2');
 broadcast({session:{...many,running:false},turn:{...triple,answer:revised}});
 await p.waitForFunction(()=>document.querySelector('#turn-triple')?.textContent.includes('x = 2'),null,{timeout:3500});
 await p.waitForTimeout(350);
 assert(!((await p.locator('#turn-triple').innerText()).includes(parts[2])));
 console.log('PASS third answer, separators, delayed session switch, socket reconnect, failed history read retry, revised live answer');
 assert.deepEqual(errors,[]);
 console.log('PASS public answers only, independent repeated prompts, account isolation, stale snapshots, native completion');
}finally{await b.close();fs.rmSync(home,{recursive:true,force:true})}
