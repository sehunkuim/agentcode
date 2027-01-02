// Local workbench fixture. All chat and provider traffic is intercepted.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});

const workspace={host:'Local',root:'C:/fixture'},messages=[],errors=[];
const p=await browser.newPage({viewport:{width:1360,height:840}});
p.setDefaultTimeout(8000);
const session={...workspace,id:'question-test',title:'Fixture',agent:'codex',time:Date.now(),running:true};
let push;
function turn(id,answer='',fields={}){
 return {time:Date.now(),prompt:'Fixture',id,answer,tools:[],changes:[],...fields};
}
const questions=[
 {id:'languages',header:'사용 언어',question:'어떤 언어를 사용할까요?',multiSelect:true,options:[{label:'Python'},{label:'Java'}]},
 {id:'name',header:'이름',question:'어떤 이름으로 할까요?',options:[{label:'demo'}]},
];
const pending=turn('live','',{approvals:{42:{id:42,questions}}});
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
   return r.fulfill({json:{...json,hosts:['Local'],root:workspace.root,profileChat:true}});
  }
  return r.fulfill({json:{value:({info:workspace,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[data.op]||{})}});
 });

 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent,catalogRequest:r.catalogRequest});
  if(r.op==='list')send({list:[session]});
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='get'&&r.id===session.id&&!r.observeOnly){
   push=(turn,running=false)=>send({session:{...session,running},turn});
   send({history:{...session,turns:[pending]}});
  }
  if(['send','decision','enqueue'].includes(r.op))messages.push(r);
 }));
 await p.addInitScript(w=>{
  if(window!==top)return;
  sessionStorage.workspace=JSON.stringify(w);
  localStorage.agent='codex';
  localStorage['chat:'+JSON.stringify([w.host,w.root])+':default:codex']='question-test';
  localStorage.width='412';
 },workspace);
 await p.goto('http://127.0.0.1:4173/');
 const card=p.locator('.replyChoices:visible');
 const group=card.locator('.replyGroup');
 const pick=(scope,name)=>scope.getByRole('button',{name,exact:true}).click();
 await card.waitFor();
 await p.fill('#draft','유지할 초안');
 await pick(group.first(),'Python');
 await pick(group.first(),'Java');
 await pick(group.last(),'기타');
 const field=card.locator('input:visible');
 await field.fill('한글');
 const original=await field.elementHandle();
 push({...pending,answer:'질문에 답해주세요.'},true);
 await p.getByText('질문에 답해주세요.',{exact:true}).first().waitFor();
 assert(await original.evaluate(node=>node===document.activeElement&&node.value==='한글'));
 await field.press('Enter');
 await p.waitForSelector('.replyChoices[aria-busy=true]');
 assert.equal(messages.length,1);
 assert.equal(messages[0].op,'decision');
 assert.equal(messages[0].requestId,42);
 assert.deepEqual(messages[0].decision,{languages:'Python, Java',name:'한글'});
 console.log('PASS multiple questions, multi-select, input focus during streaming and free text');
 for(const [i,answer] of ['계속할까요?', '일반적인 답변입니다.', '> 진행할까요?', '~~~txt\n진행할까요?\n~~~', '~~~txt\n진행할까요?', '1. A\n2. B', '무엇을 할까요?'].entries()){
  push(turn('case'+i,answer),i===0);
  await p.waitForSelector('#turn-case'+i);
  assert.equal(await card.count(),0,answer);
 }
 push(turn('choice','어떤 색상으로 할까요?\n1. **파랑**\n2. 빨강\n3. 기타'));
 await card.waitFor();
 assert.deepEqual(await card.locator('button:visible').allTextContents(),['파랑','빨강','기타']);
 push(turn('last','계속할까요?'));
 await p.waitForSelector('#turn-last .replyChoices');
 assert.equal(await card.count(),1);
 assert.deepEqual(await card.locator('button:visible').allTextContents(),['예','아니요','기타']);
 await pick(card,'기타');
 await field.fill('/plan');
 await field.press('Enter');
 await p.waitForFunction(()=>document.getElementById('state').textContent==='Starting…');
 assert.equal(messages.length,2);
 assert.equal(messages[1].op,'send');
 assert.equal(messages[1].id,session.id);
 assert.equal(messages[1].text,'/plan');
 assert.deepEqual(messages[1].images,[]);
 assert.equal(await p.inputValue('#draft'),'유지할 초안');
 assert.deepEqual(errors,[]);
 console.log('PASS finished prompts only, no stale actions, literal reply, thread and draft preserved');
}finally{await browser.close();}
