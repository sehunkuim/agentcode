import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1440,height:900}});
p.setDefaultTimeout(16000);
p.on('pageerror',e=>console.log('ERROR',e.stack?.slice(0,400)));
try{
 await prepareWorkbench(p);
 await p.route('**/api',async r=>{
  if(r.request().postDataJSON()?.op!=='init')return r.continue();
  const json=await (await r.fetch()).json(); json.hosts=['Local'];
  return r.fulfill({json});
 });
 await p.routeWebSocket(mockChat,ws=>{
  let history;
  ws.onMessage(raw=>{
   const r=JSON.parse(raw);
   const send=o=>ws.send(JSON.stringify(o));
   if(r.op==='list')send({list:[],profiles:true});
   if(r.op==='catalog')send({catalog:{models:[],quota:[]},agent:r.agent});
   if(r.op==='send'){
    history={id:'demo',host:r.host,root:r.root,agent:r.agent,turns:[{id:'one',time:Date.now()-15000,finishedAt:Date.now(),prompt:'Check the script',answer:'Done',images:[],tools:[],
     activities:[{id:'shell',type:'commandExecution',command:"sed -n '1,32p' check_version.py && sed -i 's/ROOT/project_dir/g' check_version.py && ! grep -n ROOT check_version.py && python3 check_version.py && (cd /tmp && python3 /work/check_version.py)",cwd:r.root,status:'completed',exit:0,output:'PASS'}],
     changes:[{file:'check_version.py',added:1,removed:1,patch:'@@ -1 +1 @@\n-ROOT = 1\n+project_dir = 1',canCompare:false}]}]};
    send({selected:history.id});
   }
   if(r.op==='get')send({history});
  });
 });
 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.fill('#draft','Check the script');
 await p.click('#send');
 const rows=p.locator('.eventList [data-action]');
 await rows.first().waitFor();
 assert.equal(await rows.count(),5);
 assert.equal(await rows.locator('button.eventTarget').count(),3);
 assert.deepEqual(await rows.locator('.eventVerb').allTextContents(),['Analyzed','Edited','Searched','Ran','Ran']);
 assert.equal(await rows.locator('.eventCwd').last().textContent(),'/tmp');
 await rows.nth(1).locator('.eventVerb').click();
 await p.waitForSelector('.eventDiff');
 assert.match(await p.innerText('.eventDiff'),/project_dir/);
 await rows.first().locator('.eventVerb').hover();
 await p.mouse.move(0,0);
 await p.locator('#agents').screenshot({path:'dist/compound-activity.png'});
 await rows.last().locator('.eventVerb').click();
 await p.click('.originalCommand summary');
 assert.match(await p.innerText('.originalCommand'),/PASS/);
 console.log('PASS compound activity');
}finally{await b.close();}
