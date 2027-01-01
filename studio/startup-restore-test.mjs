import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const b=await chromium.launch({channel:'chrome'});
try {
 const origin='http://127.0.0.1:4173';
 const init=await fetch(origin+'/api',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({op:'init'})}).then(r=>r.json());
 assert(init.extensions);
 for(const mode of process.argv.length>2?process.argv.slice(2):['switch','late','offline','timeout','online','local','slow','draft','native']){
  const p=await b.newPage({viewport:{width:1420,height:910}});
  const remote={host:'lab',root:'/work/dataset'},errors=[],requests=[];
  let blocked=!['online','native'].includes(mode),release;
  const next={host:'spare',root:'/work/second'};
  const pending=new Promise(resolve=>release=resolve);
  await prepareWorkbench(p);
  if(process.env.STAGE_WORKBENCH)for(const file of ['client.js','style.css']){
   await p.route('**/'+file,r=>r.fulfill({path:file}));
  }
  p.setDefaultTimeout(22000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(({w,next,mode})=>{
   if(window!==top)return;
   localStorage['agentcode.lastWorkspace']=JSON.stringify(w);
   localStorage['lastFolder:'+w.host]=w.root;
   localStorage['lastFolder:'+next.host]=next.root;
   sessionStorage.chatId='remote-only';
   window.agentcodeNativeZoom=true;
   if(mode==='native')localStorage['agentcode.sshExtensions:'+w.host]='1';
  },{w:remote,next,mode});
  if(mode==='native')await p.route('http://127.0.0.1:4182/session',()=>{});
  await p.route('**/api',async route=>{
   const r=route.request().postDataJSON();
   if(r.op==='init')return route.fulfill({json:{...init,hosts:['Local',remote.host,next.host],profileChat:true}});
   if(r.host===remote.host&&r.op==='info'){
    requests.push(r.root);
    if(mode==='offline')return route.fulfill({json:{error:'SSH connection refused'}});
    if(blocked){
     if(!['late','slow','draft'].includes(mode))return;
     await pending;
    }
   }
   if(r.host==='Local'&&['info','stat','list','read'].includes(r.op))return route.continue();
   const value={info:{root:r.root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,ctime:1,mtime:1,size:0}}[r.op]||{};
   return route.fulfill({json:{value}});
  });
  await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
   const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
   if(r.op==='list')send({list:[]});
   if(r.op==='threads')send({threads:[],historyRequest:r.historyRequest,agent:r.agent});
   if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
   if(r.op==='get'&&r.id==='remote-only'&&r.host==='Local')errors.push('leaked remote chat');
  }));
  const started=Date.now();
  await p.goto('http://127.0.0.1:4173/',{waitUntil:'domcontentloaded'});
  const other=p.locator('#hostList [data-host=spare]');
  try {
   await other.waitFor({timeout:4000});
   console.log(mode,'rail',Date.now()-started,'ms');
   if(mode==='switch')await other.click();
   if(mode==='local')await p.locator('#hostList [data-host=Local]').click();
   const ready=host=>p.waitForFunction(h=>document.body.dataset.workspaceHost===h&&!!document.querySelector('.monaco-workbench')&&!!document.querySelector('#draft')&&!document.querySelector('#agents').inert,host);
   await ready(mode==='online'?remote.host:mode==='switch'?next.host:'Local');
   console.log(mode,'ready',Date.now()-started,'ms');
   if(mode==='timeout'||mode==='offline'){
    assert.equal(requests.length,1);
    assert(await p.locator('#workspaceRecovery').isVisible());
    if(mode==='timeout'){
     assert(Date.now()-started<12000,'local editor waited for SSH');
     await p.locator('#draft').fill('Local draft');
     await p.locator('#workspaceRecovery button').first().waitFor({state:'visible'});
     blocked=false;
     await p.locator('#workspaceRecovery button').first().click();
     await ready(remote.host);
     assert.deepEqual(requests,[remote.root,remote.root]);
     assert.equal(await p.locator('#draft').inputValue(),'Local draft');
    }else{
     await other.click();
     await ready(next.host);
    }
   }
   if(mode==='draft'){
    await p.locator('#draft').click();
    await p.locator('#draft').fill('Preserve this text');
    release();
    await p.locator('#workspaceRecovery button').first().waitFor({state:'visible'});
    assert.equal(await p.evaluate(()=>document.body.dataset.workspaceHost),'Local');
    assert.equal(await p.locator('#draft').inputValue(),'Preserve this text');
   }
   if(mode==='native'){
    await p.locator('iframe.workspaceFrame').waitFor({state:'attached'});
    await other.click();
    await ready(next.host);
   }
   if(mode==='late'){
    await other.click();
    await ready(next.host);
    release();
    await p.waitForTimeout(800);
    assert.equal(await p.evaluate(()=>document.body.dataset.workspaceHost),next.host);
   }
   if(mode==='slow'){
    release();
    await ready(remote.host);
    assert.equal(requests.length,1);
   }
   if(mode!=='local'){
    const chosen=['switch','offline','late','native'].includes(mode)?next:remote;
    assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage['agentcode.lastWorkspace'])),chosen);
   }
   assert.deepEqual(errors,[]);
   console.log('PASS',mode);
  }catch(e){
   console.log(errors,requests,await p.evaluate(()=>[document.body.dataset.workspaceHost,document.querySelector('#place')?.textContent,document.querySelector('#workspaceStartup')?.innerText,document.querySelector('#workspaceRecovery')?.innerText,document.querySelector('#notice')?.innerText,document.querySelectorAll('#hostList button').length,!!document.querySelector('.monaco-workbench')]));
   throw e;
  }finally{release();await p.close();}
 }
}finally{await b.close();}
