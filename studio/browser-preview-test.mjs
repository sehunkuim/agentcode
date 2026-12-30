import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
const path='/views/test?id=one&id=two&q=AbC';
const server=http.createServer((req,res)=>{
 if(req.url!==path){res.writeHead(404);res.end('Not found');return;}
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><title>AgentCode test</title><body>Loopback preview works</body></html>');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port+path+'#demo';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1440,height:870}});
const errors=[];p.setDefaultTimeout(27000);p.on('pageerror',e=>errors.push(e.message));
try{
 await prepareWorkbench(p);
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=x=>ws.send(JSON.stringify(x));
  if(r.op==='list')send({list:[]});
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
  if(r.op==='send')send({selected:'web'});
  if(r.op==='get')send({history:{host:r.host,root:r.root,id:'web',agent:r.agent,running:false,turns:[{time:Date.now(),id:'u',prompt:'url',answer:url,changes:[],activities:{}}]}});
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');await p.fill('#draft','localhost');await p.press('#draft','Enter');
 await p.click('a.webLink');
 const popup=p.waitForEvent('popup');
 await p.click('#openExternal');
 const tab=await popup;
 await tab.waitForURL(url);
 assert.equal(await tab.locator('body').innerText(),'Loopback preview works');
 await tab.close();
 console.log('PASS external browser tab loads real loopback page');
 await p.click('a.webLink');await p.click('#openInIDE');
 for(let i=0;i<65&&!p.frames().find(f=>f.url().startsWith(url.split("#")[0]));i++)await p.waitForTimeout(250);
 const frame=p.frames().find(f=>f.url().startsWith(url.split("#")[0]));
 assert(frame,'Loopback web page did not open in the editor');
 assert.equal(await frame.locator('body').innerText(),'Loopback preview works');
 assert.equal(frame.url(),url);
 console.log('PASS actual integrated browser loads loopback content including path, query and hash');
 // Simulate the WebView2 host without exposing its bridge to the preview.
 await p.addInitScript(()=>{
  if(window!==top)return;
  window.previewCalls=[];
  window.agentcodeNativeBrowser=true;
  window.chrome.webview=Object.assign(new EventTarget(),{postMessage(value){
   if(String(value).startsWith('agentcode.browser|'))window.previewCalls.push(value.split('|'));
  }});
 });
 await p.evaluate(()=>window.commands.executeCommand('workbench.action.closeActiveEditor'));
 await p.reload();
 await p.waitForFunction(()=>window.commands?.executeCommand && !!document.querySelector('#draft'));
 await p.evaluate(url=>window.commands.executeCommand('simpleBrowser.show',url),url);
 // Locator handlers run during actions. A passive wait alone can leave
 // the workbench trust prompt in front of the preview after reload.
 for(let n=0;n<60;n++){
  await p.locator('#draft').click({trial:true,timeout:3000});
  if(await p.evaluate(()=>window.previewCalls.some(x=>x[2]==='bounds')))break;
  await p.waitForTimeout(200);
 }
 const calls=await p.evaluate(()=>window.previewCalls);
 const open=calls.find(x=>x[2]==='open'), bounds=calls.find(x=>x[2]==='bounds');
 assert.equal(open[3],url);
 assert.equal(open[1],bounds[1]);
 const [x,y,right,bottom]=bounds[3].split(',').map(Number);
 assert(x>0&&y>0&&right>x&&bottom>y&&right<=100000&&bottom<=100000);
 assert(!p.frames().some(f=>f.url()===url),'desktop preview must not use an iframe');
 const toolbar=p.frames().find(f=>f.url().includes('/fake.html')&&f.parentFrame()?.url().includes('vscode.simple-browser'));
 assert(toolbar,'simple browser toolbar');
 await p.evaluate(()=>document.body.classList.add('workspaceAway'));
 await p.waitForFunction(()=>window.previewCalls.at(-1)[2]==='hide');
 await p.evaluate(()=>document.body.classList.remove('workspaceAway'));
 await p.waitForFunction(()=>window.previewCalls.at(-1)[2]==='bounds');
 await toolbar.locator('.reload-button').click();
 await p.waitForFunction(url=>window.previewCalls.some(x=>x[2]==='reload'&&x[3]===url),url);
 await p.evaluate(()=>window.commands.executeCommand('workbench.action.closeActiveEditor'));
 await p.waitForFunction(()=>window.previewCalls.some(x=>x[2]==='close'));
 console.log('PASS isolated desktop browser routing, bounds, reload and disposal');
}catch(e){
 console.log(errors,p.frames().map(f=>f.url().split('?')[0].slice(0,90)),await p.locator('#popup').textContent(),await p.locator('.tabs-container').first().innerText({timeout:500}).catch(()=>''));
 await p.screenshot({path:'dist/browser-test.png'});throw e;
}finally{await b.close();server.close();}
