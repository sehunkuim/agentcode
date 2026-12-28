import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><title>AgentCode test</title><body>Loopback preview works</body></html>');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port+'/views/test?q=AbC#demo';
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
 assert.equal(new URL(frame.url()).hash,'#demo');
 console.log('PASS actual integrated browser loads loopback content including path, query and hash');
}catch(e){
 console.log(errors,p.frames().map(f=>f.url().split('?')[0].slice(0,90)),await p.locator('#popup').textContent(),await p.locator('.tabs-container').first().innerText({timeout:500}).catch(()=>''));
 await p.screenshot({path:'dist/browser-test.png'});throw e;
}finally{await b.close();server.close();}
