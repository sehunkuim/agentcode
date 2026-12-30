import {chromium} from 'playwright-core';
import {prepareWorkbench, mockChat} from './test-workbench.mjs';
import path from 'node:path';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1480,height:860}});
p.setDefaultTimeout(20000);
const root=path.resolve('..');
const file={file:'studio/turn.py',added:1,removed:1,reviewId:'current',source:'codex',canCompare:true,patch:'@@ -6,3 +6,3 @@\n def score(x):\n-    print(x)\n+    print(f"Score: {x}")\n     return x'};
const reviews=[file,...Array.from({length:49},(_,i)=>({...file,reviewId:'change'+i,file:'src/engine/reports/metrics/summary_'+i+'.ts',added:i+3,removed:2}))];
const single={id:'one',warning:'Partial comparison · workspace limit',time:Date.now(),prompt:'점수 출력 형식을 수정해 줘',answer:'현재 점수가 한눈에 보이도록 '+String.fromCharCode(96)+'print'+String.fromCharCode(96)+' 문을 수정했습니다.',changes:[file],tools:[],usage:{last:{totalTokens:19200},modelContextWindow:80000}};
const many={...single,id:'many',prompt:'나머지 파일도 같은 형식으로 맞춰 줘',answer:'다른 모듈의 출력 형식도 맞췄습니다.',changes:reviews.slice(1)};
let socket;
try{
 await p.addInitScript(()=>{sessionStorage.chatId='demo';localStorage.width='438'});
 await prepareWorkbench(p);
 await p.routeWebSocket(mockChat,ws=>{

  ws.onMessage(data=>{
   const r=JSON.parse(data);
   if(r.op==='get'){
    socket=ws;
    ws.send(JSON.stringify({history:{agent:'codex',host:'Local',id:'demo',root,turns:[single]}}));
    ws.send(JSON.stringify({reviewSession:'demo',reviews,limit:50,automatic:0}));
   }
   if(r.op==='catalog')ws.send(JSON.stringify({agent:'codex',catalog:{models:[{id:'gpt-5.4',label:'GPT-5.4',selected:true,tiers:[{name:'Fast',id:'fast'}]}]}}));
   if(r.op==='send')throw Error('Unexpected message');
  });
 });
 p.on('pageerror',e=>console.error(e.message));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('.edits .add');
 await p.waitForSelector('#acceptAll');
 await p.waitForTimeout(500);
 const shot=async n=>p.locator('#agents').screenshot({path:'dist/'+n+'.png'});
 await shot('compact');
 assert.equal(await p.locator('#pendingFiles').isVisible(),false);
 assert.equal(await p.innerText('#reviewCount'),'50');
 const measure=()=>p.evaluate(()=>Object.fromEntries(['pendingPanel','compose','reviewPanel','transcript','agents'].map(id=>{
  const el=document.getElementById(id);return [id,[el.offsetHeight,el.scrollWidth-el.clientWidth]]
 })));
 console.log('Standard',await measure());
 await p.click('#pendingToggle');
 assert(await p.isVisible('#pendingFiles'));
 assert.equal(await p.locator('#pendingFiles > div').count(),50);
 await p.click('#pendingToggle');
 socket.send(JSON.stringify({session:{id:'demo',running:false},turn:many}));
 await p.waitForSelector('#turn-many details.edits');
 assert.equal(await p.locator('#turn-many details.edits .codeLine').count(),0);
 await p.locator('#turn-many details.edits > summary').click();
 await p.locator('#turn-many details.edits details > summary > svg').first().click();
 await p.waitForSelector('#turn-many details.edits .codeLine');
 await p.locator('#turn-many details.edits > summary').click();
 await p.locator('#turn-many details.edits .codeLine').first().waitFor({state:'detached'});
 await p.evaluate(()=>document.getElementById('agents').style.width='310px');
 await p.waitForTimeout(300);
 await p.locator('#latest').waitFor({state:'hidden'});
 await shot('narrow');
 assert.equal(await p.locator('.turn .warning,.turn .comparisonLimit').count(),0);
 assert.equal(await p.locator('#reviewPanel #comparisonLimit:visible').count(),1);
 await p.click('#comparisonLimit button:last-child');
 socket.send(JSON.stringify({session:{id:'demo',running:false},turn:{...many,id:'dismissed'}}));
 await p.waitForSelector('#turn-dismissed');
 assert(!await p.isVisible('#comparisonLimit'));
 console.log('PASS single footer warning and persistent dismissal');
 await p.click('#pendingToggle');
 await shot('expanded');
 await p.click('#review');
 await p.waitForSelector('#changes .change-row');
 assert(!await p.isVisible('#pendingFiles'));
 await p.click('#review');
 console.log('Narrow',await measure());
 const layout=await measure();
 assert.equal(layout.agents[1],0);
 assert.equal(layout.compose[1],0);
 assert.equal(layout.pendingPanel[1],0);
 assert(layout.pendingPanel[0]<=34);
 assert(layout.compose[0]<=115);
 assert(await p.locator('#reviewPanel').evaluate(el=>el.classList.contains('collapsed')));
 await p.click('#start');
 await p.waitForSelector('#welcome');
 await shot('empty');
 console.log('PASS chat compact mode');
}finally{await b.close()}

