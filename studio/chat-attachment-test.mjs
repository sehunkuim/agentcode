// Synthetic SSH session and PNG. No prompt, account data or files leave this test.
import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1310,height:860}});
p.setDefaultTimeout(24000);
const host='fixture',root='/sandbox';
const session={host,root,id:'demo',agent:'codex',running:false};
const uploaded=[],sent=[],errors=[];
let pause=false,release;
p.on('pageerror',e=>errors.push(e.message));
try{
 await prepareWorkbench(p);
 await p.route('**/client.js*',r=>r.fulfill({path:'client.js'}));
 await p.addInitScript(w=>{sessionStorage.workspace=JSON.stringify(w);sessionStorage.chatId='demo';},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){
   const init=await(await route.fetch()).json();
   return route.fulfill({json:{...init,hosts:['Local',host],profileChat:true}});
  }
  if(r.op==='image'){
   assert.deepEqual([r.host,r.root,r.data],[host,root,png]);
   uploaded.push(r);
   if(pause)await new Promise(resolve=>release=resolve);
   return route.fulfill({json:{value:'/svc/attachments/studio-fixture.png'}});
  }
  if(r.op==='previewImage'){
   assert.equal(r.image,'studio-fixture.png');
   return route.fulfill({json:{value:png}});
  }
  return route.fulfill({json:{value:{info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{}}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);
  const send=m=>ws.send(JSON.stringify(m));
  if(r.op==='list')send({list:[],profiles:true});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[{id:'sample',label:'Sample'}]}});
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='get')send({history:{...session,turns:[]}});
  if(r.op==='send'){
   sent.push(r);
   send({turn:{id:'one',time:Date.now(),prompt:r.text,answer:'received',images:['studio-fixture.png'],changes:[],tools:[]},session});

  }
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#draft');
 await p.waitForFunction(()=>document.getElementById('draft').onpaste && !document.getElementById('state').textContent);
 const paste=async itemsOnly=>p.evaluate(({itemsOnly,png})=>{
  const el=document.getElementById('draft'),transfer=new DataTransfer();
  const file=new File([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],'screenshot.png',{type:itemsOnly?'':'image/png'});
  transfer.items.add(file);
  const e=new ClipboardEvent('paste',{clipboardData:transfer,cancelable:true,bubbles:true});
  if(itemsOnly)Object.defineProperty(e,'clipboardData',{value:{files:[],items:[{kind:'file',getAsFile:()=>file}]}});
  return el.dispatchEvent(e);
 },{itemsOnly,png});
 assert.equal(await paste(false),false);
 await p.waitForFunction(()=>document.querySelector('#attachments img')?.naturalWidth===1);
 pause=true;
 await p.click('#send');
 for(let i=0;i<50&&!release;i++)await p.waitForTimeout(100);
 assert(release);
 await p.click('#attachments button');
 pause=false;release();
 await p.waitForFunction(()=>document.getElementById('noticeText').textContent.includes('첨부 파일이 변경'));
 assert.equal(sent.length,0);
 await p.evaluate(()=>{Uint8Array.prototype.toBase64=undefined;Uint8Array.fromBase64=undefined});
 assert.equal(await paste(true),false);
 await p.click('#send');
 await p.waitForFunction(()=>document.querySelector('.sentImages img')?.naturalWidth===1);
 assert.equal(uploaded.length,2);
 assert.equal(sent.length,1);
 assert.deepEqual(sent[0].images,['/svc/attachments/studio-fixture.png']);
 assert(sent[0].text.includes('이미지'));
 assert.equal(await p.locator('#attachments button').count(),0);
 assert.deepEqual(errors,[]);
 console.log('PASS paste, items-only clipboard, blank MIME, slow upload removal, image-only send, preview and older typed arrays');
}catch(e){
 console.log({errors,uploaded:uploaded.length,sent:sent.length,notice:await p.locator('#noticeText').textContent().catch(()=>'')});
 throw e;
}finally{await b.close()}
