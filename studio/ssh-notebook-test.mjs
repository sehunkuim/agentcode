import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const host=process.argv[2];
assert(host&&/^[a-zA-Z0-9][\w.-]*$/.test(host));
const ssh=(cmd,input)=>execFileSync('ssh',['-o','BatchMode=yes','-T',host,cmd],{encoding:'utf8',input}).trim();
const root=ssh('mktemp -d /tmp/agentcode-nb-XXXXXXXX');
assert(/^\/tmp\/agentcode-nb-[a-zA-Z0-9]+$/.test(root));
const actual=ssh('hostname');
const path=root+'/hello.ipynb';
ssh('cat > '+path,JSON.stringify({cells:['x=42','import socket,sys,os;print(socket.gethostname(),sys.executable,os.getcwd(),x)'].map(code=>({cell_type:'code',metadata:{},source:[code],outputs:[],execution_count:null})),metadata:{kernelspec:{name:'agentcode-local',display_name:'agentcode (Python)',language:'python'},language_info:{name:'python'}},nbformat:4,nbformat_minor:4}));
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1630,height:920}});
p.setDefaultTimeout(18000);
try{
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
 if(await select.isVisible()){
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
   assert(out.text.join('').includes(actual+' '));assert(out.text.join('').includes(root+' 42'));
   console.log('PASS SSH notebook UI');break;
  }
  if(i===17)throw Error('No SSH result');
 }
}finally{
 await p.screenshot({path:'dist/ssh-nb.png'});
 await browser.close();ssh('rm -f '+path+'; rmdir '+root+' 2>/dev/null || true');
}
