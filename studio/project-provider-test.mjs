// Exercise project drafts and two providers without connecting to SSH or a CLI.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1620,height:910}});
p.setDefaultTimeout(12000);
const workspace={host:'demo',root:'/sandbox'};
const now=Date.now(),sent=[],errors=[],rows=[
 {...workspace,id:'prior',agent:'agy',ref:'prior-ref',time:now,title:'Old AGY session'},
 {...workspace,id:'claude',agent:'claude',ref:'claude-ref',time:now,title:'Old Claude session'}
];
const turn=s=>({prompt:s.title,id:s.id,time:s.time,answer:s.id==='new'?'## 데이터 로더 병목 분석\n\n분석 결과입니다.':'Done',changes:[],tools:[]});
let cliName='';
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
   return r.fulfill({json:{...json,hosts:['Local','demo'],profileChat:true}});
  }
  return r.fulfill({json:{value:({info:workspace,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[data.op]||{})}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent,catalogRequest:r.catalogRequest});
  if(r.op==='list')send({list:rows});
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='title')send({ref:r.ref,nativeTitle:r.ref==='new-ref'?cliName:''});
  if(r.op==='get'){
   const row=rows.find(x=>x.id===r.id);
   if(row)send({history:{...row,turns:[turn(row)]}});
  }
  if(r.op==='send'){
   sent.push(r);
   if(!r.id){
    rows.push({...workspace,id:'new',agent:r.agent,ref:'new-ref',title:r.text,time:Date.now()});
    send({selected:'new'});
   }
  }
 }));
 await p.addInitScript(w=>{
  if(window!==top)return;
  localStorage.width='740';
  if(localStorage.fixture)return;
  localStorage.fixture='true';
  sessionStorage.workspace=JSON.stringify(w);
  localStorage.agent='claude';
  const base='chat:'+JSON.stringify([w.host,w.root])+':default:';
  localStorage[base+'agy']='prior';
  localStorage[base+'claude']='claude';
 },workspace);
 await p.goto('http://127.0.0.1:4173/');
 await p.waitForSelector('#turn-claude');
 await p.click('#railAdd');await p.fill('#decision input','ML');await p.click('#decisionAccept');
 await p.click('#history');
 await p.click('#historyPanel .agentTabs [data-agent=agy]');
 await p.click('#historyPanel [data-project][aria-label=ML]');
 await p.click('#historyPanel .projectTools [aria-label="새 세션"]');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);
 assert.equal(await p.inputValue('#agent'),'agy','project creation must use its selected provider tab');
 assert.equal(await p.locator('#turn-prior').count(),0);
 console.log('PASS project selected provider tab');
 await p.click('#agentPicker');
 await p.click('#composerMenu [data-value=claude]');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);
 await p.fill('#draft','이거 확인해줘');
 await p.click('#agentPicker');
 await p.click('#composerMenu [data-value=agy]');
 await p.waitForFunction(()=>!document.getElementById('state').textContent);
 await p.waitForSelector('#welcome');
 assert.equal(await p.locator('#turn-prior').count(),0,'provider selection resumed an unrelated conversation');
 assert.equal(await p.inputValue('#draft'),'이거 확인해줘');
 await p.press('#draft','Enter');
 await p.waitForSelector('#turn-new');
 assert.equal(sent.length,1);
 assert.equal(sent[0].agent,'agy');assert(!sent[0].id&&!sent[0].ref);
 const project=await p.evaluate(()=>JSON.parse(localStorage['agentcode.chatProjects.v1']));
 assert(Object.keys(project.members).some(k=>JSON.parse(k)[2]==='agy'&&JSON.parse(k).at(-1)==='new-ref'));
 console.log('PASS fresh project draft switches Claude to AGY without restoring the old conversation');
 const checkTitle=expected=>p.waitForFunction(t=>document.getElementById('place').textContent===t,expected);
 await checkTitle('데이터 로더 병목 분석');
 await p.click('#start');
 await p.click('#agentPicker');
 await p.click('#composerMenu [data-value=claude]');
 await p.waitForFunction(()=>document.getElementById('agent').value==='claude');
 const reopen=p.locator('#projectPane .railOpen').filter({hasText:'데이터 로더 병목 분석'});
 if(!(await reopen.isVisible()))await p.click('#chatProjectButton');
 await reopen.click();
 await p.waitForSelector('#turn-new');
 assert.equal(await p.inputValue('#agent'),'agy');
 await checkTitle('데이터 로더 병목 분석');
 cliName='Native AGY name';
 await p.reload();
 await p.waitForSelector('#turn-new');
 await checkTitle(cliName);
 assert.equal(await p.inputValue('#agent'),'agy');
 assert.equal(await p.locator('#turn-new .question').textContent(),'이거 확인해줘');
 assert.equal(sent.length,1);
 assert.deepEqual(errors,[]);
 console.log('PASS project reopen, local label, delayed CLI name, reload and original prompt');
}catch(e){
 console.error(await p.evaluate(()=>({provider:document.querySelector('#agent')?.value,header:document.querySelector('#place')?.textContent,
 buttons:[...document.querySelectorAll('#compose button')].map(b=>b.getAttribute('aria-label')).slice(0,10),
 project:document.querySelector('#projectPane')?.textContent?.slice(0,180)})).catch(()=>''),errors.slice(-2));
 throw e;
}finally{await browser.close()}
