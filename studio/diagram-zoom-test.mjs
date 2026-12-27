import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
const before=process.argv.includes('--before');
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
 if(/\/diagram\.(js|css)$/.test(url.pathname))return r.fulfill({path:path.join(before?'dist/wheel-baseline':'.',path.basename(url.pathname))});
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
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Performance.enable');
 const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(v=>[v.name,v.value]));
 const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 const region=page.locator('.diagramView');
 const controls=page.locator('.diagramBar button');
 const actual=()=>region.locator('img').evaluate(n=>n.getBoundingClientRect().width);
 await frames();
 const first=await actual();
 const box=await region.boundingBox(),x=box.x+box.width*.55,y=box.y+box.height*.53;
 const wheel=async(delta,ctrl=true)=>cdp.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY:delta,modifiers:ctrl?2:0});
 await page.evaluate(()=>{
  window.wheels=[];
  window.addEventListener('wheel',e=>setTimeout(()=>window.wheels.push([e.ctrlKey,e.defaultPrevented])),{capture:true,passive:true});
 });
 await wheel(-120);
 await page.waitForFunction(()=>window.wheels.length>0);
 await frames();
 const growth=(await actual())/first;
 const forwarded=await page.evaluate(()=>window.wheels);
 console.log('Ctrl+wheel',forwarded,'scale factor',growth);
 if(!before){
  assert(growth>1.05);
  assert.deepEqual(forwarded,[[true,true]]);
  await wheel(120);
  await page.waitForFunction(()=>window.wheels.length>1);
  await frames();
  assert(Math.abs((await actual())-first)<1);
  await wheel(100,false);
  await page.waitForFunction(()=>document.querySelector('.diagramView').scrollTop>0);
  await frames();
  assert(Math.abs((await actual())-first)<1);
 }
 await controls.nth(1).click();
 await frames();
 // 24 bursts, 6 rapid zoom actions per frame. Measure actual engine layout and scripting.
 async function measure(kind){
  const start=await metrics();
  const values=await page.evaluate(async kind=>{
   const area=document.querySelector('.diagramView'),img=area.querySelector('img');
   const bar=document.querySelectorAll('.diagramBar button');
   const frame=()=>new Promise(r=>requestAnimationFrame(r));
   const pos=area.getBoundingClientRect(),h=area.offsetHeight;
   let writes=0;
   const changes=new MutationObserver(ms=>{writes+=ms.length;});
   changes.observe(img,{attributes:true,attributeFilter:['style']});
   const times=[],sizes=[];
   await frame();
   for(let i=0;i<24;i++){
    const t=performance.now();
    for(let j=0;j<6;j++){
     if(kind==='button')bar[i%2===0?2:0].click();
     else area.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,clientX:pos.x+160,clientY:pos.y+180,deltaY:i%2===0?-32:32,cancelable:true,bubbles:true}));
    }
    times.push(performance.now()-t);
    await frame();
    sizes.push(img.getBoundingClientRect().width);
   }
   await frame();
   changes.disconnect();
   return {writes,handlerMs:+times.reduce((a,b)=>a+b).toFixed(2),p95Ms:+times.sort((a,b)=>a-b)[22].toFixed(2),
     zoomed:sizes[0]>sizes[1],heightChange:area.offsetHeight-h};
  },kind);
  const end=await metrics();
  return {...values,layouts:end.LayoutCount-start.LayoutCount,layoutMs:+((end.LayoutDuration-start.LayoutDuration)*1000).toFixed(2)};
 }
 const buttons=await measure('button');
 console.log('buttons',buttons);
 assert(buttons.zoomed);
 if(!before){
  assert(buttons.writes<=30);
  assert.equal(buttons.heightChange,0);
  await controls.nth(1).click();
  await frames();
  const wheelResults=await measure('wheel');
  console.log('wheel',wheelResults);
  assert(wheelResults.zoomed&&wheelResults.writes<=30&&wheelResults.heightChange===0);
  await controls.nth(3).click();
  const full=page.locator('.diagramModal .diagramView');
  await full.waitFor();
  await frames();
  const initial=await full.locator('img').evaluate(n=>n.getBoundingClientRect().width);
  await full.evaluate(n=>{const rect=n.getBoundingClientRect();n.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2,ctrlKey:true,bubbles:true,cancelable:true}));});
  await frames();
  assert(await full.locator('img').evaluate((n,w)=>n.getBoundingClientRect().width>w,initial));
  await page.keyboard.press('Escape');
  await page.locator('.diagramModal').waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
 }
 fs.writeFileSync('dist/diagram-zoom-'+(before?'before':'after')+'.json',JSON.stringify({forwarded,growth,buttons}));
}finally{await browser.close()}
