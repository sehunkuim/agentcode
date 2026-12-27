import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1440,height:900}});
p.setDefaultTimeout(16000);
p.on('pageerror',e=>console.log('ERROR',e.stack?.slice(0,400)));
const sent=[];
try{
 await prepareWorkbench(p);
 await p.route('**/api',async r=>{
  if(r.request().postDataJSON()?.op!=='init')return r.continue();
  const json=await (await r.fetch()).json(); json.hosts=['Local'];
  return r.fulfill({json});
 });
 await p.routeWebSocket(mockChat,ws=>{
  let history;
  const send=o=>ws.send(JSON.stringify(o));
  ws.onMessage(raw=>{
   const r=JSON.parse(raw);
   if(r.op==='threads'&&r.ref==='previous')send({threads:[],edits:{'2':{id:'2',type:'Edit',file_path:'hello_test.py',status:'completed',patch:'@@ -3 +3 @@\n-old\n+recovered',positioned:true}}});
   if(r.op==='list')send({list:[],profiles:true});
   if(r.op==='catalog')send({catalog:{models:[],quota:[]},agent:r.agent});
   if(r.op==='send'){
    sent.push(r);
    history={id:'test-'+r.agent,host:r.host,root:r.root,agent:r.agent,options:{mode:r.mode},turns:[{id:r.agent,prompt:r.text,answer:'Response '+r.agent,images:[],tools:['Edit','Bash'],changes:[],time:Date.now()-62000,finishedAt:Date.now(),
     activities:[{id:'1',type:'Bash',command:"sed -n '1,32p' hello_test.py"},{id:'2',type:'Edit',file_path:'hello_test.py',status:'completed',patch:'@@ -1 +1 @@\n-print(name)\n+print(name.strip())'},
     {id:'3',type:'Bash',command:'python3 hello_test.py',description:'Verify hello_test.py CLI behavior',output:'Hello world'}]}]};
    if(r.text.startsWith('[Subagents: 2]'))history.turns[0].activities.push(
     {id:'spawn1',type:'subagent',label:'Review',role:'Codex',status:'completed',prompt:'Check changes',output:'CHILD_OK'},
     {id:'spawn2',type:'subagent',label:'Tests',status:'completed',output:'TESTS_OK'});
    if(r.agent==='claude'){
     history.ref='previous';
     delete history.turns[0].activities[1].patch;
    }
    send({selected:history.id});
   }
   if(r.op==='get')send({history});
  });
 });
 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4573');
 await p.waitForSelector('#welcome');
 await p.click('#splitChat');
 const f=p.frameLocator('#secondChat');
 await f.locator('#welcome').waitFor();
 assert.notEqual(await p.inputValue('#agent'),await f.locator('#agent').inputValue());
 await p.fill('#draft','/subagent');
 await p.locator('#suggestions button').first().click();
 await p.selectOption('#delegateTask select','2');
 await p.fill('#delegateTask textarea','Review and test');
 await p.click('#delegateTask button');
 assert.equal(await p.inputValue('#draft'),'/subagent 2 Review and test');
 await f.locator('#draft').fill('Second question');
 await p.click('#send');
 await f.locator('#send').click();
 await p.waitForSelector('.turn .body');
 await f.locator('.turn .body').waitFor();
 assert.equal(sent.length,2);assert.notEqual(sent[0].agent,sent[1].agent);
 assert.match(await p.innerText('#messages'),/Response codex/);
 assert.match(await f.locator('#messages').innerText(),/Response claude/);
 assert.match(sent.find(r=>r.agent==='codex').text,/spawn_agent/);
 await p.locator('.workerList summary').first().click();
 assert.match(await p.innerText('.workerList'),/CHILD_OK/);
 assert.doesNotMatch(await p.innerText('.turn .body'),/CHILD_OK/);
 assert.equal(await f.locator('.workerList').count(),0);
 console.log('PASS subagent command, delegation and result isolation');
 const events=p.locator('.events');
 assert.match(await events.innerText(),/Analyzed[\s\S]*hello_test.py[\s\S]*#L1-32/);
 assert.equal(await events.locator('button.eventTarget').count(),2);
 await events.locator('[data-action="3"] summary').click();
 await events.getByText('Hello world').waitFor();
 await events.locator('[data-action="3"] summary').click();
 await events.locator('[data-action="2"] summary').click();
 await events.locator('.insert').waitFor();
 await p.locator('.activityReview summary').click();
 await p.locator('.activityReview .delete').waitFor();
 await p.locator('.activityReview summary').click();
 await p.locator('#agents').screenshot({path:'dist/timeline.png'});
 await f.locator('.events [data-action="2"] summary').click();
 await f.locator('.eventDiff .codeLine.add').waitFor();
 assert.match(await f.locator('.eventDiff').innerText(),/recovered/);
 console.log('PASS recover prior Claude edit from matching native tool ID');
 await p.click('#allAccounts');
 assert.equal(await p.locator('.accountRoute').count(),2);
 await p.locator('.accountRoute[data-pane="2"]').click();
 await f.locator('#accountPanel').waitFor();
 await f.locator('#addAccount').click();
 await f.locator('#decision input').fill('Second only');
 await f.locator('#decisionAccept').click();
 await f.locator('#accountPanel').waitFor();
 await f.locator('#dismiss').click();
 await p.click('#allAccounts');
 assert.match(await p.innerText('.accountRoute[data-pane="2"]'),/Second only/);
 assert.doesNotMatch(await p.innerText('.accountRoute[data-pane="1"]'),/Second only/);
 await p.locator('#popup').screenshot({path:'dist/account-overview.png'});
 await p.click('#dismiss');
 await f.locator('#draft').fill('Keep this draft');
 await p.screenshot({path:'dist/dual.png'});
 const sash=p.locator('#chatSash');
 async function columns(){
  const one=await p.locator('#agents').boundingBox(),two=await p.locator('#secondChat').boundingBox();
  assert(Math.abs(one.y-two.y)<2&&two.x>one.x+one.width&&Math.abs(one.height-two.height)<2);
  console.log('columns',one.width,two.width,one.height);
 }
 await columns();
 await sash.focus();await p.keyboard.press('ArrowRight');
 assert.equal(await sash.getAttribute('aria-valuenow'),'55');
 await p.click('#splitChat');await p.click('#splitChat');
 assert.equal(await f.locator('#draft').inputValue(),'Keep this draft');
 const bar=await p.locator('#split').boundingBox();
 await p.mouse.move(bar.x+2,bar.y+100);await p.mouse.down();await p.mouse.move(665,120,{steps:6});await p.mouse.up();
 assert.equal(await sash.getAttribute('aria-orientation'),'vertical');
 await p.screenshot({path:'dist/dual-wide.png'});
 await p.setViewportSize({width:850,height:850});await columns();
 await p.setViewportSize({width:650,height:720});await columns();
 console.log('PASS dual chat, independent prompts, collapse, resize');
} catch(e){await p.screenshot({path:'dist/dual-error.png'});throw e}
finally{await b.close()}
