// Real composer, synthetic CLI replies. Never send a prompt to a live provider.
import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1380,height:925}});
p.setDefaultTimeout(32000);
const errors=[],sent=[],requests=[];
p.on('pageerror',e=>errors.push(e.message));
const gpt={model:'retired',models:[{id:'gpt-one',label:'GPT One'},{id:'gpt-two',label:'GPT Two',selected:true}]};
const agy={models:[
 {id:'gemini-first',label:'Gemini First',efforts:['high','low'],variants:{high:'gemini-first-high',low:'gemini-first-low'},default:'high'},
 {id:'gemini-second',label:'Gemini Second',efforts:['medium','high'],variants:{medium:'gemini-second-medium',high:'gemini-second-high'},default:'medium'}
],identity:{label:'private-fixture@example.net'},quota:[],plugins:[{name:'private-plugin'}]};
let automatic=true;
try{
 await prepareWorkbench(p);
 await p.addInitScript(()=>{localStorage.width='440'});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op!=='init')return route.continue();
  const j=await(await route.fetch()).json();
  return route.fulfill({json:{...j,hosts:['Local'],profileChat:true}});
 });
 await p.routeWebSocket(mockChat,ws=>{
  let foreground=false;
  const send=m=>ws.send(JSON.stringify(m));
  ws.onMessage(data=>{
   const r=JSON.parse(data);
   if(r.op==='list'){foreground=true;send({list:[],profiles:true})}
   if(r.op==='catalog'){
    const respond=c=>send({agent:r.agent,catalog:c,catalogRequest:r.catalogRequest});
    if(!foreground)return send({agent:r.agent,catalog:{models:[]}});
    requests.push({r,respond,send});
    if(automatic)respond(r.agent==='agy'?agy:gpt);
   }
   if(r.op==='send')sent.push(r);
  });
 });
 const waitModel=value=>p.waitForFunction(v=>document.querySelector('#model')?.value===v,value);
 const menu=p.locator('#composerMenu');
 const choose=async(id,value)=>{
  await p.click('#'+id+'Picker');
  await menu.locator('[data-value="'+value+'"]').click();
 };
 const next=async n=>{
  for(let i=0;i<175&&requests.length<=n;i++)await p.waitForTimeout(100);
  assert(requests.length>n,'Missing catalog request '+n);
  return requests.at(-1);
 };
 await p.goto('http://127.0.0.1:4173');
 await waitModel('gpt-two');
 await p.waitForTimeout(2200);
 await p.locator('#draft').click();
 await p.selectOption('#agent','agy');
 await waitModel('gemini-first');
 assert.equal(await p.inputValue('#effort'),'high');
 await choose('model','gemini-second');
 await choose('effort','high');
 const cache=await p.evaluate(()=>localStorage.getItem('agentcode.models.v1'));
 assert(!cache.includes('private-'));
 assert(cache.includes('Gemini Second'));
 const stale=requests.at(-1);
 automatic=false;
 await p.click('#modelPicker');
 const before=requests.length;
 await menu.getByRole('button',{name:'모델 다시 불러오기'}).click();
 const req=await next(before);
 assert.equal(await p.inputValue('#model'),'gemini-second');
 req.respond({models:[]});
 await p.waitForFunction(()=>document.getElementById('modelPicker').dataset.catalog==='stale');
 assert.equal(await p.inputValue('#model'),'gemini-second');
 assert.equal(await p.inputValue('#effort'),'high');
 assert(await menu.isVisible());
 const retry=await next(before+1);
 assert(retry.r.reload);
 retry.respond({...agy,models:[...agy.models,{id:'added',label:'New arrival'}]});
 await p.waitForFunction(()=>!!document.querySelector('#composerMenu [data-value=added]'));
 assert(await menu.isVisible());
 stale.respond({models:[{id:'wrong',label:'Retired'}]});
 await p.waitForTimeout(140);
 assert.equal(await p.inputValue('#model'),'gemini-second');
 assert.equal(await p.inputValue('#effort'),'high');
 assert(!await p.locator('#model option[value=wrong]').count());
 await p.keyboard.press('Escape');
 const reload=requests.length;
 await p.reload();
 await waitModel('gemini-second');
 const restored=await next(reload);
 assert.equal(restored.r.agent,'agy');
 assert.equal(await p.inputValue('#effort'),'high');
 restored.respond(agy);
 await p.waitForFunction(()=>document.getElementById('modelPicker').dataset.catalog==='ready');
 await p.click('#modelPicker');
 await menu.locator('[data-value="gemini-second"]').waitFor();
 await p.screenshot({path:'dist/model-sync.png',clip:await menu.boundingBox()});
 await p.keyboard.press('Escape');
 await p.fill('#draft','sample');
 await p.press('#draft','Enter');
 for(let i=0;i<30&&!sent.length;i++)await p.waitForTimeout(100);
 assert.equal(sent[0]?.model,'gemini-second-high');
 assert.equal(sent[0].effort,undefined);
 assert.deepEqual(errors,[]);
 console.log('PASS CLI defaults, variants, auto retry, cached reload, live menu, late response, exact outgoing ID and safe cache');
}catch(e){console.log(errors,requests.map(x=>x.r.agent),await p.locator('#modelPicker').textContent().catch(()=>''));throw e}
finally{await browser.close()}
