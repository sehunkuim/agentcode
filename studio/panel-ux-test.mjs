import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {mockChat,prepareWorkbench} from './test-workbench.mjs';

const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1410,height:958}});
page.setDefaultTimeout(40000);
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const root='/sandbox',host='lab',now=Date.now();
const session={id:'demo',host,root,agent:'codex',title:'학습 데이터 전송 검증',ref:'native',running:true};
const command=(id,cmd,textOffset=0,order=1,status='completed')=>({
 id,cwd:root,type:'commandExecution',command:cmd,status,textOffset,order,output:id==='r'?'line\n'.repeat(35):status==='completed'?'ok':''
});
const commands=Array.from({length:37},(_,n)=>command('check-'+n,'cat data/test_'+n+'.json',0,n+1));
const actions=items=>Object.fromEntries(items.map(a=>[a.id,a]));
const prior={id:'old',prompt:'데이터를 확인해 줘',time:now-190000,finishedAt:now-143000,
 nativeTurn:'earlier',activities:actions(commands.slice(7)),answer:'데이터 37개를 확인했습니다.',tools:[],changes:[]};
const answer='검증 파일을 전송하고 있습니다. 현재 **5,718개** 중 4,290개를 옮겼습니다.\n\n' +
 '전송이 끝나면 `recipe.json`과 `pairs.json`의 체크섬을 원본과 대조하겠습니다.';
const changes=['tools/transfer.py','tools/status.py','config/dataset.json'].map((file,i)=>({
 file,added:1,removed:1,reviewId:'change'+i,source:'codex',canCompare:true,patch:'@@ -42 +42 @@\n-interval = 10\n+interval = 5'
}));
const lines=[
 'cat data/{labels,manifest}.json','cat tools/transfer.py','ls data/','cat data/batches.json',
 'sed -i s/delay/interval/g tools/transfer.py','cat data/split.json','ls data/hash*',
].map((cmd,n)=>command('file-'+n,cmd,0,n+1));
const turn={id:'live',nativeTurn:'current',time:now-121000,lastActivityAt:now-18500,prompt:'검증 데이터 전송 상황을 확인해 줘',answer,tools:[],changes,
 activities:actions([...lines,command('e','sed -i s/delay/interval/g tools/status.py',answer.length,10),
 command('d','sed -i s/old/new/g config/dataset.json',answer.length,10),
 command('r','sed -n "118,152p" tools/batches.py',answer.length,11),
 command('f','cat data/{recipe,pairs}.json',answer.length,12),
 command('x','cd tools; for i in $(seq 1 10); do tmux has-session -t upload && sleep 2; done',answer.length,13,'inProgress')])};
let update,select,reads=0;
try{
 await prepareWorkbench(page);
 await page.addInitScript(w=>{sessionStorage.workspace=JSON.stringify(w);localStorage.width='456'},{root,host});
 await page.route('**/api',async route=>{
  const req=route.request().postDataJSON();
  if(req.op==='init'){
   const init=await (await route.fetch()).json();
   return route.fulfill({json:{...init,hosts:['Local',host],profileChat:true}});
  }
  if(req.op==='codexReplay'){
   assert.deepEqual(req.turns,['earlier']);
   reads++;
   return route.fulfill({json:{value:{edits:{earlier:actions(commands)},replies:{earlier:prior.answer}}}});
  }
  if(req.path&&req.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  await route.fulfill({json:{value:{info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[req.op]||{}}});
 });
 await page.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data);
  const send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list'){send({profiles:true,list:[]});select=()=>send({selected:'demo'})}
  if(r.op==='get'){
   update=send;
   send({history:{...session,turns:[prior,turn]}});
   send({reviewSession:session.id,reviews:changes,limit:50,automatic:0});
  }
  if(r.op==='catalog')send({agent:r.agent,catalog:{model:'demo',effort:'medium',models:[{id:'demo',label:'Codex',efforts:['low','medium','high']}]}});
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='send')errors.push('Unexpected request');
 }));
 await page.goto('http://127.0.0.1:4173');
 await page.waitForSelector('#welcome');
 await page.waitForFunction(()=>!document.getElementById('state').textContent);
 if(!await page.locator('#turn-live').count())select();
 await page.locator('#turn-live .body').waitFor({state:'attached'});
 await page.waitForTimeout(800);
 const panel=page.locator('#agents');
 await panel.screenshot({path:'dist/agent-ux.png',animations:'disabled'});
 assert.deepEqual(errors,[]);
 assert.equal(reads,1);
 const list=page.locator('#turn-old .eventList');
 assert.equal(await list.locator('[data-action]').count(),37);
 assert.deepEqual(await list.locator('[data-action]').evaluateAll(rows=>rows.map(row=>row.dataset.action)),commands.map(c=>c.id));
 assert.equal(await list.locator('pre').count(),0);
 assert.equal(await page.locator('#turn-live .eventLive:visible').count(),1);
 assert.match(await page.innerText('[data-action="x"] > summary'),/tmux · upload/);
 assert.equal(await page.locator('#turn-live .eventList[open]').count(),1);
 assert.equal(await page.locator('#turn-live .eventTarget').filter({hasText:'recipe.json'}).count(),1);
 assert.equal(await page.locator('#turn-live .eventTarget').filter({hasText:'pairs.json'}).count(),1);
 assert.equal(await page.locator('#turn-live .eventLines').filter({hasText:'#L118-152'}).count(),1);
 assert.match(await page.innerText('#turn-live .edits > summary'),/변경 파일 3개/);
 assert.match(await page.innerText('#pendingToggle'),/검토 대기/);
 for(const size of [456,310]){
  await panel.evaluate((el,size)=>el.style.width=size+'px',size);
  await page.waitForTimeout(150);
  const overflow=await page.evaluate(()=>[...document.querySelectorAll('#agents, #transcript, #compose, #pendingBar, .eventList summary')].filter(el=>el.scrollWidth>el.clientWidth+1&&el.clientWidth>0).map(el=>el.className||el.id||el.tagName));
  assert.deepEqual(overflow,[]);
 }
 await list.locator(':scope > summary').click();
 await list.locator('[data-action="check-0"] .eventVerb').click();
 await list.locator('[data-action="check-0"] pre').first().waitFor();
 assert.equal(await list.locator('[data-action="check-1"] pre').count(),0);
 const running=page.locator('#turn-live .eventList').last();
 await running.locator(':scope > summary').click();
 update({session,turn:{...turn,activities:{...turn.activities,x:{...turn.activities.x,output:'progress'}}}});
 await page.waitForFunction(()=>document.querySelector('[data-action="x"]').textContent.includes('progress'));
 assert.equal(await running.getAttribute('open'),null);
 assert.deepEqual(errors,[]);
 console.log('PASS scoped history replay, 37 steps, chronological groups, manual disclosure, lazy details, links and 310/456px layout');
}catch(e){console.log(errors, (await page.innerText('#agents')).slice(-400));throw e;}finally{await browser.close()}
