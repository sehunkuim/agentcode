import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const host=process.argv[2];
assert(host&&/^[a-zA-Z0-9][\w.-]*$/.test(host));
const ssh=(cmd,input)=>execFileSync('ssh',['-o','BatchMode=yes','-T',host,cmd],{encoding:'utf8',input}).trim();
const root=ssh('mktemp -d /tmp/agentcode-nb-XXXXXXXX');
assert(/^\/tmp\/agentcode-nb-[a-zA-Z0-9]+$/.test(root));
const actual=ssh('hostname');
const path=root+'/hello.ipynb';
ssh('cat > '+path,JSON.stringify({cells:['x=42','import socket,sys,os;print(socket.gethostname(),sys.executable,os.getcwd(),x)'].map(code=>({cell_type:'code',metadata:{},source:[code],outputs:[],execution_count:null})),metadata:{kernelspec:{name:'agentcode-local',display_name:'agentcode (Python)',language:'python'},language_info:{name:'python'}},nbformat:4,nbformat_minor:4}));
const install=process.argv.includes('--install');
let testServer;
if(install){
 // Install in an isolated remote home with no system packages in discovery.
 const source=fs.readFileSync('ssh-notebook.mjs','utf8')
  .replace("'./backend.mjs'",JSON.stringify(import.meta.resolve('./backend.mjs')))
  .replace("new URL('./ssh-notebook.py',import.meta.url)",'new URL('+JSON.stringify(import.meta.resolve('./ssh-notebook.py'))+')')
  .replace('q.host,cmd]',"q.host,'export HOME="+root+"; '+cmd.replace('p=python3;', 'p=python3; export PYTHONNOUSERSITE=1;')]");
 const {attachNotebook}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 testServer=new WebSocketServer({host:'127.0.0.1',port:0,path:'/notebook',verifyClient:({origin})=>origin==='http://127.0.0.1:4173'});
 testServer.on('connection',attachNotebook);
 if(!testServer.address())await once(testServer,'listening');
}
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1630,height:920}});
p.setDefaultTimeout(18000);
try{
 if(install){
  await p.route('**/client.js',r=>r.fulfill({contentType:'application/javascript',body:fs.readFileSync('client.js','utf8').replace("if(action==='notebook'){","if(action==='notebook'){return {...active,url:'ws://127.0.0.1:"+testServer.address().port+"/notebook'};")}));
  await p.route('**/out/remote-ssh/extension.js*',r=>r.fulfill({path:'remote-ssh/extension.js'}));
 }
 await p.addInitScript(w=>{sessionStorage.workspace=JSON.stringify(w);localStorage.width='360'}, {host,root});
 await p.routeWebSocket(/:41(?:74|77|87)\/$/,ws=>ws.onMessage(()=>{}));
 p.on('pageerror',e=>console.log(e.message.slice(0,170)));
 p.on('websocket',ws=>{if(ws.url().endsWith('/notebook'))console.log('notebook socket')});
 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4173');
 await p.getByText(/Yes, I trust the authors/).first().click({timeout:5000}).catch(()=>{});
 const row=p.locator('.sidebar .monaco-list-row').filter({hasText:'hello.ipynb'}).first();
 await p.waitForTimeout(2500);
 await row.dblclick();
 await p.waitForTimeout(2500);
 console.log('editor',await p.locator('.notebookOverlay').count());

 await p.getByText('Open Notebook',{exact:true}).first().click({timeout:3000}).catch(()=>{});
 await p.getByText('Run All',{exact:true}).first().waitFor();
 await p.waitForTimeout(3800);
 const select=p.getByText('Select Kernel',{exact:true}).first();
 if(install){
  await select.click();
  const box=p.locator('.quick-input-widget').first();
  await p.waitForTimeout(800);
  console.log((await box.innerText()).slice(0,300));
  await box.getByText('Install Python Kernel on SSH…',{exact:false}).first().click();
  await p.click('#decisionAccept');
  console.log('PASS SSH installation command started');
  await p.locator('.notebookOverlay').first().getByText('SSH · '+host+' · ',{exact:false}).first().waitFor({timeout:195000});
 }else if(await select.isVisible()){
  await select.click();await p.waitForTimeout(1000);
  const box=p.locator('.quick-input-widget').first();
  assert(!/agentcode-local|Python Environments/.test(await box.innerText()));
  const item=box.getByText('SSH · '+host+' · Python',{exact:false}).first();
  if(!await item.isVisible())await box.getByText('Remote - SSH',{exact:false}).first().click({timeout:2500}).catch(()=>{});
  await item.click();
 }
 const toolbar=p.locator('.notebookOverlay').first();
 await toolbar.getByText('SSH · '+host+' · ',{exact:false}).first().waitFor();
 await p.getByText('Run All',{exact:true}).first().click();
 for(let i=0;i<18;i++){
  await p.waitForTimeout(900);await p.evaluate(()=>window.commands.executeCommand('workbench.action.files.save'));
  const nb=JSON.parse(ssh('cat '+path));
  const out=nb.cells[1].outputs[0];
  if(out){
   console.log('cell output',JSON.stringify(out).slice(0,220));
   if(install)assert(out.text.join('').includes(root+'/.agcode/jupyter/bin/python'));assert(out.text.join('').includes(actual+' '));assert(out.text.join('').includes(root+' 42'));
   console.log('PASS SSH notebook UI');break;
  }
  if(i===17)throw Error('No SSH result');
 }
}finally{
 await p.screenshot({path:'dist/ssh-nb.png'});
 await browser.close();
 if(testServer){
  testServer.close();
  ssh('python3 -', 'import shutil;shutil.rmtree("'+root+'/.agcode",ignore_errors=True)');
 }
 ssh('rm -f '+path+'; rmdir '+root+' 2>/dev/null || true');
}
