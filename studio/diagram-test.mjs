import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import path from 'node:path';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1050,height:760}});
page.setDefaultTimeout(15000);
const unexpected=[],errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error')console.log('console',m.text().slice(0,140));});
await page.route('**/*',r=>{
 const url=new URL(r.request().url());
 if(url.host!=='127.0.0.1:4173'){unexpected.push(url.href);return r.abort();}
 if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><style>body{display:block} #agents{width:520px!important;height:750px}</style><div id="agents"><article class="turn"><div class="body"><div id="demo"></div></div></article></div><script type="module">import {mountDiagram} from "/out/diagram/diagram.js";window.draw=text=>{window.stopDiagram?.();window.stopDiagram=mountDiagram(document.querySelector("#demo"),text)}</script>'});
 if(url.pathname==='/style.css'||url.pathname.startsWith('/out/diagram/'))return r.fulfill({path:path.join(url.pathname==='/style.css'?'.':'dist',url.pathname)});
 return r.fulfill({status:404,body:''});
});
import {flow} from './diagram-fixture.mjs';
try{
 await page.goto('http://127.0.0.1:4173/');
 await page.waitForFunction(()=>window.draw);
 const draw=async(text,ok=true)=>{
  await page.evaluate(t=>window.draw(t),text);
  await page.waitForFunction(()=>document.querySelector('.diagramView img')?.naturalWidth>0||document.querySelector('.diagramMessage')?.textContent.includes('없습니다'));
  assert.equal(await page.locator('.diagramView img').count(),Number(ok),await page.locator('#demo').innerText());
 };
 await draw(flow);
 await page.locator('#demo').screenshot({path:'dist/diagram-test.png'});
 const width=()=>page.locator('#demo img').evaluate(n=>new Promise(resolve=>requestAnimationFrame(()=>resolve(n.getBoundingClientRect().width))));
 const original=await width();
 await page.getByRole('button',{name:'확대'}).click();
 assert((await width())>original);
 await page.getByRole('button',{name:'너비에 맞추기'}).click();
 assert.equal(await width(),original);
 await page.getByRole('button',{name:'전체 화면으로 보기'}).click();
 await page.locator('.diagramModal img').waitFor();
 await page.keyboard.press('Escape');
 await page.locator('.diagramModal').waitFor({state:'detached'});
 await draw('sequenceDiagram\n 사용자->>서버: 요청\n 서버-->>사용자: 완료');
 await draw('graph LR\n A["<img src=\'https://bad.invalid/s\' onerror=\'top.x=1\'>"] --> B\n click B "https://bad.invalid/link"');
 assert(!await page.evaluate(()=>!!window.x));
 assert.deepEqual(unexpected,[]);
 await draw('flowchart TD\n  A[unclosed',false);
 await page.evaluate(()=>{document.documentElement.style.colorScheme='light';window.dispatchEvent(new Event('studioTheme'));});
 await draw('graph LR\nA --> B');
 await page.evaluate(()=>window.stopDiagram());
 await page.evaluate(()=>{
  const child=document.createElement('iframe');child.id='second';child.width=280;child.src='/';document.body.prepend(child);
 });
 const child=await (await page.locator('#second').elementHandle()).contentFrame();
 await child.waitForFunction(()=>window.draw);
 await child.evaluate(t=>window.draw(t),flow);
 await child.getByRole('button',{name:'전체 화면으로 보기'}).click();
 await page.locator('.diagramModal img').waitFor();
 assert((await page.locator('.diagramModal').boundingBox()).width>800);
 const modal=page.locator('.diagramModal .diagramView');
 const initial=await modal.locator('img').evaluate(n=>n.getBoundingClientRect().width);
 assert(await modal.evaluate(n=>!n.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true}))));
 await page.waitForFunction(w=>document.querySelector('.diagramModal img').getBoundingClientRect().width>w,initial);
 await child.evaluate(()=>window.stopDiagram());
 await page.locator('.diagramModal').waitFor({state:'detached'});
 assert.deepEqual(errors,[]);
 console.log('PASS Mermaid with screenshot flowchart, Korean/br labels, zoom, full view, sequence, isolated links, malformed source, light/dark and cleanup');
}finally{await browser.close()}

