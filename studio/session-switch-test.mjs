import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1440,height:900}});
const packets=[],sessions=new Map(),clients=new Map(),errors=[];
const legacy=process.argv.includes('--legacy');
const api=legacy?{}:{queueVersion:1};
page.setDefaultTimeout(30000);
page.on('pageerror',e=>errors.push(e.stack));
const reply=(ws,msg)=>ws.send(JSON.stringify(msg));
function update(s,answer,running){
 const turn=s.turns.at(-1);
 turn.answer=answer;s.running=running;
 for(const [ws,r] of clients)if(r.id===s.id)reply(ws,{session:s,turn});
}
try{
 await prepareWorkbench(page);
 await page.routeWebSocket(mockChat,ws=>{
  ws.onClose(()=>clients.delete(ws));
  ws.onMessage(data=>{
   const r=JSON.parse(data);packets.push(r);
   if(r.op==='list')reply(ws,{...api,list:[...sessions.values()]});
   if(r.op==='catalog')reply(ws,{agent:r.agent,catalog:{models:[]}});
   let s=sessions.get(r.id);
   if(r.op==='send'){
    if(!s){
     s={id:'s'+(sessions.size+1),host:r.host,root:r.root,agent:r.agent,turns:[],title:r.text,
      time:Date.now(),queue:[],options:{mode:'edit'}};
     sessions.set(s.id,s);
    }
    assert(!s.running);
    s.running=true;
    s.turns.push({id:s.id+'t'+s.turns.length,prompt:r.text,answer:'processing',time:Date.now(),
      tools:[],images:[],changes:[],activities:{},options:s.options});
    reply(ws,{selected:s.id});
   }
   if(r.op==='get'){
    clients.set(ws,r);
    if(r.observeOnly&&!legacy)reply(ws,{session:{id:s.id,running:s.running},turn:{}});
    else reply(ws,{...api,requestedId:r.id,history:s,...(legacy?{}:{queue:s.queue})});
   }
   if(r.op==='enqueue'){
    s.queue.push({...r,images:0});reply(ws,{queueSession:s.id,queue:s.queue});
   }
   if(r.op==='stop')update(s,'stopped',false);
  });
 });
 await page.goto('http://127.0.0.1:4173');
 await page.waitForSelector('#welcome');
 async function prompt(text){
  await page.fill('#draft',text);await page.press('#draft','Enter');
 }
 async function open(title,id){
  await page.click('#history');
  await page.locator('.historyRow').filter({hasText:title}).first().click();
  await page.waitForSelector('#turn-'+id+'t0');
  assert.equal(await page.textContent('#place'),title);
 }
 await prompt('Alpha task');await page.waitForSelector('#turn-s1t0');
 assert.equal(await page.textContent('#place'),'Alpha task');
 await prompt('Alpha followup');await page.waitForSelector('.queueRow');
 await page.fill('#draft','Alpha unsent');
 await page.setInputFiles('input[type=file]',{name:'fixture.png',mimeType:'image/png',
  buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
 await page.waitForSelector('#attachments img');
 await page.click('#start');await page.waitForSelector('#welcome');
 assert.notEqual(await page.textContent('#place'),'Alpha task');
 assert(await page.isHidden('#stopAgent')&&await page.isHidden('.queueRow'));
 assert.equal(await page.inputValue('#draft'),'');
 assert.equal(await page.locator('#attachments img').count(),0);
 await prompt('Beta task');await page.waitForSelector('#turn-s2t0');
 await page.fill('#draft','Beta unsent');
 const a=sessions.get('s1'),b=sessions.get('s2');
 update(a,'Alpha progress',true);
 await open('Alpha task','s1');
 assert.equal(await page.inputValue('#draft'),'Alpha unsent');
 await page.waitForSelector('#attachments img');
 await page.waitForSelector('.queueRow');
 await page.waitForSelector('#stopAgent:visible');
 assert.match(await page.innerText('#turn-s1t0'),/Alpha progress/);
 await open('Beta task','s2');
 assert.equal(await page.inputValue('#draft'),'Beta unsent');
 assert(await page.isHidden('.queueRow'));
 assert.equal(await page.locator('#attachments img').count(),0);
 assert(packets.some(r=>r.observeOnly&&r.id==='s1'));
 assert(!packets.some(r=>r.op==='stop'));
 update(a,'Alpha complete',false);
 await page.waitForTimeout(500);
 assert(!await page.locator('#turn-s1t0').count());
 assert.equal(await page.inputValue('#draft'),'Beta unsent');
 await page.click('#stopAgent');await page.waitForSelector('#stopAgent',{state:'hidden'});
 assert.deepEqual(packets.filter(r=>r.op==='stop').map(r=>r.id),['s2']);
 if(legacy){
  assert.equal(a.turns.length,2);
  update(a,'Followup complete',false);
 }
 await open('Alpha task','s1');
 assert.match(await page.innerText('#turn-s1t0'),/Alpha complete/);
 assert.equal(await page.inputValue('#draft'),'Alpha unsent');
 assert.equal(packets.filter(r=>r.op==='send').length,legacy?3:2);
 assert.deepEqual(errors,[]);
 console.log('PASS active session switch, draft, attachment, queue, background answer and targeted stop',legacy?'legacy':'current');
}catch(e){console.log(errors,packets.map(x=>x.op),await page.locator('#agents').innerText({timeout:1500}).catch(()=>''));throw e;}finally{await browser.close();}
