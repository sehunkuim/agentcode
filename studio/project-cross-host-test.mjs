import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,activeWorkspace,mockChat} from './test-workbench.mjs';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1650,height:900}});
const time=Date.now(),root='/sandbox',dest={host:'remote-b',root};
const row={...dest,agent:'codex',title:'Stored remote',id:'stored',time};
const requests=[];
const legacy=process.argv.includes('--legacy');
try {
 p.setDefaultTimeout(23000);await prepareWorkbench(p);
 p.on('pageerror',e=>console.error(e.message.slice(0,150)));
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/out/bots.js',r=>r.fulfill({path:'bots.js'}));
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();return route.fulfill({json:{...json,hosts:['Local','remote-a','remote-b'],profileChat:legacy?undefined:true}})}
  if(!['remote-a','remote-b'].includes(r.host))return route.continue();
  if(r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[r.op]||{};
  await route.fulfill({json:{value}});
 });
 await p.route('**/style.css',r=>r.fulfill({path:'style.css'}));
 const account='88888888-8888-4888-8888-888888888888';
 const sessions=[
  {id:'hidden',agent:'claude',host:'remote-a',root,title:'Private thread',account,time},
  {id:'shared',agent:'claude',host:'remote-a',root,title:'Original',account,time,ref:'remote-thread'},
  {id:'other',agent:'codex',host:'remote-a',root,title:'Second agent',time}
 ];
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);requests.push(r);
  const send=o=>ws.send(JSON.stringify(o));
  if(r.op==='catalog')send({agent:r.agent,catalog:{models:[]}});
  if(r.op==='list')send({list:sessions.filter(s=>s.account===r.account&&r.host===s.host)});
  if(r.op==='threads')send({threads:[],agent:r.agent,historyRequest:r.historyRequest});
  if(r.op==='read'){
   assert.equal(r.host,'remote-a');assert.equal(r.root,root);assert.equal(r.account,account);
   assert.equal(r.agent,'claude');assert.equal(r.ref,'remote-thread');
   send({selected:'shared',historyRequest:r.historyRequest});
  }
  if(r.op==='get'){
   const session=sessions.find(s=>s.id===r.id);
   assert.equal(r.host,session.host);
   assert.equal(r.agent,session.agent);
   assert.equal(r.account,session.account);
   send({history:{...session,turns:[{id:'one',time,prompt:'Check session',answer:'Loaded '+r.id,tools:[],changes:[],images:[]}]}});
  }
  assert.notEqual(r.op,'send');
 }));
 await p.addInitScript(({root,account,time})=>{
  if(window!==top)return;
  sessionStorage.workspace=JSON.stringify({host:'remote-b',root});
  localStorage['agentcode.accounts']=JSON.stringify([{host:'remote-a',agent:'claude',name:'Alpha profile',id:account}]);
  const k=JSON.stringify(['remote-a',root,'claude',account,'','cli','remote-thread']);
  const c=JSON.stringify(['remote-a',root,'codex','','','chat','other']);
  const third=JSON.stringify(['remote-b','/home/demo/train','agy','','','cli','original']);
  localStorage['agentcode.chatProjects.v1']=JSON.stringify({folders:[{id:'demo',name:'Research'}],
   members:{[k]:'demo',[c]:'demo',[third]:'demo'},titles:{[k]:'Cross-host alias'},index:{[third]:{title:'실험 결과 검토',time},[c]:{title:'Second agent',time}}});
 },{root,account,time});
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');await p.waitForFunction(()=>!document.getElementById('state').textContent);
 const pane=p.locator('#projectPane');
 if(!await pane.isVisible())await p.click('#chatProjectButton');
 await pane.locator('.railOpen').filter({hasText:'Cross-host alias'}).waitFor();
 assert.equal(await pane.locator('.railOpen').count(),3);
 assert.match(await pane.innerText(),/SSH · remote-a/);
 assert.match(await pane.innerText(),/SSH · remote-b/);
 assert.match(await pane.innerText(),/Antigravity · train/);
 assert.equal(await pane.locator('.railProjectHost').count(),2);
 assert.equal(await pane.locator('.railProjectHost').first().innerText(),'SSH · remote-b');
 assert(!requests.some(r=>r.account===account&&r.op==='list'));
 await pane.screenshot({path:'dist/cross-host-project.png'});
 await pane.locator('.railOpen').filter({hasText:'Cross-host alias'}).click();
 const destFrame=await activeWorkspace(p,'remote-a');
 await destFrame.getByText('Loaded shared',{exact:true}).waitFor();
 assert.equal(await destFrame.inputValue('#agent'),'claude');
 assert(requests.some(r=>r.op==='read'&&r.ref==='remote-thread'));
 await destFrame.click('#history');
 await destFrame.locator('.projectStrip').getByText('Research').click();
 assert.equal(await destFrame.locator('.projectChat').count(),3);
 await destFrame.locator('.projectChat').filter({hasText:'Second agent'}).locator('.historyRow').click();
 await destFrame.getByText('Loaded other',{exact:true}).waitFor();
 assert.equal(await destFrame.inputValue('#agent'),'codex');
 console.log('PASS project-only cross-SSH native, account and agent routing');
}finally{await browser.close()}
