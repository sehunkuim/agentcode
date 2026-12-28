import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1630,height:920}});
page.setDefaultTimeout(24000);
const errors=[],packets=[];
page.on('pageerror',e=>errors.push(e.stack));
const session={host:'alpha',root:'/sandbox',id:'shown',agent:'codex',running:false,time:Date.now()};
const answer='[Dashboard](http://127.0.0.1:8080/app?q=1#chart)\n\nPlain localhost:8080/test.py and \x60http://127.0.0.1:8080\x60.\n\nhttps://example.com/docs\n\n\x60\x60\x60bash\ncurl http://localhost:8080\n\x60\x60\x60';
try{
 await prepareWorkbench(page);
 await page.addInitScript(s=>{
  sessionStorage.workspace=JSON.stringify({host:s.host,root:s.root});sessionStorage.chatId=s.id;
 },session);
 await page.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op==='init')return r.fulfill({json:{...await (await r.fetch()).json(),hosts:['Local','alpha'],profileChat:true}});
  const result={info:{root:session.root,reviewWrite:true},git:{files:[],branches:[]},stat:{type:2,mtime:1,ctime:1,size:0},list:[],cliStatus:{codex:true}};
  return r.fulfill({json:req.op==='launch'?{error:'Test only'}:{value:result[req.op]||{}}});
 });
 await page.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[session]});
  if(r.op==='threads')send({threads:[],agent:r.agent,historyRequest:r.historyRequest});
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
  if(r.op==='get')send({history:{...session,turns:[{id:'link',time:session.time,prompt:'open server',answer,changes:[],activities:{}}]}});
 }));
 await page.routeWebSocket(/\/ports$/,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);packets.push(r);
  if(r.op==='forward')setTimeout(()=>ws.send(JSON.stringify({id:r.id,localPort:18080,webPort:18081})),5500);
 }));
 await page.goto('http://127.0.0.1:4173');
 await page.waitForSelector('#turn-link');
 const links=page.locator('#turn-link a.webLink');
 assert.equal(await links.count(),4);
 assert.equal(await page.locator('#turn-link a.sourceLink').count(),0);
 assert.equal(packets.length,0);
 const ports=page.locator('.part.panel [role=tab]').filter({hasText:/^Ports/i}).first();
 await ports.waitFor({state:'attached'});
 await links.first().click();
 await page.context().route('http://127.0.0.1:18081/**',route=>route.fulfill({body:'PORT_OK',contentType:'text/html'}));
 const popup=page.waitForEvent('popup');
 await page.click('#openExternal');
 const tab=await popup;
 await tab.waitForURL('http://127.0.0.1:18081/app?q=1#chart');
 assert.equal(await tab.innerText('body'),'PORT_OK');
 assert.equal(await tab.evaluate(()=>window.opener),null);
 await tab.close();
 await page.evaluate(()=>{
  window.opened=[];
  window.open=href=>href==='about:blank'
   ?{document:{body:{}},location:{replace:url=>window.opened.push(url)},close(){}}
   :window.opened.push(href);
 });
 assert.equal(packets[0].browser,true);assert.equal(packets[0].host,session.host);assert.equal(packets[0].port,8080);
 await links.nth(1).click();await page.click('#openExternal');
 await page.waitForFunction(()=>window.opened.length===1);
 assert.equal((await page.evaluate(()=>window.opened))[0],'http://127.0.0.1:18081/test.py');
 await links.last().click();await page.click('#openExternal');
 assert.equal(packets.filter(x=>x.op==='forward').length,1);
 assert.equal((await page.evaluate(()=>window.opened))[1],'https://example.com/docs');
 if(!await ports.isVisible())await page.evaluate(()=>window.commands.executeCommand('workbench.action.togglePanel'));
 await ports.click();
 await page.locator('.part.panel').getByText(/18081/).first().waitFor();
 const address=page.locator('.part.panel .ports-view-actionbar-cell-localaddress .label-name').first();
 await address.click();
 await page.waitForFunction(()=>window.opened.length===3);
 assert.equal((await page.evaluate(()=>window.opened))[2],'http://127.0.0.1:18081/');
 await address.click({modifiers:['Control']});
 await page.waitForFunction(()=>window.opened.length===4);
 assert.equal((await page.evaluate(()=>window.opened))[3],'http://127.0.0.1:18081/');
 assert.equal(packets.filter(x=>x.op==='forward').length,1);
 await page.evaluate(()=>window.commands.executeCommand('studio.closedPort','127.0.0.1',8080));
 await page.waitForTimeout(400);
 assert(packets.find(r=>r.op==='close'));
 assert.deepEqual(errors,[]);
 console.log('PASS SSH Ports tab, Markdown + plain + inline URLs, port collision, reuse, local-only, manual close');
}catch(e){
 console.log(errors,packets,await page.evaluate(()=>[...document.querySelectorAll('.part.panel [role=tab]')].map(x=>x.innerText)),
  (await page.locator('#turn-link').innerText({timeout:600}).catch(()=>'')),await page.locator('#popup').innerText({timeout:500}).catch(()=>''));
 await page.screenshot({path:'dist/ports-error.png'});
 throw e;
}finally{await browser.close();}
