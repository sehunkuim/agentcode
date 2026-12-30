// Native Local Markdown webview smoke check. No user profiles or actual chat requests.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
const profile=fs.mkdtempSync(path.resolve('dist/md-browser-'));
import {spawn,spawnSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const src=fs.readFileSync('extension-host.mjs','utf8').replace("path.join(process.env.LOCALAPPDATA,'agentcode','host')","process.env.MD_TEST_PROFILE").replaceAll('4176','4696').replaceAll('4175','4695');
if(!src.includes('const home=process.env.MD_TEST_PROFILE;'))throw Error('Expected isolated runtime');
fs.writeFileSync('dist/mock-md.mjs',src);
const host=spawn(process.execPath,['dist/mock-md.mjs'],{windowsHide:true,stdio:'inherit',env:{...process.env,MD_TEST_PROFILE:profile}});
const root=path.join(profile,'workspace');
fs.mkdirSync(root);
fs.writeFileSync(path.join(root,'dot.svg'),'<svg width="24" height="24" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="12"/></svg>');
fs.writeFileSync(path.join(root,'README.md'),'# Preview check\n\n**Bold fixture**\n\n![dot](dot.svg)\n');
const browser=await chromium.launch({channel:'chrome'});
try{
 const p=await browser.newPage({viewport:{width:1600,height:980}});
 await prepareWorkbench(p);

 await p.route('**/out/app.js',r=>r.fulfill({path:'dist/out/app.js'}));

 await p.route('**/client.js',r=>r.fulfill({contentType:'text/javascript',body:fs.readFileSync('client.js','utf8').replaceAll('4176','4696')}));
 await p.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op!=='init')return r.continue();
  const json=await(await r.fetch()).json();json.hosts=['Local'];json.profileChat=true;json.root=root;
  return r.fulfill({json});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);if(r.op==='threads')ws.send(JSON.stringify({threads:[],historyRequest:r.historyRequest}));if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:[]}}));
  if(r.op==='list')ws.send(JSON.stringify({list:[]}));
 }));
 p.on('console',msg=>{if(msg.type()==='error'||/webview|markdown/i.test(msg.text()))console.log(msg.text().slice(0,240))});
 p.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url().split('?')[0].slice(0,150))});
 p.on('requestfailed',r=>console.log('failed',r.url().split('?')[0].slice(0,150),r.failure()));
 for(let i=0;i<70;i++){
  if(await fetch('http://127.0.0.1:4696/ready').then(r=>r.ok).catch(()=>false))break;
  await new Promise(done=>setTimeout(done,250));
 }
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.click('#draft');
 await p.evaluate(async ({root})=>{
   const uri=window.URI.from({scheme:'vscode-remote',authority:'127.0.0.1:4695',path:window.URI.file(root).path+'/README.md'});
   await window.commands.executeCommand('studio.openSource',uri);
 },{root});
 await p.waitForTimeout(1300);
 if(process.argv.includes('--command'))await p.evaluate(()=>window.commands.executeCommand('markdown.showPreviewToSide'));
 else {await p.keyboard.press('Control+k');await p.keyboard.press('v');}
 let rendered=false;
 for(let n=0;n<40&&!rendered;n++){
  await p.waitForTimeout(300);
  for(const frame of p.frames())if(await frame.locator('h1').filter({hasText:'Preview check'}).count())rendered=frame;
 }
 console.log('frames',p.frames().map(f=>f.url().split('?')[0].slice(0,100)));
 console.log('notifications',await p.locator('.notification-list-item-message').allTextContents());
 const view=p.locator('iframe.webview').first();
 async function verifyPaper(){
  // Computed iframe backgrounds are transparent even on the broken white canvas.
  const image=await view.screenshot();
  const background=await p.evaluate(async data=>{
   const bitmap=await createImageBitmap(await (await fetch('data:image/png;base64,'+data)).blob());
   const ctx=document.createElement('canvas').getContext('2d');
   ctx.drawImage(bitmap,0,0,1,1);
   return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
  },image.toString('base64'));
  const ink=await rendered.locator('h1').first().evaluate(h=>getComputedStyle(h).color.match(/\d+/g).slice(0,3).map(Number));
  const brightness=rgb=>rgb.reduce((v,c,i)=>v+[.2126,.7152,.0722][i]*(c/255<=.04045?c/3294.6:((c/255+.055)/1.055)**2.4),0);
  const [lo,hi]=[brightness(ink),brightness(background)].sort((a,b)=>a-b);
  console.log('Preview',background,ink,'contrast',((hi+.05)/(lo+.05)).toFixed(1));
  assert((hi+.05)/(lo+.05)>4.5);
 }
 await p.screenshot({path:'dist/md-probe.png'});
 assert(rendered,'Markdown preview did not render');
 await verifyPaper();
 await p.fill('#draft','/theme');await p.press('#draft','Enter');
 const input=p.locator('.quick-input-widget input:visible').first();
 await input.fill('Light 2026');
 await p.locator('.quick-input-widget .monaco-list-row').filter({hasText:'Light 2026'}).first().click();
 await p.waitForFunction(()=>document.documentElement.style.colorScheme==='light');
 await rendered.waitForFunction(()=>document.body.classList.contains('vscode-light'));
 await verifyPaper();
 await rendered.locator('strong').filter({hasText:'Bold fixture'}).first().waitFor();
 await rendered.waitForFunction(()=>document.querySelector('img[alt="dot"]')?.naturalWidth===24,null,{timeout:9000});
 fs.writeFileSync(path.join(root,'README.md'),'# Changed fixture\n');
 // VS Code can replace the inner document on a preview refresh.
 await view.contentFrame().locator('iframe#active-frame').contentFrame()
  .locator('h1').filter({hasText:'Changed fixture'}).waitFor({timeout:12000});
 console.log('PASS Markdown preview, relative SVG and live updates');
}finally{
 await browser.close();
 if(host.exitCode===null)spawnSync('taskkill',['/PID',String(host.pid),'/T','/F'],{windowsHide:true});
}
