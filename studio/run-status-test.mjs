import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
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

 const a={id:'cmd',type:'commandExecution',status:'inProgress',command:"/bin/bash -lc 'sleep 60'"};
 const time=Date.now()-36000;
 const t={...turns[19],id:'20',time,answer:'',activities:{cmd:a}};
 const strip=p.locator('.runStatus');
 const expectLabel=async label=>p.waitForFunction(l=>document.querySelector('.runStatus:not([hidden]) span')?.textContent===l,label,{timeout:4500});
 send(t);
 await expectLabel('대기 중 · sleep 60');
 await pinned();
 assert.match(await strip.innerText(),/새 활동 없음 0:3\d/);
 assert(await p.locator('#stopAgent').isVisible());
 await p.locator('#draft').fill('진행 상황 확인');
 await scroll.hover();
 await p.mouse.wheel(0,-420);
 await p.waitForTimeout(350);
 const scrollY=(await metrics()).y;
 const timer=strip.locator('time'),initial=await timer.innerText();
 await p.evaluate(()=>{
  window.mutations=0;
  new MutationObserver(ms=>window.mutations+=ms.length).observe(document.querySelector('#turn-20'),{childList:true,attributes:true,subtree:true,characterData:true});
 });
 await p.waitForTimeout(2200);
 assert.notEqual(await timer.innerText(),initial);
 assert.equal((await metrics()).y,scrollY);
 assert.equal(await p.evaluate(()=>window.mutations),0);
 assert.equal(await p.locator('#draft').inputValue(),'진행 상황 확인');
 const job={...a,command:'python train.py',output:'epoch 1/50'};
 const running={...t,phase:'working',progressAt:Date.now(),activities:{cmd:job}};
 send(running);
 await expectLabel('명령 실행 중');
 assert.equal(await strip.locator('small').textContent(),'');
 await p.waitForSelector('#turn-20 .eventOutput',{state:'attached',timeout:4000});
 await strip.locator('button').click();
 const output=p.locator('#turn-20 .eventOutput');
 await output.waitFor({state:'visible',timeout:3500});
 assert.equal(await output.innerText(),'epoch 1/50');
 send({...running,activities:{cmd:{...job,output:'epoch 2/50'}}});
 await p.waitForFunction(()=>document.querySelector('#turn-20 .eventOutput')?.textContent==='epoch 2/50',null,{timeout:3500});
 assert(await output.isVisible());
 assert.equal(await p.locator('#turn-20 [data-action=cmd]').count(),1);
 const multi={...job,command:'cat config.json; python train.py'};
 send({...running,activities:{cmd:multi}});
 await p.waitForFunction(()=>document.querySelector('#turn-20 .eventOutput')?.textContent==='epoch 1/50',null,{timeout:3500});
 assert(await output.isVisible());
 send({...running,activities:{cmd:{...multi,status:'completed',output:'epoch 3/50'}}});
 await p.waitForFunction(()=>document.querySelector('#turn-20 .eventOutput')?.textContent==='epoch 3/50',null,{timeout:3500});
 assert(await output.isVisible());
 assert(await p.locator('#turn-20 .originalCommand[open]').isVisible());
 send({...running,approvals:{a:{id:'a',command:'python train.py'}}});
 await expectLabel('승인 대기 중');
 broadcast({session:{id:'benchmark',host,root,agent:'codex',recovering:true,running:true},turn:running});
 await expectLabel('재연결 중');
 send({...running,activities:{cmd:{...job,type:'Tool',label:'command_status',command:''}}});
 await expectLabel('실행 결과 대기 중');
 const timerActivity={id:'timer',type:'schedule',label:'schedule',durationSeconds:240,startedAt:Date.now(),status:'inProgress'};
 const scheduled={...running,activities:{timer:timerActivity},phase:'answering',answer:'중간 결과를 확인했습니다.'};
 send(scheduled);
 await expectLabel('예약 대기 중');
 await p.waitForFunction(()=>document.querySelector('#turn-20 .body')?.textContent.includes('중간 결과'),null,{timeout:4000});
 assert.match(await strip.innerText(),/약 (4:00|3:5\d) 남음/);
 assert.match(await p.locator('#turn-20').innerText(),/4분 뒤 다시 확인/);
 send({...scheduled,stopped:true,stopReason:'queue',error:'Stopped',activities:{timer:{...timerActivity,status:'interrupted'}}},false);
 await strip.waitFor({state:'hidden',timeout:3500});
 await p.waitForFunction(()=>document.querySelector('#turn-20')?.innerText.includes('이전 요청을 중지'),null,{timeout:4000});
 assert.match(await p.locator('#turn-20').innerText(),/중간 결과/);
 const finished={...running,activities:{cmd:{...job,status:'completed'}}};
 send({...finished,phase:''});
 await expectLabel('생각중');
 send({...finished,phase:'thinking'});
 await expectLabel('생각중');
 send({...finished,phase:'answering',partial:'완료'});
 await expectLabel('답변 작성 중');
 send({...finished,answer:'완료'},false);
 await strip.waitFor({state:'hidden',timeout:3500});
 assert.deepEqual(errors,[]);
 console.log('PASS silent legacy job, clock, 0 transcript mutations, 0 scroll drift, prompt preserved, live output, approvals, reconnect, poll, thinking, answer, cleanup');
}finally{await b.close()}
