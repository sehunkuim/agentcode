import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1500,height:890}});
const workspace={host:'alpha',root:'/sandbox'};
const projects={folders:[{id:'research',name:'모델 실험'},{id:'bench',name:'성능 평가',parent:'research'},
 {id:'data',name:'데이터 전처리',parent:'research'},{id:'editor',name:'AgentCode'},
 {id:'notes',name:'실험 결과 및 회의 자료 정리 프로젝트'}],members:{}};
for(let i=0;i<32;i++)projects.folders.push({id:'p'+i,name:'프로젝트 '+(i+1)});
const labels=['추론 속도 및 메모리 사용량 비교','실험 로그에서 평가 지표 추출','텍스트 분류 모델 검토','다중 GPU 실행 스크립트 수정','배치별 결과 비교 및 그래프 작성','학습 데이터 분포 분석'];
const sessions=Array.from({length:38},(_,i)=>{
 const s={...workspace,host:i%3===1?'beta':'alpha',agent:['codex','claude','agy'][i%3],title:labels[i%labels.length]+' '+(i+1),id:'s'+i,time:Date.now()-i*3600000};
 if(i!==37)projects.members[JSON.stringify([s.host,s.root,s.agent,'','','chat',s.id])]=i<10?'bench':i<16?'data':i<19?'notes':'editor';
 return s;
});
const errors=[];
p.on('pageerror',e=>errors.push(e.message));
p.setDefaultTimeout(18000);
try{
 await prepareWorkbench(p);
 if(!process.argv.includes('--installed'))for(const file of ['client.js','style.css'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 await p.addInitScript(({workspace,projects})=>{
  if(window===top){sessionStorage.workspace=JSON.stringify(workspace);localStorage['agentcode.chatProjects.v1']=JSON.stringify(projects);}
 },{workspace,projects});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init')return route.fulfill({json:{...await(await route.fetch()).json(),hosts:['Local','alpha','beta'],profileChat:true}});
  const value={info:workspace,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  return route.fulfill({json:{value}});
 });
 let refresh;
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=m=>ws.send(JSON.stringify(m));
  if(r.op==='list'){refresh=()=>send({list:sessions});refresh()}
  if(r.op==='threads')send({agent:r.agent,historyRequest:r.historyRequest,threads:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  assert(!['remove','send'].includes(r.op));
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.locator('#history').click();
 const folders=p.locator('.projectStrip'),list=p.locator('#historyList'),lines=list.locator('.historyRow');
 const pick=id=>folders.locator('[data-project="'+id+'"]');
 await lines.first().waitFor();
 await pick('research').click();
 assert.equal(await lines.count(),16);
 assert.equal(await pick('research').locator('small').textContent(),'16');
 await pick('research').press('ArrowDown');
 await p.keyboard.press('Enter');
 assert.equal(await pick('bench').getAttribute('aria-pressed'),'true');
 assert.equal(await lines.count(),10);
 await p.fill('.historySearch input','GPU');
 assert.equal(await lines.count(),2);
 await p.fill('.historySearch input','');
 const scroll=await folders.evaluate(n=>n.scrollTop=n.scrollHeight);
 assert(scroll>0);
 const y=await folders.evaluate(n=>n.scrollTop);
 await list.evaluate(n=>n.scrollTop=n.scrollHeight);
 sessions[0].title='갱신된 제목';refresh();
 await lines.filter({hasText:'갱신된 제목'}).waitFor({state:'attached'});
 assert.equal(await folders.evaluate(n=>n.scrollTop),y);
 assert(await list.evaluate(n=>n.scrollTop>0));
 await pick('p31').click();
 assert.equal(await lines.count(),0);
 await pick('research').click();
 await folders.evaluate(n=>n.scrollTop=0);
 for(const width of [1500,815,695,550,405,315]){
  await p.setViewportSize({width,height:width<500?620:860});
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const m=await p.evaluate(()=>{
   const rect=s=>document.querySelector(s).getBoundingClientRect();
   const overflow=[...document.querySelectorAll('#popup,#content,#historyPanel,.chatProjects,.projectStrip,.projectTools,#historyList,.projectChat,.historyFilters,.agentTabs,.historyFooter')]
    .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className||n.id);
   return {left:rect('.chatProjects').right,right:rect('#historyList').left,
    depth:rect('[data-project=bench] span').left-rect('[data-project=research] span').left,
    gap:rect('[data-project=bench]').top-rect('[data-project=research]').bottom,overflow};
  });
  if(process.argv.includes('--screens'))await p.locator('#popup').screenshot({path:'dist/history-sidebar/history-'+width+'.png'});
  assert(m.left<=m.right+1&&m.depth>0&&m.gap>=0,JSON.stringify({width,m}));
  assert.deepEqual(m.overflow,[],String(width));
 }
 assert.deepEqual(errors,[]);
 console.log('PASS left project list, nested counts, keyboard navigation, independent scroll, refresh, filtering and narrow layouts');
}finally{await browser.close()}
