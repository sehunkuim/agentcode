import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const recipe="/bin/bash -lc \"cd DemoApp; ssh orion 'cd runs/sft && python3 -' <<'PY' > data/meta/previous.sha256\nimport json,hashlib\nfor f in ('train.jsonl','valid.json'):\n for l in open(f): print(l)\nPY\nwc -l data/meta/previous.sha256; du -sh data; tail download.log; ls -lh sft*/model.safetensors; .venv/bin/python - <<'PY'\nfrom pathlib import Path\nPath('test.json').read_text()\nPath('unreached.py').write_text('x')\nPY\"";
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1440,height:900}});
p.setDefaultTimeout(16000);
p.on('pageerror',e=>console.log('ERROR',e.stack?.slice(0,400)));
try{
 await prepareWorkbench(p);
 p.on('console',msg=>{if(msg.text().startsWith('TOOL-ERROR'))console.log(msg.text().slice(0,800))});
 await p.addInitScript(()=>window.addEventListener('unhandledrejection',e=>console.log('TOOL-ERROR',e.reason.stack)));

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
    history={id:'demo',host:r.host,root:r.root,agent:r.agent,turns:[{id:'one',time:Date.now()-15000,finishedAt:Date.now(),prompt:'SSH 작업 기록 확인',answer:'실행 결과입니다.',images:[],tools:[],
     activities:[{id:'shell',type:'commandExecution',command:recipe,cwd:r.root,status:'failed',exit:1,output:'50208 data/meta/previous.sha256\nTraceback: fixture'},
      {id:'multi',type:'fileChange',status:'completed',files:['src/run.py','src/parse.py'],filePatches:[
       {path:'src/run.py',patch:'@@ -5 +5 @@\n-old()\n+evaluate()',positioned:true},
       {path:'src/parse.py',patch:'@@ -7 +7 @@\n-value = None\n+value = 1',positioned:true}]}],
     changes:[{file:'DemoApp/data/meta/previous.sha256',patch:'',canCompare:false,added:0,removed:0}]}]};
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
 await rows.first().waitFor({state:'attached'});
 if(!await rows.first().isVisible())await p.locator('.eventList > summary').click();
 console.log('rows',await rows.count());
 const remote=rows.filter({has:p.locator('.eventCwd',{hasText:'orion'})});
 assert.equal(await remote.count(),2);
 assert.equal(await remote.locator('button.eventTarget').count(),0);
 assert.equal(await rows.locator('.eventError').count(),1);
 const file=rows.filter({has:p.locator('.eventTarget',{hasText:'previous.sha256'})});
 assert.equal(await file.locator('.eventVerb',{hasText:'Edited'}).count(),1);
 assert.equal(await rows.locator('.eventTarget',{hasText:'unreached.py'}).count(),0);
 const src=rows.filter({has:p.locator('.eventTarget',{hasText:'run.py'})});
 await src.locator('.eventVerb').click();
 await src.locator('.eventDiff .added').waitFor();
 assert.match(await src.innerText(),/evaluate/);
 await p.mouse.move(0,0);
 await p.locator('#turn-one').screenshot({path:'dist/codex-tools.png'});
 console.log('PASS Codex SSH inferred reads, confirmed local write, exit and separate patch rows');
}catch(e){console.log((await p.locator('#agents').innerText()).slice(-920));throw e;}finally{await b.close();}
