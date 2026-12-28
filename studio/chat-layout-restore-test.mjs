// Exercise prewarmed workspace slots without starting SSH, terminals, or agents.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const ui=await browser.newContext({viewport:{width:1600,height:900}});
const origin='http://127.0.0.1:4173/';
await ui.route('**/*',r=>{
 if(r.request().url()===origin+'chat-layout.js')return r.fulfill({path:'chat-layout.js'});
 return r.fulfill({contentType:'text/html',body:'<div id="split"></div><div id="agents"><header><strong>Chat</strong><span id="place">Session title</span><button id="more"></button></header></div>'});
});
async function mount({host='atlas',root='/work',botId,background=false}={}){
 const p=await ui.newPage();
 await p.goto(origin);
 await p.evaluate(async ({host,root,botId,background})=>{
  const {chatLayout}=await import('/chat-layout.js');
  const $=id=>document.getElementById(id);
  localStorage.width='420';
  localStorage.dualWidth='950';
  window.layout=chatLayout({$,active:{host,root},slot:{botId,background}});
 },{host,root,botId,background});
 return p;
}
const state=p=>p.evaluate(()=>[document.getElementById('chatDock').style.width,
 document.getElementById('splitChat').getAttribute('aria-pressed'),
 document.getElementById('chatSash')?.getAttribute('aria-valuenow')]);
try{
 const a=await mount();
 await a.click('#splitChat');
 assert.equal(await a.locator('#agents header').innerText(),'Session title');
 await a.locator('#chatSash').press('ArrowRight');
 assert.deepEqual(await state(a),['950px','true','55']);
 await a.close();
 for(const opts of [{host:'nova'},{root:'/other'},{botId:'review'}]){
  const separate=await mount(opts);
  assert.deepEqual(await state(separate),['420px','false',undefined]);
  await separate.click('#splitChat');
  assert.deepEqual(await state(separate),['950px','true','50']);
  await separate.click('#splitChat');
  await separate.close();
 }
 const warm=await mount({background:true});
 assert.equal(await warm.locator('#secondChat').count(),0);
 await warm.evaluate(()=>window.layout.restore());
 assert.deepEqual(await state(warm),['950px','true','55']);
 await warm.click('#splitChat');
 await warm.close();
 assert.deepEqual(await state(await mount()),['420px','false',undefined]);
 console.log('PASS prewarmed SSH layout, host/folder/bot isolation, split ratio and explicit close');
}finally{await browser.close()}
