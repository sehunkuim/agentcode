import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1590,height:950}});
const w={host:'fixture',root:'/sandbox'},time=Date.now();
const session={...w,id:'test-select',title:'드래그 테스트',agent:'codex',time};
const turn={id:'one',time,prompt:'내 메시지 선택 테스트입니다',answer:'답변 선택 테스트입니다',warning:'연결 오류 메시지입니다',
 followups:['추가 요청 메시지입니다'],followupPositions:[{textOffset:0,order:0}],
 plan:[{status:'inProgress',step:'소스 코드 점검'}],tools:[],changes:[]};
let send;
const errors=[];
p.on('pageerror',e=>errors.push(e.message));
p.setDefaultTimeout(16000);
async function drag(frame,selector,word){
 const target=frame.locator(selector).first();
 await target.waitFor();
 await target.scrollIntoViewIfNeeded();
 const {x,y}=await target.boundingBox();
 const box=await target.evaluate((el,word)=>{
  const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
  let node;
  while(node=walk.nextNode()){
   const i=node.data.indexOf(word);
   if(i<0)continue;
   const r=document.createRange();
   r.setStart(node,i);r.setEnd(node,i+word.length);
   const rect=r.getBoundingClientRect(),base=el.getBoundingClientRect();
   return {start:rect.left-base.left+1,end:rect.right-base.left-1,y:rect.top-base.top+rect.height/2,select:getComputedStyle(el).userSelect};
  }
 },word);
 assert(box,selector+' missing '+word);
 await p.mouse.move(x+box.start,y+box.y);
 await p.mouse.down();
 await p.mouse.move(x+box.end,y+box.y,{steps:9});
 await p.mouse.up();
 assert.equal(box.select,'text',selector);
 assert.equal(await target.evaluate(()=>window.getSelection().toString()),word,selector);
 // Capture the browser's native copy event without touching the system clipboard.
 await target.evaluate(()=>{
  window.copyAttempt=null;
  window.addEventListener('copy',e=>{
   window.copyAttempt={text:window.getSelection().toString(),blocked:e.defaultPrevented};
   e.preventDefault();
  },{once:true});
 });
 await p.keyboard.press('Control+c');
 assert.deepEqual(await target.evaluate(()=>window.copyAttempt),{text:word,blocked:false},selector+' copy');
}
try{
 await prepareWorkbench(p);
 if(!process.argv.includes('--installed')){
  for(const file of ['style.css','client.js'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 }
 await p.addInitScript(w=>{if(window===top){sessionStorage.workspace=JSON.stringify(w);sessionStorage.chatId='test-select';localStorage.width='590';}},w);
 await p.route('**/api',async route=>{
  const op=route.request().postDataJSON();
  if(op.op==='init')return route.fulfill({json:{...await(await route.fetch()).json(),hosts:['Local','fixture'],profileChat:true}});
  return route.fulfill({json:{value:({info:w,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[op.op]||{})}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data),reply=obj=>ws.send(JSON.stringify(obj));
  if(r.op==='list')reply({list:[session]});
  if(r.op==='get'){send=reply;reply({history:{...session,turns:[turn]}})}
  if(r.op==='threads')reply({historyRequest:r.historyRequest,threads:[],agent:r.agent});
  if(r.op==='catalog')reply({agent:r.agent,catalog:{models:[]}});
  assert.notEqual(r.op,'send');
 }));
 await p.goto('http://127.0.0.1:4173/');
 await p.waitForSelector('#turn-one .question');
 await p.locator('#draft').fill('작성 중인 내용');
 send({warning:'알림 메시지를 복사해 보세요'});
 await p.waitForSelector('#noticeText');

 const selection=()=>p.evaluate(()=>window.getSelection().toString());
 const update=async label=>{
  turn.answer+='\n\n'+label;
  send({session:{...session,running:true},turn});
  await p.locator('#turn-one .body').filter({hasText:label}).first().waitFor();
 };
 await drag(p,'#turn-one .question','메시지 선택');
 await update('첫 번째 갱신');
 assert.equal(await selection(),'메시지 선택');
 await drag(p,'#turn-one .followup','추가 요청');
 await update('두 번째 갱신');
 assert.equal(await selection(),'추가 요청');
 await drag(p,'#turn-one .warning','오류 메시지');
 await update('세 번째 갱신');
 assert.equal(await selection(),'오류 메시지');
 await drag(p,'#turn-one .planStep','소스 코드');
 await update('네 번째 갱신');
 assert.equal(await selection(),'소스 코드');
 await drag(p,'#turn-one .body','답변 선택');
 assert.equal(await p.inputValue('#draft'),'작성 중인 내용');
 console.log('PASS native drag and Ctrl+C on questions, followups, warnings, plan, answer and stream updates');
 send({session:{...session,running:false},turn});
 await p.waitForSelector('#turn-one .answerActions',{state:'attached'});
 send({warning:'알림 메시지를 복사해 보세요'});
 await drag(p,'#noticeText','알림 메시지');
 await p.mouse.move(40,50);
 send({warning:'알림 메시지를 복사해 보세요'});
 await p.waitForTimeout(6900);
 assert(await p.locator('#notice').isVisible());
 assert.equal(await selection(),'알림 메시지');
 await p.click('#draft');
 await p.locator('#notice').waitFor({state:'hidden',timeout:8500});
 console.log('PASS selected notice survives its normal timeout, then auto-hides when deselected');
 await p.fill('#draft','/rename');await p.press('#draft','Enter');
 await drag(p,'#decisionText','AgentCode');
 await p.keyboard.press('Escape');
 assert.equal(await p.locator('#dismissNotice').evaluate(el=>getComputedStyle(el).userSelect),'none');
 await p.click('#splitChat');
 const peer=p.frameLocator('#secondChat');
 await peer.locator('#draft').waitFor();
 await peer.locator('#history').click();
 await peer.locator('.historyRow').filter({hasText:session.title}).first().click();
 await drag(peer,'#turn-one .question','메시지 선택');
 assert.deepEqual(errors,[]);
 console.log('PASS dialog, action buttons and split chat text selection');
}finally{await browser.close()}
