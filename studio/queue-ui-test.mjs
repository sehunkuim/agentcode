import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'chrome'});
const legacy=process.argv.includes('--legacy');
const interrupt=process.argv.includes('--interrupt');
const p=await b.newPage({viewport:{width:1480,height:890}}),errors=[];
p.setDefaultTimeout(16500);
p.on('pageerror',e=>errors.push(e.message));
const packets=[],turns=[];
try{
 await prepareWorkbench(p);
 let session,next,queue=[],n=0;
 const api=legacy?{}:{queueVersion:1};
 const userTurn=(text,opts)=>({id:'t'+(++n),time:Date.now(),prompt:text,answer:'진행 중인 내용',images:[],tools:[],activities:{},changes:[],options:{mode:opts.mode,model:opts.model,effort:opts.effort,tier:opts.tier}});
 await p.addInitScript(()=>localStorage.width='500');
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data);packets.push(r);
  const send=o=>ws.send(JSON.stringify(o));
  const sync=()=>send({queueSession:'mock',queue});
  if(r.op==='list')send({...api,list:session?[session]:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='send'){
   assert(!session?.running);
   session={id:'mock',host:r.host,root:r.root,agent:r.agent,options:{mode:r.mode,model:r.model,effort:r.effort,tier:r.tier},running:true};
   turns.push(userTurn(r.text,r));
   send({selected:'mock'});
  }
  if(r.op==='get'){
   send({history:{...session,turns},...api,...(legacy?{}:{queue})});
   next=()=>{
    session.running=false;
    send({session,turn:turns.at(-1)});
    if(!legacy&&queue.length){
     const item=queue.shift();
     turns.push(userTurn(item.text,item));
     session.running=true;send({session,turn:turns.at(-1)});sync();
    }
   };
  }
  if(r.op==='enqueue'){queue.push({...r,images:0});if(!r.immediate)sync()}
  if(r.op==='queueEdit'){queue.find(i=>i.key===r.key).text=r.text;sync()}
  if(r.op==='queueRemove'){queue=queue.filter(i=>i.key!==r.key);sync()}
  if(r.op==='queueNow'||(r.op==='enqueue'&&r.immediate)){
   assert.equal(r.immediate,interrupt?'interrupt':'steer');
   const i=queue.findIndex(o=>o.key===r.key);
   assert(i>=0);
   if(interrupt){
    queue.unshift(queue.splice(i,1)[0]);turns.at(-1).stopped=true;next();return;
   }
   turns.at(-1).followups=[queue.splice(i,1)[0].text];
   send({session,turn:turns.at(-1)});sync();
  }
  if(r.op==='stop'){turns.at(-1).stopped=true;next()}
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 const prompt=async msg=>{await p.fill('#draft',msg);await p.press('#draft','Enter')};
 if(interrupt)await p.locator('#agent').selectOption('claude',{force:true});
 await prompt('프로젝트의 주요 파일을 확인해 줘');
 await p.waitForSelector('#turn-t1');
 await p.waitForSelector('#stopAgent:visible');
 await prompt('테스트도 실행해 줘');
 await p.waitForSelector('.queueRow');
 await prompt('변경 사항을 요약해 줘');
 await p.waitForFunction(()=>document.querySelectorAll('.queueRow').length===2);
 await p.locator('.queueRow').first().locator('[aria-label="대기 메시지 수정"]').click();
 await p.fill('#decision textarea','테스트 실행 후\n결과도 알려 줘');await p.click('#decisionAccept');
 await p.waitForFunction(()=>document.querySelector('.queueRow').textContent.includes('결과도'));
 await p.fill('#draft','새로 작성 중인 메모');
 await p.locator('#agents').screenshot({path:'dist/queue-ui-'+(legacy?'old':interrupt?'interrupt':'new')+'.png'});
 await p.locator('.queueRow').last().locator('[aria-label="대기열에서 삭제"]').click();
 await p.waitForFunction(()=>document.querySelectorAll('.queueRow').length===1);
 assert(!packets.some(r=>r.op==='stop'));
 if(!legacy&&!interrupt){
   await prompt('지금 작업에 이 내용도 반영해 줘');
   await p.waitForFunction(()=>document.querySelectorAll('.queueRow').length===2);
   await p.locator('.queueNow').last().click();
   await p.waitForSelector('.followup');
   assert.match(await p.textContent('.followup'),/지금 작업/);
   await p.reload(); await p.waitForSelector('.queueRow');
   assert.equal(await p.locator('.queueRow').count(),1);
   await p.fill('#draft','새로 작성 중인 메모');
 }
 if(legacy||interrupt){
   await p.locator('.queueNow').click();
   assert(!await p.isVisible('#decision'));
 }else next();
 await p.waitForSelector('#turn-t2');
 assert.equal(turns.at(-1).prompt,'테스트 실행 후\n결과도 알려 줘');
 assert.equal(await p.inputValue('#draft'),'새로 작성 중인 메모');
 assert(!await p.isVisible('#queuedMessages'));
 assert.equal(packets.filter(r=>r.op==='stop').length,legacy?1:0);
 if(!legacy)assert.equal(packets.filter(r=>r.op==='queueNow').length,1);
 await p.press('#draft','Control+Enter');
 assert(!await p.isVisible('#decision'));
 if(legacy||interrupt){
   await p.waitForSelector('#turn-t3');
   assert.equal(turns.at(-1).prompt,'새로 작성 중인 메모');
 }else{
   await p.waitForSelector('#turn-t2 .followup');
   assert.match(await p.textContent('#turn-t2 .followup'),/새로 작성 중인 메모/);
 }
 if(legacy)assert.equal(packets.filter(r=>r.op==='stop').length,2);
 else assert.equal(packets.filter(r=>r.op==='enqueue'&&r.immediate===(interrupt?'interrupt':'steer')).length,1);
 assert.equal(queue.length,0);
 await p.click('#stopAgent');
 await p.waitForSelector('#stopAgent',{state:'hidden'});
 assert.deepEqual(errors,[]);
 console.log('PASS UI queue, edit, delete, draft, stop, '+(legacy?'legacy interrupt':interrupt?'Claude interrupt':'Codex steer + reload'));
} catch(e){
 console.log('Fixture', (await p.innerText('#agents')).slice(-280),packets.map(r=>r.op).slice(-18),errors);throw e;
}finally{await b.close()}
