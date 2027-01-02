import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import {ReviewQueue,LIMIT} from './reviews.mjs';
const b=await chromium.launch({channel:'chrome'});
const host='alpha',root='/sandbox';
const phase=process.argv[2]||'after';
assert(['before','after'].includes(phase));
try{

 const p=await b.newPage({viewport:{width:1540,height:850}});
 p.setDefaultTimeout(40000);
 p.on('pageerror',e=>console.error(e.stack?.slice(0,300)));
 await prepareWorkbench(p);
 for(const file of ['client.js','style.css'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 await p.addInitScript(w=>{localStorage.width='540';sessionStorage.workspace=JSON.stringify(w)},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local',host],profileChat:true}})}
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let select,broadcast,accepted,restore;
 const turns=Array.from({length:20},(_,i)=>({id:String(i),time:Date.now(),prompt:'프로젝트 코드 검토 '+i,answer:'### 변경사항\n\n* **검토 완료** 소스 코드 분석\n* 파일 수정 내역 확인\n\n'+('데이터 무결성과 출력 형식을 확인합니다. '.repeat(8)),changes:[],activities:{},quota:[{minutes:10080,used:31}]}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),send=msg=>ws.send(JSON.stringify(msg));
  if(r.op==='accept')accepted=r.ids;
  if(r.op==='list'){send({profiles:true,list:[]});broadcast=send;select=()=>send({selected:'benchmark'})}
  if(r.op==='get'&&r.id==='restored')return restore(send);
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

 const pinned=async()=>p.waitForFunction(()=>{const n=document.querySelector('#stream');return n.scrollHeight-n.clientHeight-n.scrollTop<=2&&document.querySelector('#latest').hidden});

 const send=(turn,running=true)=>broadcast({session:{id:'benchmark',host,root,agent:'codex',title:'History',running},turn});
 const file='src/example.py';
 const queue=new ReviewQueue(),versions=new Map(),scope={host,root,agent:'codex'};
 const turn={...turns[19],id:'20',activities:{a:{id:'a',type:'fileChange',files:[file],status:'completed',textOffset:0}}};
 const reviews=(legacy=false)=>{
  const list=queue.list(scope);
  broadcast({reviewSession:'benchmark',reviews:legacy?list.map(({turnId,...c})=>c):list,limit:LIMIT,automatic:queue.automatic});
 };
 const revise=i=>{
  const snapshot=['n = 0\n','n = '+i+'\n'];
  queue.ingest(scope,turn,[{file,stamp:i,patch:'@@ -1 +1 @@\n-n = 0\n+n = '+i,added:1,removed:1,snapshot}],versions);
  reviews(i%2===0);
 };
 const publish=()=>send({...turn,changes:turn.changes.map(({snapshot,...c})=>c)});
 revise(1);
 publish();
 const card=p.locator('#turn-20 details.edits');
 await card.locator('.codeLine').first().waitFor();
 // In an isolated workbench the extension-host toast auto-hides in the
 // middle of sampling. Close just that notice before measuring review frames.
 await p.evaluate(()=>{
  if(document.querySelector('#noticeText').textContent.startsWith('Extension host unavailable'))
   document.querySelector('#dismissNotice').click();
 });
 await pinned();
 await p.waitForTimeout(300);
 await scroll.evaluate(n=>{
  const first=document.querySelector('#turn-20 .edits'),heading=first.firstElementChild;
  const panel=document.querySelector('#pendingFiles').firstElementChild;
  const init=n.scrollTop;
  let missing=0,frames=0,drop=0,frame;
  const sample=()=>{
   frames++;
   if(!document.querySelector('#turn-20 .edits .codeLine'))missing++;
   drop=Math.max(drop,init-n.scrollTop);
   frame=requestAnimationFrame(sample);
  };
  sample();
  window.endReviewTrace=()=>{
   cancelAnimationFrame(frame);
   return {frames,missing,drop,card:first.isConnected,heading:heading.isConnected,panel:panel.isConnected};
  };
 });
 for(let i=2;i<=9;i++){
  // chat.mjs notifies the workspace synchronously, then coalesces turn updates for 90ms.
  revise(i);
  await p.waitForTimeout(90);
  publish();
  await p.waitForTimeout(170);
 }
 await p.waitForTimeout(450);
 const result=await p.evaluate(()=>window.endReviewTrace());
 console.log(phase,result);
 if(phase==='before')process.exitCode=result.missing>0&&result.drop>10?0:1;
 else{
  assert.equal(result.missing,0);
  assert(result.drop<=2);
  assert(result.card&&result.heading&&result.panel);
  assert.match(await card.innerText(),/변경 파일 1개/);
  assert.equal(await card.locator(':scope > summary > svg path').count(),1);
  assert.match(await card.innerText(),/n = 9/);
  await pinned();
  await card.locator(':scope > summary').click();
  await card.locator('.codeLine').first().waitFor({state:'detached'});
  revise(10);
  await p.waitForTimeout(110);
  publish();
  await p.waitForTimeout(200);
  assert.equal(await card.evaluate(n=>n.open),false);
  await card.locator(':scope > summary').click();
  await card.locator('.codeLine').first().waitFor();
  assert.match(await card.innerText(),/n = 10/);
  await card.locator('button[title^="Accept change"]').click();
  await p.waitForTimeout(150);
  assert.deepEqual(accepted,[turn.changes[0].reviewId]);
  queue.accept(accepted);
  reviews();
  await card.waitFor({state:'detached'});
  assert.equal(await p.locator('#pendingPanel').isVisible(),false);
  console.log('PASS stable cards, user collapse, current revision accepted, real removal');
  revise(11);
  publish();
  await card.locator('.codeLine').first().waitFor();
  broadcast({reviewSession:'other',reviews:[{file,reviewId:'foreign',patch:'-a\n+b'}],limit:50,automatic:0});
  await p.waitForTimeout(100);
  assert.match(await card.innerText(),/n = 11/);
  assert.notEqual(await p.locator('#pendingFiles').first().evaluate(n=>n.firstElementChild.reviewId),'foreign');
  assert.equal(await p.locator('#pendingPanel').isVisible(),true);
  console.log('PASS same file from a different agent turn stays in its own review');
  const history=turns.map((t,i)=>({...t,changes:[0,7].includes(i)?[{file:'f'+i+'.py',reviewId:'r'+i,patch:'-x\n+y'}]:[]}));
  broadcast({reviewSession:'benchmark',reviews:history.flatMap(t=>t.changes),limit:LIMIT,automatic:0});
  broadcast({history:{...scope,id:'benchmark',title:'History',turns:history,running:false}});
  await p.locator('#turn-7 .edits').waitFor({state:'attached'});
  await scroll.evaluate(n=>{n.scrollTop=document.getElementById('turn-13').offsetTop-30});
  await p.waitForSelector('#latest');
  const y=()=>p.locator('#turn-13').evaluate(n=>n.getBoundingClientRect().top);
  const before=await y();
  broadcast({reviewSession:'benchmark',reviews:[],limit:LIMIT,automatic:0});
  await p.locator('#turn-7 .edits').waitFor({state:'detached'});
  await p.waitForTimeout(150);
  assert.equal(await p.locator('#turn-0').count(),0);
  assert(Math.abs(before-await y())<=1,'reading anchor moved after removal above viewport');
  console.log('PASS earlier accept keeps reading position and leaves paged history unmounted');
  // Older bridges send the review list before the turn carrying attribution.
  const noise=['training/results/mem.csv','other-app/next.log','tools/demo-web/.next/types/routes.d.ts','other.py'];
  const files=[...noise,'kaggle/model.py','out.csv'];
  const changes=files.map((file,i)=>({file,turnId:'19',reviewId:'old-'+i,patch:'-a\n+b',added:1,removed:1,attributed:i===4}));
  const old={...turns[19],changes,activities:{
   read:{id:'read',type:'commandExecution',command:'cat other.py',status:'completed'},
   write:{id:'write',type:'commandExecution',command:'echo ok > out.csv',status:'completed'}
  }};
  const legacyList=changes.map(({attributed,...c})=>c);
  const sent=new Promise(resolve=>{restore=send=>{
   send({reviewSession:'restored',reviews:legacyList,limit:LIMIT,automatic:0});
   resolve();
  }});
  broadcast({selected:'restored'});
  await sent;
  await p.waitForTimeout(120);
  assert(await p.locator('#pendingPanel').isHidden());
  broadcast({history:{...scope,id:'restored',title:'History',turns:[old],running:false}});
  const panel=p.locator('#pendingFiles');
  await p.waitForFunction(()=>document.getElementById('reviewCount').textContent==='2');
  const text=await panel.textContent();
  assert(text.includes('model.py')&&text.includes('out.csv'));
  for(const file of noise)assert(!text.includes(file.split('/').pop()));
  assert(!/routes.d.ts|mem.csv|next.log/.test(await p.locator('#turn-19').innerText()));
  await p.click('#acceptAll');
  await p.waitForTimeout(150);
  assert.deepEqual(accepted,['old-4','old-5']);
  console.log('PASS unowned history removed from review and Accept all; explicit and shell writes retained');
 }
}finally{await b.close()}
