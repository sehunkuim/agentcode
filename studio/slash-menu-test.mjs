import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1460,height:895}});
p.setDefaultTimeout(12000);
const errors=[],requests=[];
const workspace={host:'alpha',root:'/sandbox'};
try{
 await prepareWorkbench(p);
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(workspace=>{sessionStorage.workspace=JSON.stringify(workspace);},workspace);
 await p.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op==='init')return r.fulfill({json:{...await (await r.fetch()).json(),hosts:['Local','alpha'],profileChat:true}});
  const result={info:{root:workspace.root,reviewWrite:true},git:{files:[],branches:[]},stat:{type:2,mtime:1,ctime:1,size:0},list:[],cliStatus:{codex:true,claude:true,agy:true}};
  return r.fulfill({json:req.op==='launch'?{error:'Test only'}:{value:result[req.op]||{}}});
 });
 const project={name:'test-review',source:'project',description:'변경한 코드의 테스트 범위 검토',path:'.agents/skills/test-review/SKILL.md'};
 const skills=[project,{name:'release-notes',source:'user',description:'커밋을 묶어 릴리스 노트 작성'},
  {name:'api-docs',source:'plugin',description:'공개 API 문서와 사용 예시 작성'},{name:'blocked',source:'user',enabled:false}];
 const servers=[{name:'docs',removable:true,scope:'user',origin:'https://example.org',transport:'http',authStatus:'OAuth'},
  {name:'workspace',scope:'project',removable:false,transport:'stdio',command:'npx'}];
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='threads')send({agent:r.agent,threads:[],historyRequest:r.historyRequest});
  if(r.op==='addons'){
   requests.push(r);
   const {kind,action,name,description}=r.addon;
   if(action==='create')skills.push({name,description,source:'project'});
   if(action==='remove')servers.splice(servers.findIndex(s=>s.name===name),1);
   send({addons:{installed:kind==='skills'?skills:kind==='mcp'?servers:[],available:[]}});
  }
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 const fill=text=>p.fill('#draft',text);
 const key=key=>p.press('#draft',key);
 const run=async cmd=>{await fill(cmd);await key('Enter');};
 const dismiss=()=>p.click('#dismiss');
 const focused='#slashOptions [aria-selected=true]';
 await fill('$test');
 await p.waitForSelector('#slashOptions button');
 assert.equal(await p.getAttribute(focused,'data-token'),'$test-review');
 await fill('/');
 await p.waitForSelector('.skillTag');
 assert.equal(await p.getAttribute(focused,'data-token'),'/skills');
 await p.locator('#suggestions').screenshot({path:'dist/slash-ui.png'});
 await key('ArrowDown');assert.equal(await p.getAttribute(focused,'data-token'),'/mcp');
 await key('Escape');assert(await p.isHidden('#suggestions'));
 await fill('/권한');assert.equal(await p.getAttribute(focused,'data-token'),'/permissions');
 await fill('/approv');await key('Tab');assert.equal(await p.inputValue('#draft'),'/permissions');
 await fill('$test');await key('Enter');assert.equal(await p.inputValue('#draft'),'$test-review ');
 await fill('/mcp ');
 assert.equal(await p.locator('.slashAction').count(),4);
 await key('ArrowDown');await key('Tab');assert.equal(await p.inputValue('#draft'),'/mcp add');
 await key('Enter');await p.waitForSelector('#addonName');await dismiss();
 await run('/mcp list');await p.waitForSelector('.addonManager[aria-busy=false]');
 assert.equal(await p.locator('#inventory .installAddon').count(),0);await dismiss();
 await run('/mcp search figma');await p.waitForSelector('.addonManager[aria-busy=false]');
 assert.equal(await p.locator('#inventory .installAddon').count(),1);await dismiss();
 await fill('/');await key('ArrowUp');assert.equal(await p.getAttribute(focused,'data-token'),'/help');
 await key('ArrowDown');assert.equal(await p.getAttribute(focused,'data-token'),'/skills');
 const narrow=await p.addStyleTag({content:'#agents #suggestions.slashPicker{width:246px!important;}'});
 assert(await p.locator('#slashOptions').evaluate(list=>list.scrollWidth<=list.clientWidth));
 await p.locator('#suggestions').screenshot({path:'dist/slash-narrow.png'});
 await narrow.evaluate(style=>style.remove());
 await fill('/blocked');assert(await p.isHidden('#suggestions'));
 await run('/?');await p.fill('.slashHelp input','approvals');assert.match(await p.innerText('.slashHelp>div'),/permissions/);await dismiss();
 await run('/ps');await p.waitForSelector('#runningChats');assert.match(await p.innerText('#runningChats'),/없습니다/);await dismiss();
 for(const agent of ['codex','claude','agy']){
  await p.locator('#agent').selectOption(agent,{force:true});
  await run('/skills');
  await p.waitForSelector('#inventory .addonItem');
  assert.equal(await p.locator('#inventory .addonItem').count(),4);
  if(agent==='codex')await p.locator('#popup').screenshot({path:'dist/skill-ui.png'});
  await p.locator('.addonTabs button').filter({hasText:'개인'}).click();
  assert.equal(await p.locator('#inventory .addonItem').count(),2);
  await p.locator('.addonTabs button').first().click();await p.fill('#inventoryFilter','review');
  await p.click('#inventory .installAddon');
  assert.equal(await p.inputValue('#draft'),(agent==='codex'?'$':'/')+'test-review ');
  assert.equal(requests.at(-1).agent,agent);
 }
 await run('/skills new test-plan');assert.equal(await p.inputValue('#skillName'),'test-plan');
 await p.fill('#skillDescription','테스트 계획');await p.fill('#skillBody','Unit tests');await p.click('#addonApply');await p.click('#decisionAccept');
 await p.waitForSelector('#inventory .addonItem');assert.match(await p.innerText('#inventory'),/test-plan/);
 assert.equal(requests.at(-1).addon.action,'create');await dismiss();
 await run('/mcp');await p.waitForSelector('.addonManager[aria-busy=false]');
 assert.match(await p.innerText('#inventory'),/사용자 · HTTP · https:\/\/example.org · OAuth/);
 assert.equal(await p.locator('.addonRemove').count(),1);
 await p.locator('#popup').screenshot({path:'dist/mcp-ui.png'});
 await p.click('.addonRemove');await p.click('#decisionAccept');
 await p.waitForSelector('.addonManager[aria-busy=false]');assert.equal(requests.at(-1).addon.action,'remove');
 assert.equal(await p.locator('.addonRemove').count(),0);await dismiss();
 await run('/mcp add notes https://example.org/mcp');
 assert.equal(await p.inputValue('#addonName'),'notes');assert.equal(await p.inputValue('#addonUrl'),'https://example.org/mcp');await dismiss();
 await run('/plugin install notes');assert.equal(await p.inputValue('#addonName'),'notes');await dismiss();
 await run('/plan run tests');assert.match(await p.inputValue('#draft'),/run tests/);
 const ports=p.locator('.part.panel [role=tab]').filter({hasText:/^Ports/i}).first();
 await run('/ports');
 await ports.waitFor({state:'attached'});
 await p.waitForFunction(()=>Array.from(document.querySelectorAll('.part.panel [role=tab]')).some(t=>/^Ports/i.test(t.textContent.trim())&&t.getAttribute('aria-selected')==='true'));
 assert.deepEqual(errors,[]);
 console.log('PASS keyboard, Korean/alias search, help, ps, 3 skill providers, create, scope, removal, prefilled forms and plan');
} catch(e){console.log('errors:',errors,await p.locator('.part.panel [role=tab]').evaluateAll(rows=>rows.map(r=>[r.textContent.slice(0,24),r.getAttribute('aria-selected')])));throw e;} finally {await browser.close();}
