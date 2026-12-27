import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import path from 'node:path';
const root=path.resolve('..');
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1320,height:890}});
p.setDefaultTimeout(45000);
const errors=[];
p.on('pageerror',e=>errors.push(e.message));
try{
 await prepareWorkbench(p);
 await p.addInitScript(root=>{if(window!==top)return;sessionStorage.workspace=JSON.stringify({host:'Local',root});sessionStorage.chatId='demo';localStorage.width='560';},root);
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,root,hosts:['Local'],profileChat:true}})}
  if(r.host!=='Local')return route.continue();
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 const fence=String.fromCharCode(96).repeat(3);
 const mermaid='flowchart TD\n  A["Test Text"] --> B["① Prompt Grouping<br/>동일 질문의 답변 복원"]\n  B --> C["② Base Readers"]\n  B --> D["③ Bi-Cluster Readers"]\n  C --> E["④ Ensemble & Calibration"]\n  D --> E\n  E --> F["⑤ 최종 점수"]\n  style F fill:#81c784,color:#000';
 const py='def total(values):\n    return sum(values) + 2  # 합산\n\nprint(total([1, 2, 3]))';
 const java='public class Hello {\n    public static void main(String[] args) {\n        System.out.println("한국어");\n    }\n}';
 const block=(lang,src)=>fence+lang+'\n'+src+'\n'+fence;
 const turn={id:'one',prompt:'파이프라인과 구현 예시를 보여 줘.',time:Date.now(),tools:[],changes:[],answer:['### 전체 파이프라인',block('mermaid',mermaid),'### 구현 예시',block('python',py),block('java',java)].join('\n\n')};
 const session={host:'Local',root,id:'demo',agent:'codex',running:false};
 let tick;
 await p.addInitScript(()=>window===top&&Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);const send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[session]});
  if(r.op==='get'){tick=send;send({history:{...session,turns:[turn]}})}
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
 }));
 await p.goto('http://127.0.0.1:4173');
 const card=id=>p.locator('.chatCode[data-language="'+id+'"]');
 await p.waitForSelector('#turn-one .body');
 const details=await p.locator('#turn-one .body').evaluate(t=>({languages:[...t.querySelectorAll('.chatCode')].map(n=>n.dataset.language),text:t.textContent.slice(0,110),tags:t.querySelector('pre')?.outerHTML.slice(0,120)}));
 console.log(details);
 assert.deepEqual(details.languages,['mermaid','python','java']);
 await p.waitForFunction(()=>document.querySelector('.diagramView img')?.naturalWidth>0);
 const graph=card('mermaid');
 // Wheel over the diagram must zoom its canvas without moving the workbench.
 const cdp=await p.context().newCDPSession(p);
 const diagram=graph.locator('.diagramView');
 await diagram.scrollIntoViewIfNeeded();
 await p.waitForTimeout(200);
 const bounds=async()=>p.evaluate(()=>[
  document.documentElement.style.zoom,devicePixelRatio,localStorage.getItem('agentcode.windowZoom'),
  ...['#workbench','#agents','#stream','.diagramView','#compose'].flatMap(sel=>{
   const r=document.querySelector(sel).getBoundingClientRect();return [r.width,r.height,r.y];
  }),document.querySelector('#stream').scrollTop,
 ]);
 const initialBounds=await bounds();
 const firstWidth=await diagram.locator('img').evaluate(n=>n.getBoundingClientRect().width);
 const box=await diagram.boundingBox();
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:box.x+box.width/2,y:box.y+box.height/2,deltaX:0,deltaY:-120,modifiers:2});
 await p.waitForFunction(w=>document.querySelector('.diagramView img').getBoundingClientRect().width>w,firstWidth);
 assert.deepEqual(await bounds(),initialBounds);
 await diagram.focus();
 await p.keyboard.press('Control+0');
 await p.waitForFunction(w=>Math.abs(document.querySelector('.diagramView img').getBoundingClientRect().width-w)<1,firstWidth);
 assert.deepEqual(await bounds(),initialBounds);
 assert(await p.locator('#draft').evaluate(n=>!n.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:120,cancelable:true,bubbles:true}))));
 console.log('PASS local wheel, stable IDE, chat height and scroll, focused diagram reset');
 await graph.getByRole('button',{name:'원문 보기'}).click();
 assert.equal(await graph.locator('pre').textContent(),mermaid);
 await graph.getByRole('button',{name:'모식도 보기'}).click();
 await graph.locator('.diagramView img').waitFor();
 await p.locator('#stream').evaluate(n=>n.scrollTop=0);
 await p.waitForTimeout(350);
 await p.locator('#agents').screenshot({path:'dist/chat-diagram.png'});
 for(const [id,text] of [['python',py],['java',java]]){
  const snippet=card(id);
  await snippet.locator('pre').scrollIntoViewIfNeeded();
  const count=await snippet.locator('pre code span[style]').count();
  console.log('tokens',id,count);
  assert.equal(await snippet.locator('pre').textContent(),text);
  await snippet.getByRole('button',{name:'코드 복사'}).click();
  assert.equal(await p.evaluate(()=>window.copied),text);
  await snippet.getByRole('button',{name:'자동 줄 바꿈'}).click();
  await snippet.locator('.softWrap').waitFor();
  await snippet.getByRole('button',{name:'편집기에서 열기'}).click();
  await p.waitForFunction(q=>[...document.querySelectorAll('.monaco-editor .view-lines')].some(n=>n.textContent.includes(q)),id==='python'?'total':'Hello');
  await p.waitForFunction(lang=>document.getElementById('status.editor.mode')?.textContent?.trim().toLowerCase()===lang,id);
 }
 await p.locator('#stream').evaluate(n=>n.scrollTop=n.scrollHeight);
 await p.locator('#agents').screenshot({path:'dist/chat-code.png'});
 assert(await card('python').locator('pre code span[style]').count()>1);
 assert(await card('java').locator('pre code span[style]').count()>1);
 tick({session,turn:{...turn,answer:block('',mermaid)}});
 await p.waitForFunction(()=>!document.querySelector('.chatCode[data-language=java]')&&document.querySelector('.diagramView img')?.naturalWidth);
 const lines=Array.from({length:65},(_,i)=>'value_'+i+' = '+i).join('\n');
 const update=(src,running=true)=>tick({session:{...session,running},turn:{...turn,answer:src}});
 update(fence+'python\n'+lines);
 const pre=card('python').locator('pre');
 await pre.waitFor();
 await card('python').getByRole('button',{name:'\uC790\uB3D9 \uC904 \uBC14\uAFC8'}).click();
 await pre.evaluate(n=>{window.liveSnippet=n;n.scrollTop=106;});
 const more=lines+'\nprint(value_30)';
 update(fence+'python\n'+more);
 await p.waitForFunction(()=>document.querySelector('.chatCode pre')?.textContent.includes('print(value_30)'));
 assert(await pre.evaluate(n=>n===window.liveSnippet&&n.classList.contains('softWrap')&&n.scrollTop===106));
 update(block('python',more),false);
 await pre.locator('code span[style]').first().waitFor({state:'attached'});
 assert(await pre.evaluate(n=>n===window.liveSnippet&&n.scrollTop===106));
 assert.equal(await pre.textContent(),more);
 await card('python').getByRole('button',{name:'\uCF54\uB4DC \uBCF5\uC0AC'}).click();
 assert.equal(await p.evaluate(()=>window.copied),more);
 const mixed=block('mermaid',mermaid)+'\n\nNext steps';
 update(mixed);
 await p.waitForFunction(()=>document.querySelector('.diagramView img')?.naturalWidth);
 await graph.evaluate(n=>window.graphPanel=n);
 update(mixed+' to take.');
 await p.waitForFunction(()=>document.querySelector('#turn-one .body')?.textContent.includes('to take.'));
 assert(await graph.evaluate(n=>n===window.graphPanel&&!!n.querySelector('.diagramView img').naturalWidth));
 assert.deepEqual(errors,[]);
 console.log('PASS integrated chat source/diagram, unlabeled flowchart, Python + Java syntax, clipboard, wrap and untitled editors');
}finally{await b.close()}
