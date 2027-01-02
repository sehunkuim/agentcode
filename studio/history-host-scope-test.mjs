// Synthetic SSH hosts. Tests only the workbench and local session metadata.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';

const browser=await chromium.launch({channel:'chrome'});
async function verify(host,other){
 const p=await browser.newPage({viewport:{width:1580,height:878}});
 p.setDefaultTimeout(10000);
 const root='/same',time=Date.now(),errors=[],requests=[];
 const rows=[host,other,'third','Local'].flatMap(name=>[
  {host:name,root,id:name+'-chat',agent:'codex',title:name+' private',ref:'same-id',time},
  {host:name,root,id:name+'-run',agent:'agy',title:name+' running',running:true,time},
 ]);
 rows.push({host:other,root,id:'shared',agent:'claude',title:'Shared project item',time});
 const key=(name,agent,kind,id)=>JSON.stringify([name,root,agent,'','',kind,id]);
 const data={hiddenThreads:{[key('third','codex','cli','same-id')]:true},folders:[{id:'shared',name:'Shared'}],members:{[key(other,'claude','chat','shared')]:'shared'}};
 const workspace={host,root};
 p.on('pageerror',e=>errors.push(e.message));
 try{
 await p.routeWebSocket(/.*/,channel=>channel.close());
 await p.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin==='http://127.0.0.1:4173'&&route.request().method()==='GET'&&
   (url.pathname==='/'||url.pathname.startsWith('/out/')||url.pathname.startsWith('/extensions/')||/\.(css|mjs|js|png|svg|json|woff2?)$/.test(url.pathname)))return route.continue();
  return route.abort();
 });
 await prepareWorkbench(p);
 for(const file of ['client.js','style.css'])await p.route('**/'+file,r=>r.fulfill({path:file}));
 await p.route('**/api',async r=>{
  const op=r.request().postDataJSON().op;
  if(op==='init'){
   const info=await (await r.fetch()).json();
   return r.fulfill({json:{...info,hosts:['Local','atlas','orion','third'],profileChat:true}});
  }
  return r.fulfill({json:{value:({info:workspace,git:{files:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[op]||{})}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const req=JSON.parse(raw),send=obj=>ws.send(JSON.stringify(obj));
  requests.push(req);
  if(req.op==='list')send({list:rows});
  if(req.op==='catalog')send({agent:req.agent,catalog:{models:[]}});
  if(req.op==='threads')send({agent:req.agent,threads:[],historyRequest:req.historyRequest});
  if(req.op==='remove'){
   const i=rows.findIndex(x=>x.id===req.id&&x.host===req.host);
   if(i>=0)send({removed:rows.splice(i,1)[0].id,ref:req.ref});
  }
 }));
 await p.addInitScript(({workspace,data})=>{
  if(window!==top)return;
  sessionStorage.workspace=JSON.stringify(workspace);
  localStorage['agentcode.chatProjects.v1']=JSON.stringify(data);
 },{workspace,data});
 await p.goto('http://127.0.0.1:4173/');
 await p.waitForSelector('#welcome');
 await p.click('#splitChat');
 const right=p.frameLocator('#secondChat');
 await right.locator('#welcome').waitFor();
 const popup=p.locator('#popup'),list=p.locator('#historyList');
 const titles=async()=> (await list.locator('.historyTitle strong').allTextContents()).sort();
 const expected=[host+' private',host+' running','Shared project item'].sort();
 let bounds;
 for(const pane of [p,right]){
  await pane.locator('#history').click();
  await list.getByText(host+' private',{exact:true}).waitFor();
  assert.deepEqual(await titles(),expected);
  assert(await p.locator('#hiddenSessions').isHidden());
  const box=await popup.boundingBox();
  assert(Math.abs(box.x+box.width/2-790)<2&&Math.abs(box.y+box.height/2-439)<2);
  if(bounds)assert.deepEqual(bounds,box);
  bounds=box;
  assert.equal(await right.locator('#popup[open]').count(),0);
  if(pane===p)await p.click('#dismiss');
 }
 await p.fill('.historySearch input',other+' private');
 assert.deepEqual(await titles(),[]);
 await p.fill('.historySearch input','');
 await p.selectOption('#historyHost',other);
 assert.deepEqual(await titles(),['Shared project item']);
 await p.click('.projectStrip [data-project=""]');
 assert.deepEqual(await titles(),[host+' private',host+' running'].sort());
 await p.click('.projectStrip [data-project="*"]');
 assert.deepEqual(await titles(),expected);
 await p.click('#newChatProject');
 await p.fill('#decision input','Temporary');
 await p.press('#decision input','Enter');
 await p.waitForSelector('.projectStrip [aria-label=Temporary]');
 await p.click('.projectStrip [data-project="*"]');
 await list.locator('.projectChat').filter({hasText:host+' private'}).locator('.renameSession').click();
 assert.equal(await right.locator('#decision').count(),0);
 await p.fill('#decision input','Scoped title');
 await p.press('#decision input','Enter');
 await list.getByText('Scoped title',{exact:true}).waitFor();
 const aliases=await p.evaluate(()=>JSON.parse(localStorage['agentcode.chatProjects.v1']).titles);
 assert.deepEqual(aliases,{[key(host,'codex','cli','same-id')]:'Scoped title'});
 await list.locator('.projectChat').filter({hasText:'Shared project item'}).locator('.moveProject').click();
 await p.locator('.projectChooser').getByText('미분류',{exact:true}).click();
 assert.deepEqual(await titles(),['Scoped title',host+' running'].sort());
 await list.locator('.projectChat').filter({hasText:'Scoped title'}).locator('.deleteSession').click();
 await p.click('#decisionAccept');
 await list.getByText('Scoped title',{exact:true}).waitFor({state:'hidden'});
 assert.deepEqual(requests.filter(x=>x.op==='remove').map(x=>[x.host,x.id]),[[host,host+'-chat']]);
 assert(!requests.some(r=>r.op==='threads'&&r.host!==host));
 await p.click('#dismiss');
 await p.click('#chatProjectButton');
 await p.locator('#projectPane').waitFor();
 assert.deepEqual(await p.locator('#projectPane .railTitle').allTextContents(),[host+' running']);
 await p.click('#chatProjectButton');
 await right.locator('#draft').fill('/ps');await right.locator('#draft').press('Enter');
 await p.locator('#runningChats').waitFor();
 assert.deepEqual(await p.locator('#runningChats .historyTitle strong').allTextContents(),[host+' running']);
 assert.deepEqual(errors,[]);
 console.log('PASS',host,'host filter, projects, identical CLI ids, both centered columns, rename, delete, rail, running');
 }finally{await p.close();}
}
try{
 for(const pair of [['atlas','orion'],['orion','atlas']])await verify(...pair);
}finally{await browser.close();}
