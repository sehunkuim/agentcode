import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1410,height:930}});
const host='Local',root='/fixture';
const session={host,root,id:'formula',agent:'codex'};
const math=String.raw`\mathcal L_{\mathrm{SpecCal}} = \lambda_b \left\| \widehat{\mathcal S}_{A,B} \right\|_2^2 + \lambda_g \mathbb E \left[\left\|\widehat f_{\theta}\right\|_2^2\right] + \lambda_{\mathrm{bind}}\mathbb E \left[\left\|\widehat{\mathcal S}_{A,B} - \widehat{\mathcal S}_{A,C}\right\|_2^2\right]`;
const answer=[
 'MCQ(`76.04`)는 거의 안 오름.',
 '반대로 편향 항 (`spec_bg0`)에 $\\lambda_{\\mathrm{bind}}$를 결합한 **`spec_bg0`**는 지표 최고점 달성.',
 '',
 '4. **$\\lambda_{\\mathrm{ho}}$ (2차 대각 $\\widehat{S}_{AB,AB}^{2}$)** — 불필요/과잉 항으로 확인',
 '   - 원래 `both0`에서도 $\\widehat{S}_{AB,AB}$ 크기가 매우 작다.',
 '   - **결론**: $\\lambda_{\\mathrm{ho}}$를 제거한 **2-부분공간 3항 수식 ($\\lambda_b,\\lambda_g,\\lambda_{\\mathrm{bind}}$)**이 더 간결합니다.',
 '',
 '   $$'+math+'$$',
 '',
 '\\[\\sqrt{\\frac{a^2+b^2}{n}}+\\widehat{ABC}+\\overrightarrow{AB}=\\frac{\\sum_i x_i}{n}\\]',
 '',
 '인라인 \\(\\hat x, \\widehat{f}_{\\theta}, \\sqrt{1-x^2}\\) 확인',
 '',
 '```latex',
 '\\begin{aligned} f(x)&=\\sqrt{x^2+1} \\\\ g(x)&=\\frac{1}{x} \\end{aligned}',
 '```',
 '',
 '`$x$` 와 `**코드**는` 보존',
].join('\n');
const turn={id:'ex',prompt:'수식 확인',tools:[],changes:[],answer,time:Date.now()};
const errors=[];
try {
 page.setDefaultTimeout(35000);
 await prepareWorkbench(page);
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(w=>{sessionStorage.workspace=JSON.stringify(w);sessionStorage.chatId='formula';localStorage.width='400'},{host,root});
 if(!process.argv.includes('--installed'))for(const file of ['style.css','client.js'])await page.route('**/'+file,r=>r.fulfill({path:file}));
 await page.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:[host],profileChat:true}});}
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let send;
 await page.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);
  if(r.op==='list')ws.send(JSON.stringify({profiles:true,list:[session]}));
  if(r.op==='get'){send=m=>ws.send(JSON.stringify(m));send({history:{...session,turns:[turn]}});}
  if(r.op==='threads')ws.send(JSON.stringify({agent:r.agent,historyRequest:r.historyRequest,threads:[]}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:[]}}));
 }));
 await page.goto('http://127.0.0.1:4173');
 const body=page.locator('#turn-ex .body');
 await body.locator('.katex').first().waitFor();
 await page.evaluate(async()=>{await document.fonts.ready;});
 await page.waitForTimeout(500);
 const inspect=()=>body.evaluate(el=>{
  const q=sel=>[...el.querySelectorAll(sel)];
  const box=n=>[n.offsetWidth||n.getBoundingClientRect().width,n.offsetHeight||n.getBoundingClientRect().height].map(Math.round);
  return {width:el.clientWidth,scroll:el.scrollWidth,inline:q('.mathInline').length,math:q('.katex').length,errors:q('.mathFallback').length,
   stars:el.innerText.split('**').length-1,blocks:q('.mathBlock').map(n=>[n.clientWidth,n.scrollWidth,n.offsetHeight,n.querySelectorAll('.katex-html > .base').length]),
   svg:q('.katex svg').map(n=>[...box(n),...box(n.parentElement)]),fonts:[...document.fonts].filter(f=>f.family.startsWith('KaTeX')&&f.status==='error').length};
 });
 const stats=await inspect();
 assert.equal(stats.errors+stats.fonts,0);
 assert.equal(stats.inline,7);
 assert.equal(stats.math,10);
 assert.equal(stats.blocks.length,3);
 assert(stats.svg.length>=12);
 assert(stats.svg.every(([w,h,,parentHeight])=>w>0&&h>0&&Math.abs(h-parentHeight)<=1),'Math SVG must inherit its formula box, never an icon size');
 assert(stats.svg.some(([w,h])=>h<=5&&w>15),'wide accent');
 assert(stats.svg.some(([w,h])=>w>35&&h>20),'radical over a fraction');
 assert.equal(stats.stars,2,'Only the literal code sample contains stars');
 assert.equal(await body.locator('strong code').first().innerText(),'spec_bg0');
 assert.equal(await body.locator('strong code').first().evaluate(n=>n.closest('strong').nextSibling.textContent[0]),'는');
 assert.equal(await body.locator('code').last().innerText(),'**코드**는');
 assert.equal(await body.locator('code').nth(-2).innerText(),'$x$');
 const sizes=[];
 for(const [width,font] of [[270,13.5],[342,13.5],[342,17],[670,13.5]]){
  await body.evaluate((el,[width,font])=>{el.style.width=(width+20)+'px';el.style.fontSize=font+'px';},[width,font]);
  const next=await inspect();
  const [client,content,height]=next.blocks[0];
  sizes.push([client,height]);
  assert.equal(client,width);
  assert.equal(content,client,'wrap equations only at KaTeX breakpoints');
  assert.equal(next.scroll,next.width);
 }
 assert(sizes[0][1]>sizes.at(-1)[1],'narrow and wide formulas should reflow');
 await body.evaluate(el=>{el.style.width='';el.style.fontSize='';});
 // Test streaming and code preservation. A single unbreakable symbol must
 // stay horizontally scrollable without widening the whole transcript.
 const long=String.raw`\mathrm{ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZ}`;
 const next=answer.split('\n').slice(0,-2).join('\n');
 send({session:{...session,running:true},turn:{...turn,answer:next}});
 await page.waitForFunction(()=>document.querySelectorAll('#turn-ex .body code').length===4);
 send({session:{...session,running:false},turn:{...turn,answer:next}});
 await page.locator('.runStatus').waitFor({state:'hidden'});
 await body.screenshot({path:'dist/latex-after.png',animations:'disabled'});
 const finish=next+'\n\n$$'+long+'$$\n\n```text\n**(a)**는 $b$\n```';
 send({session:{...session,running:false},turn:{...turn,answer:finish}});
 await page.waitForFunction(()=>document.querySelectorAll('#turn-ex .katex').length===11);
 const last=await inspect();
 assert(last.blocks.at(-1)[1]>last.blocks.at(-1)[0]);
 assert.equal(last.width,last.scroll);
 assert.match(await body.locator('pre').innerText(),/\*\*\(a\)\*\*는 \$b\$/);
 assert.deepEqual(errors,[]);
 console.log('PASS KaTeX accents, arrows, fractions, inline/block math, Korean emphasis, streaming, code and scrolling',sizes);
}finally{await browser.close();}
