// Exercise the real workbench's Ports model with isolated SSH and chat adapters.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mockChat,prepareWorkbench} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1580,height:930}});
p.setDefaultTimeout(18000);
const requests=[], errors=[];
let collide=false;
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
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/api',async r=>{
  const {op,root}=r.request().postDataJSON();
  if(op==='init'){
   const json=await(await r.fetch({url:'http://127.0.0.1:4173/api',method:'POST',postData:{op:'init'}})).json();
   return r.fulfill({json:{...json,hosts:['Local','alpha','beta'],profileChat:true}});
  }
  const value={info:{root:root||'/sandbox'},git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[op]||{};
  return r.fulfill({json:op==='launch'?{error:'fixture only'}:{value}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent,catalogRequest:r.catalogRequest});
  if(r.op==='list')send({list:[]});
  if(r.op==='threads')send({threads:[],agent:r.agent,historyRequest:r.historyRequest});
 }));
 await p.routeWebSocket(/\/ports$/,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);
  if(r.op!=='forward')return;
  requests.push(r);
  if(collide&&r.localPort===18080)return ws.send(JSON.stringify({id:r.id,error:'로컬 포트를 사용할 수 없습니다. 다른 포트를 선택하세요.'}));
  ws.send(JSON.stringify({id:r.id,localPort:r.port===8080?(collide?28080:18080):r.port}));
 }));
 await p.addInitScript(()=>{
  if(window!==top)return;
  sessionStorage.workspace=JSON.stringify(JSON.parse(localStorage.fixture||'{"host":"alpha","root":"/first"}'));
 });
 const current=(host,root)=>p.evaluate(w=>localStorage.fixture=JSON.stringify(w),{host,root});
 const key='agentcode.forwardedPorts.v1:alpha';
 const rows=()=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)||'[]'),key);
 const ready=async()=>{await p.waitForSelector('#welcome');await p.waitForFunction(()=>window.commands&&window.studioPorts);};
 const visible=async port=>{
  const tab=p.locator('.part.panel [role=tab]').filter({hasText:/^Ports/i}).first();
  await tab.waitFor({state:'attached'});
  if(!await tab.isVisible())await p.evaluate(()=>window.commands.executeCommand('workbench.action.togglePanel'));
  await tab.click();
  await p.locator('.part.panel').getByText(new RegExp(String(port))).first().waitFor();
 };
 await p.goto('http://127.0.0.1:4173/');
 await ready();
 await p.evaluate(()=>window.studioPorts.forward(8080,'http'));
 await p.evaluate(()=>window.studioPorts.forward(9443,'https'));
 assert.equal(requests.length,2);
 assert.equal((await rows()).find(x=>x.port===9443)?.protocol,'https');
 await current('beta','/first');await p.reload();await ready();
 assert.equal((await rows()).length,2);
 assert.equal(requests.length,2,'an unrelated alias or preloaded frame restored the tunnels');
 await current('alpha','/second');await p.reload();await ready();await visible(18080);
 assert.equal(requests.length,4);
 assert(requests.every(r=>r.host==='alpha'));
 assert.equal(requests.findLast(r=>r.port===8080).localPort,18080);
 assert.equal(requests.findLast(r=>r.port===9443).browser,false);
 await p.evaluate(()=>window.commands.executeCommand('studio.closedPort','127.0.0.1',9443));
 await p.waitForFunction(k=>JSON.parse(localStorage[k]).length===1,key);
 console.log('PASS alias isolation, restore across folders, local port preference, HTTPS, Ports view, manual stop');
 collide=true;
 await p.reload();await ready();await visible(28080);
 assert.equal(requests.length,6);
 assert.equal(requests.at(-2).localPort,18080);
 assert.equal(requests.at(-1).localPort,undefined);
 assert.deepEqual(await rows(),[{port:8080,protocol:'http',localPort:28080}]);
 await p.evaluate(()=>window.commands.executeCommand('studio.closedPort','127.0.0.1',8080));
 await p.waitForFunction(k=>!localStorage.getItem(k),key);
 await p.reload();await ready();
 assert.equal(requests.length,6,'stopped tunnels must stay removed');
 assert.deepEqual(errors,[]);
 console.log('PASS collision fallback, updated cache and stopped ports stay closed on reload');
}catch(e){console.error(requests.map(({host,port,browser,localPort})=>({host,port,browser,localPort})),errors.slice(-2),await p.evaluate(()=>[document.body.dataset.workspaceHost,localStorage['agentcode.forwardedPorts.v1:alpha']]));throw e}
finally{await browser.close()}
