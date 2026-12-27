import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1540,height:850}});
p.setDefaultTimeout(16500);
const errors=[];
p.on('pageerror',e=>{console.log(e.stack?.slice(0,250));errors.push(e.message)});
try{
 await prepareWorkbench(p);
 await p.addInitScript(()=>{localStorage.width='540'});
 await p.route('**/api',async r=>{
  if(r.request().postDataJSON()?.op!=='init')return r.continue();
  const json=await (await r.fetch()).json();json.hosts=['Local'];
  return r.fulfill({json});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data);
  if(r.op==='list')ws.send(JSON.stringify({profiles:true,list:[]}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{model:'demo',effort:'medium',quota:[{minutes:10080,used:31}],models:[{id:'demo',label:r.agent==='agy'?'Gemini Neon':'GPT-6.3-Astra',efforts:['low','medium','high'],tiers:[{id:'fast',name:'Fast'}]},{id:'long',label:'Extra Long Model Display Name'}]}}));
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#tierPicker');
 const shot=async name=>{
  const area=await p.locator('#compose').boundingBox();
  await p.screenshot({path:'dist/composer-'+name+'.png',clip:{x:area.x-7,y:area.y-245,width:area.width+14,height:area.height+255}});
 };
 await p.locator('#draft').focus();
 await p.addStyleTag({content:'.notifications-toasts {visibility:hidden!important}'});
 await p.locator('#agents').screenshot({path:'dist/composer-full.png'});
 const layout=async()=>{
  const result=await p.locator('#compose').evaluate(form=>{
   const buttons=Array.from(form.querySelectorAll('.inputbar button')).filter(e=>e.offsetWidth);
   const rects=buttons.map(b=>b.getBoundingClientRect());
   const bar=form.querySelector('.inputbar').getBoundingClientRect();
   return {width:form.offsetWidth,height:form.offsetHeight,bar:bar.height,problems:buttons.filter((b,i)=>{
    const r=rects[i];return r.width<20||r.left<bar.left-1||r.right>bar.right+1||i&&r.left<rects[i-1].right-.5;
   }).map(b=>b.id)};
  });
  console.log(result);assert.deepEqual(result.problems,[]);assert(result.bar<=30);
  assert(result.height<85);
 };
 await layout();
 for(const [id,label] of [['agent','Codex'],['mode','Full Permissions']]){
  const btn=p.locator('#'+id+'Picker');assert((await btn.getAttribute('aria-label')).includes(label));
  assert((await btn.getAttribute('title')).includes(label));assert.equal(await btn.innerText(),'');
 }
 assert(!await p.isVisible('#quota'));
 await p.click('#meter');
 assert.match(await p.textContent('#popup'),/69%/);
 await p.keyboard.press('Escape');
 assert.equal(await p.inputValue('#mode'),'full');
 await p.selectOption('#mode','edit');
 await p.click('#modePicker');
 if(!await p.locator('#composerMenu:popover-open').isVisible())await p.click('#modePicker');
 await p.waitForSelector('#composerMenu:popover-open');
 await shot('mode');
 await p.click('#composerMenu [data-value=full]');
 await p.waitForSelector('#decision');
 assert.equal(await p.inputValue('#mode'),'edit');
 await p.keyboard.press('Escape');
 await p.click('#agentPicker');
 await shot('agent');
 assert(await p.locator('#composerMenu img').evaluateAll(img=>img.length===3&&img.every(i=>i.naturalWidth>0)));
 await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter');
 assert.equal(await p.inputValue('#agent'),'claude');
 await p.click('#effortPicker');await p.click('#composerMenu [data-value=high]');
 assert.equal(await p.inputValue('#effort'),'high');
 await p.click('#tierPicker');await p.keyboard.press('Escape');
 await p.selectOption('#agent','agy');
 await p.waitForFunction(()=>document.querySelector('#modelPicker').textContent.includes('Gemini Neon'));
 assert.equal(await p.inputValue('#mode'),'full');
 await p.waitForFunction(()=>document.getElementById('modePicker').dataset.value==='full');
 await p.click('#effortPicker');await p.click('#composerMenu [data-value=high]');
 await p.fill('#draft','아마 우리 차별점이\n다른 논문들은 1. 텍스트 인코더만 학습함.');
 await p.locator('#compose').screenshot({path:'dist/composer-compact-agy.png'});
 await p.click('#modelPicker');await p.click('#composerMenu [data-value=long]');
 await p.fill('#draft','테스트');
 for(const w of [480,400,350,315,265]){
  await p.evaluate(w=>{const node=document.getElementById('agents');node.style.setProperty('width',w+'px','important');node.style.setProperty('max-width',w+'px','important');},w);
  await p.waitForTimeout(100);
  const sizes=await p.locator('#compose').evaluate(n=>[n.clientWidth,n.scrollWidth]);
  await layout();
  assert(sizes[1]<=sizes[0]+1);
  if(w===315)await shot('compact');
  if(w===265)await p.locator('#compose').screenshot({path:'dist/composer-265.png'});
 }
 assert.deepEqual(errors,[]);
 console.log('PASS provider artwork, keyboard selection, permission guard, effort and speed, narrow sizes');
}finally{await b.close()}
