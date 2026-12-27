import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const root='/sandbox', file='experiment/eval_suite.py',path=root+'/'+file;
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1320,height:890}});
p.setDefaultTimeout(20500);
const errors=[];
p.on('pageerror',e=>errors.push(e.message));
try{
 await prepareWorkbench(p);
 await p.addInitScript(root=>{sessionStorage.workspace=JSON.stringify({host:'fixture',root});sessionStorage.chatId='demo';localStorage.width='560';},root);
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local','fixture'],profileChat:true}})}
  if(r.host!=='fixture')return route.continue();
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 const prompt='파일 작성 후 기본값 수정';
 const old=(i,label)=>({id:'agy:'+i,label,status:'completed',type:'Edit',path});
 const before=[old(1,'write_file'),old(2,'edit_file')];
 const edits=before.map((a,i)=>({...a,id:'agy:call_'+i,positioned:true,patch:i?'@@ -1,3 +1,3 @@\n def evaluate():\n-    score = 1\n+    score = 2\n     return score':'@@ -0,0 +1,3 @@\n+def evaluate():\n+    score = 1\n+    return score'}));
 const turn={id:'one',time:Date.now(),prompt,answer:'',changes:[{file,patch:'',canCompare:false,added:0,removed:0}],tools:[],activities:Object.fromEntries(before.map(a=>[a.id,a]))};
 const session={id:'demo',agent:'agy',host:'fixture',root,ref:'native',running:true};
 let tick,replays=0;
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);const send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[session]});
  if(r.op==='get'){tick=send;send({history:{...session,turns:[turn]}})}
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
  if(r.op==='files'&&r.ref){
   assert.equal(r.ref,'native');assert.equal(r.agent,'agy');replays++;
   send({files:[],edits:[['another prompt',edits.slice(1)],[prompt,edits]]});
  }
  assert.notEqual(r.op,'send');
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('.activityReview');
 assert.equal(await p.locator('details.edits').count(),1);
 const entry=p.locator('[data-action="agy:2"]');
 await entry.locator('summary').click();
 await entry.locator('.codeLine.removed').waitFor();
 assert.match(await entry.innerText(),/score = 2/);
 tick({turn:{...turn,answer:'수정했습니다.'},session:{...session,running:false}});
 await p.getByText('수정했습니다.',{exact:true}).waitFor();
 await entry.locator('.codeLine.added').waitFor();
 await p.locator('.activityReview > summary').click();
 await p.waitForSelector('.activityReview .codeLine');
 assert.equal(await p.locator('.activityReview .codeLine.added').count(),4);
 assert.equal(await p.locator('.activityReview .codeLine.removed').count(),1);
 assert.equal(replays,1);
 assert(!/Preview unavailable|비교 기록 없음/.test(await p.locator('#messages').innerText()));
 await p.locator('#turn-one').screenshot({path:'dist/agy-replay.png'});
 assert.deepEqual(errors,[]);
 console.log('PASS in-flight AGY legacy write + edit recovery, review and later broadcasts');
}finally{await b.close()}
