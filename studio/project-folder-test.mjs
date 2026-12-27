import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,activeWorkspace,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1650,height:900}});
const time=Date.now(),root='/sandbox',dest={host:'beta',root};
const row={...dest,agent:'codex',title:'Stored remote',id:'stored',time};
const requests=[];
const legacy=process.argv.includes('--legacy');
try {
 p.setDefaultTimeout(35000);await prepareWorkbench(p);
 p.on('pageerror',e=>console.error(e.message.slice(0,150)));
 await p.route('**/out/chat-layout.js',r=>r.fulfill({path:'chat-layout.js'}));
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/out/bots.js',r=>r.fulfill({path:'bots.js'}));
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local','alpha','beta'],profileChat:legacy?undefined:true}})}
  if(!['alpha','beta'].includes(r.host))return route.continue();
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 let imported=false,created;
const turns=Array.from({length:80},(_,i)=>({id:'item'+i,time,prompt:'질문 '+i,answer:'답변 '+i,changes:[],activities:{}}));
 await p.route('**/style.css',r=>r.fulfill({path:'style.css'}));
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);const send=msg=>ws.send(JSON.stringify(msg));
  const sessions=[{host:'alpha',root,id:'one',agent:'codex',title:'Local test',time},
   {host:'beta',root,id:'second',agent:'agy',title:'Antigravity sample',time}];
  if(imported)sessions.push({host:'alpha',root,id:'three',agent:'claude',title:'Stored Claude',time,ref:'native'});
  if(created)sessions.push(created);if(r.op==='list')send({list:sessions});
  if(r.op==='threads')send({historyRequest:r.historyRequest,agent:r.agent,threads:r.agent==='claude'?[{id:'native',title:'SSH Claude',time:time/1000}]:[]});
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='send'){
  assert.equal(r.host,'alpha');assert(!r.id);
  created={id:'rail',host:r.host,root:r.root,agent:r.agent,time,title:r.text,ref:'rail-cli'};
  send({selected:created.id});
 }
 if(r.op==='get')send({history:{...sessions.find(x=>x.id===r.id),turns}});
 }));
 await p.addInitScript(root=>{localStorage.width='700';sessionStorage.workspace=JSON.stringify({host:'alpha',root})},root);
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');await p.waitForFunction(()=>!document.getElementById('state').textContent);
 await p.click('#railAdd');
 await p.fill('#decision input','AgentCode 개발');
 await p.click('#decisionAccept');
 const shelf=p.locator('#projectPane');
 const folder=(name)=>shelf.locator('.railFolder').filter({has:p.getByText(name,{exact:true})});
 const head=folder('AgentCode 개발');
 await head.waitFor();
 await head.locator('button').first().click({button:'right'});
 if(!await p.locator('.railFolderActions:visible').count()) {
  console.log('REPRO folder has no menu after right-click',await head.locator('button').evaluateAll(nodes=>nodes.map(n=>n.title)));
  throw Error('no folder actions');
 }
 const action=(name)=>shelf.locator('.railFolderActions:visible').getByText(name,{exact:true}).click();
 const name=async value=>{
  await p.locator('#decision input').fill(value);
  await p.keyboard.press('Enter');
  await p.locator('#decision').waitFor({state:'detached'});
 };
 await action('새 폴더');
 await name('테스트');
 await folder('테스트').waitFor();
 await head.locator('button').first().click();
 assert(!await folder('테스트').isVisible());
 await head.locator('button').first().click();
 const child=folder('테스트');
 await child.locator('button').first().press('F2');
 assert.equal(await p.inputValue('#decision input'),'테스트');
 await name('릴리스 점검');
 const nested=folder('릴리스 점검');
 await nested.locator('.railNew').click();
 await p.fill('#draft','Release candidate');
 await p.press('#draft','Enter');
 await p.waitForSelector('#turn-item79');
 await shelf.locator('.railOpen').filter({hasText:'Release candidate'}).waitFor();
 await p.reload();
 await p.waitForSelector('#turn-item79');
 assert.equal(await head.locator('small').textContent(),'1');
 await nested.locator('.railOptions').click();
 await shelf.screenshot({path:'dist/project-folders.png'});
 await action('이름 변경');
 await name('회귀 테스트');
 await head.locator('.railOptions').click();
 await action('새 폴더');
 await p.fill('#decision input','회귀 테스트');
 assert(await p.locator('#decisionAccept').isDisabled());
 await p.keyboard.press('Escape');
 await p.locator('#decision').waitFor({state:'detached'});
 const renamed=folder('회귀 테스트');
 await renamed.locator('.railOptions').click();
 await action('삭제');
 await p.keyboard.press('Escape');
 await p.locator('#decision').waitFor({state:'detached'});
 await renamed.locator('button').first().press('Delete');
 await p.locator('#decisionAccept').click();
 await renamed.waitFor({state:'detached'});
 await folder('미분류').locator('button').first().click();
 await shelf.locator('.railOpen').filter({hasText:'Release candidate'}).waitFor();
 await p.click('#chatProjectButton');
 await p.click('#chatProjectButton');
 await head.locator('.railOptions').click();
 await action('삭제');
 await p.locator('#decisionAccept').click();
 await head.waitFor({state:'detached'});
 assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage['agentcode.chatProjects.v1']).folders),[]);
 assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage['agentcode.chatProjects.v1']).members),{});
 assert(await p.locator('#turn-item79').isVisible());
 if(process.argv.includes('--split')){
  await p.click('#splitChat');
  const second=p.frameLocator('#secondChat');
  await second.locator('#chatProjectButton').click();
  const pane=p.locator('#secondProjectPane');
  const create=async value=>{
   await second.locator('#decision input').fill(value);
   await second.locator('#decisionAccept').click();
   await second.locator('#decision').waitFor({state:'detached'});
  };
  await pane.locator('#secondRailAdd').click();
  await create('상위 폴더');
  const upper=pane.locator('.railFolder').filter({hasText:'상위 폴더'});
  await upper.locator('.railOptions').click();
  await pane.locator('.railFolderActions:visible').getByText('새 폴더').click();
  await create('보존할 자식');
  await upper.locator('.railOptions').click();
  await pane.locator('.railFolderActions:visible').getByText('삭제').click();
  await second.locator('#decisionAccept').click();
  await upper.waitFor({state:'detached'});
  await pane.locator('.railFolder').filter({hasText:'보존할 자식'}).waitFor();
  const folders=await p.evaluate(()=>JSON.parse(localStorage['agentcode.chatProjects.v1']).folders);
  assert.equal(folders.length,1);
  assert(!folders[0].parent);
  assert.equal(folders[0].name,'보존할 자식');
  console.log('PASS split pane and promotion of child after deleting parent');
 }
 console.log('PASS folders: create child, right-click, collapse, rename, F2, persistence, cancel, delete and retained SSH chat');
}finally{await browser.close()}
