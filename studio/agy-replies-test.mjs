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
let requests=0;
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
 let select,broadcast;
 const task={id:'cmd',status:'inProgress',type:'commandExecution',command:'python3 -u download.py'};
 const current={id:'now',time:now,prompt:q,answer:'',changes:[],activities:{cmd:task}};
 const turns=[{...current,id:'before',time:now-300000,error:'Stopped',stopped:true,activities:{}},current];
 const session={id:'pending',host,root,agent:'agy',title:'Download',ref,time:now,running:true};
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),send=m=>ws.send(JSON.stringify(m));
  if(r.op==='list'){send({profiles:true,list:[]});broadcast=send;select=()=>send({selected:session.id});}
  if(r.op==='get')send({history:{...session,turns}});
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
 assert.deepEqual(errors,[]);
 console.log('PASS public answers only, independent repeated prompts, account isolation, stale snapshots, native completion');
}finally{await b.close();fs.rmSync(home,{recursive:true,force:true})}
