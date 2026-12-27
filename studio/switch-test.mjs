import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:process.argv.includes('--panel')?1920:1400,height:860}});
p.setDefaultTimeout(24000);
const hosts=['Local','alpha','beta','gamma','offline','removed'];
const preflights=[];
const origin=process.env.TEST_ORIGIN || 'http://127.0.0.1:4173';
const terminal=process.argv.includes('--terminal');
const restored=process.argv.includes('--restored');
const offlineRestore=process.argv.includes('--offline-restore');

const installTest=process.argv.includes('--install-ui');
const installed={codex:false,claude:false,agy:false};
let installRequests=0;
const prefills=[];
let fakeShell;
let terminalOutput='', connections=0, launches=0;
if(terminal){
 // xterm may draw text on a WebGL canvas. Check real PTY responses to
 // keyboard input instead of depending on DOM-renderer internals.
 p.on('websocket',ws=>{
  if(!ws.url().includes('/pty/'))return;
  connections++;
  ws.on('framereceived',({payload})=>terminalOutput+=payload);
 });
 p.on('console',m=>{if(/terminal|remote-ssh|profile|ssh shell/i.test(m.text()))console.log(m.text().slice(0,190))});
}
const targets=h=>'#hostList [data-host="'+h+'"]';
const frame=async h=>h==='Local'?p.mainFrame():p.frames().find(f=>f.name()===h || f===frames.get(h));
const frames=new Map();
let loads=0;
p.on('load',()=>loads++);
p.on('pageerror',e=>console.log('ERROR',e.message.slice(0,120)));
p.on('console',m=>{if(m.type()==='error'&&!/Failed to load|vsda|punycode/.test(m.text()))console.log(m.text().slice(0,120))});
const go=async(from,h)=>{
 const f=await frame(from);
 const start=Date.now();
 await f.click(targets(h));
 await p.waitForFunction(h=>document.body.dataset.workspaceHost===h,h);
 if(h!=='Local')frames.set(h,await (await p.locator('iframe.workspaceFrame.front').elementHandle()).contentFrame());
 console.log('switch',from,h,Date.now()-start,'ms',await p.locator('iframe.workspaceFrame').count(),'frames');
 return Date.now()-start;
};
try{
 if(process.argv.includes('--stage')){
  await p.route('**/client.js',r=>r.fulfill({path:'dist/switch/'+(process.argv.includes('--stub')?'test-client.js':'client.js')}));
  await p.route('**/style.css',r=>r.fulfill({path:'dist/switch/style.css'}));
  await p.route('**/out/workspace-switch.js',r=>r.fulfill({path:'workspace-switch.js'}));
  await p.route('**/out/bots.js',r=>r.fulfill(process.argv.includes('--stub')?{contentType:'text/javascript',body:'export function createBotShelf(){}'}:{path:'bots.js'}));
 }
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init'){const json=await (await route.fetch()).json();json.hosts=hosts;if(!terminal)json.profileChat=true;return route.fulfill({json});}
  if(!hosts.slice(1).includes(r.host))return route.continue();
  if(installTest && r.op==='cliStatus')return route.fulfill({json:{value:installed}});
  if(installTest && r.op==='launch'){
   assert.equal(r.host,'alpha');
   assert.equal(r.agent,'shell');
   installRequests++;
   // No real shell, even if the tested extension were to send a newline.
   return route.fulfill({json:{id:'test-prefill-'+installRequests}});
  }
  if(r.op==='info')preflights.push(r.host);
  if(!terminal&&r.op==='launch')return route.fulfill({json:{error:'No shell in mock workspace'}});
  if(terminal&&['launch','syntax'].includes(r.op)){
   if(r.op==='launch')launches++;
   assert.equal(r.host,'alpha');
   assert.equal(r.root,'/home/demo/project');
   console.log('host API',r.op);
   return route.continue({postData:JSON.stringify({...r,host:'Local',root:process.cwd()})});
  }
  if(r.host==='offline')return route.fulfill({json:{error:'Host offline'}});
  if(r.path?.startsWith('/.vscode')||r.path?.startsWith('/.git'))return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const root=r.root.replace(/^~/,'/home/demo');
  const value=r.op==='info'?(r.capabilities?{root,reviewWrite:true}:root):r.op==='list'?(r.preview?{root,entries:[['project',2]]}:[['main.py',1]]):r.op==='git'?{files:[],branches:['main'],branch:'main'}:r.op==='stat'?{type:r.path?.endsWith('.py')?1:2,mtime:2,ctime:1,size:12}:r.op==='read'?Buffer.from(terminal?'if True\n    pass\n':'print("'+r.host+'")\n').toString('base64'):{};
  return route.fulfill({json:{value}});
 });
 const sent=[];
 if(installTest){
  // Worker sockets bypass page.routeWebSocket. Use a capture-only loopback
  // server and substitute its endpoint for the PTY data channel.
  const {WebSocketServer}=await import('ws');
  fakeShell=new WebSocketServer({host:'127.0.0.1',port:0});
  await new Promise(resolve=>fakeShell.once('listening',resolve));
  fakeShell.on('connection',ws=>ws.on('message',raw=>{
   const {input}=JSON.parse(raw);
   if(input)prefills.push(input);
  }));
  await p.route('**/client.js',async route=>{
   const response=await route.fetch();
   const body=(await response.text()).replace('(owner||location.origin)',JSON.stringify('http://127.0.0.1:'+fakeShell.address().port));
   await route.fulfill({response,body});
  });
 }
 let history,replySocket;
 await p.routeWebSocket(/:4[15]7[47]\//,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);sent.push(r);
  if(r.op==='list')ws.send(JSON.stringify({list:[],profiles:true}));
  if(r.op==='catalog'&&r.agent==='agy')return ws.send(JSON.stringify({agent:r.agent,catalog:{models:[],identity:{signedIn:true,label:'test@example.invalid'},quota:[{minutes:10080,group:'Gemini Models',used:4},{minutes:10080,group:'Other models',used:12}]}}));
  if(r.op==='catalog')ws.send(JSON.stringify({catalog:{models:[],quota:[{minutes:300,used:r.account&&process.argv.includes('--accounts')?87:25}]},agent:r.agent}));
  if(r.op==='send'){
   replySocket=ws;
   history={id:'c1',host:r.host,root:r.root,agent:r.agent,options:{mode:r.mode},turns:[{id:r.regenerate?'turn2':'turn1',prompt:'Explain project',answer:r.regenerate?'Replaced':'Initial',images:[],tools:[],changes:[],time:Date.now()}]};
   ws.send(JSON.stringify({selected:history.id}));
  }
  if(r.op==='get')ws.send(JSON.stringify({history:history||null}));
 }));
 await p.addInitScript(hosts=>{
  for(const h of hosts.slice(1))localStorage['lastFolder:'+h]='/home/demo/project';
  localStorage.removedSSHHosts=JSON.stringify(['removed']);
 },hosts);
 if(restored||offlineRestore)await p.addInitScript(host=>{
  if(window===top&&!sessionStorage.seeded){
   sessionStorage.seeded='true';
   sessionStorage.workspace=JSON.stringify({host,root:'/home/demo/project'});
  }
 },offlineRestore?'offline':'alpha');
 await p.goto(origin);
 await p.getByText(/No, I don't trust the authors/).first().click({timeout:14000}).catch(()=>{});
 await p.waitForSelector('#welcome');
 await (await import('./test-workbench.mjs')).prepareWorkbench(p);
 if(offlineRestore){
  await p.waitForFunction(()=>document.body.dataset.workspaceHost==='Local');
  assert.equal(loads,1);
  console.log('PASS unavailable restored host falls back without reloading');
 }else if(process.argv.includes('--accounts')){
  const agy=p.locator('#accountStrip [data-provider=agy]');
  await agy.getByText('7d 88%').waitFor();
  await p.locator('#accountStrip').screenshot({path:'dist/account-strip.png'});
  await agy.click();
  await p.locator('#accountPanel').getByText('Gemini Models').waitFor();
  assert.match(await p.innerText('#accountPanel'),/test@example.invalid/);
  assert.equal(await p.locator('#accountPanel progress').count(),2);
  assert.equal(await p.locator('#accountPanel #addAccount').isVisible(),true);
  await p.locator('#accountPanel strong').first().click();
  assert.equal(await p.inputValue('#agent'),'agy');
  console.log('PASS Antigravity account, group quotas and switch');
  await p.locator('#accountStrip [data-provider=codex]').click();
  for(const name of ['Personal','Lab']){
   await p.click('#addAccount');
   await p.fill('#decision input',name);
   await p.click('#decisionAccept');
   await p.waitForSelector('#accountPanel');
  }
  await p.waitForFunction(()=>document.querySelectorAll('#accountPanel progress').length===3);
  await p.screenshot({path:'dist/account-panel.png'});
  assert.equal(await p.locator('#accountPanel .accountCard').count(),3);
  await p.getByText('Personal',{exact:true}).filter({visible:true}).first().click();
  assert.match(await p.innerText('#accountStrip'),/13%/);
  await go('Local','alpha');
  const a=await frame('alpha');
  await a.fill('#draft','test');
  await a.click('#send');
  await a.waitForSelector('.turn');
  await go('alpha','Local');
  replySocket.send(JSON.stringify({session:{...history,running:false},turn:{...history.turns[0],answer:'Reply ready'}}));
  await p.locator(targets('alpha')+'[data-unread=true]').waitFor();
  await p.screenshot({path:'dist/unread.png'});
  await go('Local','alpha');
  await a.locator(targets('alpha')+'[data-unread=false]').waitFor();
  assert.match(await a.innerText('#messages'),/Reply ready/);
  await a.click('#allAccounts');
  await a.locator('.accountRoute').filter({hasText:'Personal'}).click();
  await p.waitForSelector('#accountPanel');
  assert.equal(await p.evaluate(()=>document.body.dataset.workspaceHost),'Local');
  console.log('PASS account switching, usage by account, background notification and read state');
 }else if(installTest){
  await go('Local','alpha');
  const f=await frame('alpha');
  await f.locator('.part.panel .xterm-helper-textarea').first().waitFor({state:'attached'});
  await p.waitForFunction(()=>document.body.dataset.workspaceHost==='alpha');
  for(let i=0;i<100&&installRequests===0;i++)await p.waitForTimeout(60);
  assert.equal(installRequests,1);
  const banner=f.locator('#cliInstall');
  for(const [id,label] of [['codex','Codex'],['claude','Claude Code'],['agy','Antigravity']]){
   await f.selectOption('#agent',id);
   await banner.filter({hasText:label}).waitFor();
   await f.fill('#draft','preserve me');
   await f.click('#send');
   assert.equal(await f.inputValue('#draft'),'preserve me');
   assert(!sent.some(m=>m.op==='send'));
   const before=installRequests;
   await banner.locator('button.primary').click();
   for(let i=0;i<100&&prefills.length===before-1;i++)await p.waitForTimeout(100);
   assert.equal(installRequests,before+1);
   assert.equal(prefills.length,before);
   if(id==='agy')assert.equal(prefills[before-1],'curl -fsSL https://antigravity.google/cli/install.sh | bash');
   else assert.match(prefills[before-1],id==='codex'?/chatgpt\.com\/codex\/install\.sh/:/claude\.ai\/install\.sh/);
   assert.doesNotMatch(prefills[before-1],/[\r\n]/);
   installed[id]=true;
   if(id==='agy')Object.assign(installed,{agySnap:false,agyPath:'/home/demo/.local/bin/agy'});
   await banner.getByText('다시 확인').click();
   await banner.waitFor({state:'hidden'});
   await f.fill('#draft','');
  }
  console.log('PASS missing CLI banner, SSH terminal action, draft retention and refresh');
  Object.assign(installed,{agy:true,agySnap:true,agyPath:'/snap/bin/agy'});
  await f.fill('#draft','preserve agy draft');
  await f.click('#more');
  const runtime=f.locator('#agyRuntime');
  await runtime.getByText('Snap · /snap/bin/agy').waitFor();
  assert.match(await f.getAttribute('#modePicker','title'),/Snap/);
  await runtime.screenshot({path:'dist/agy-ssh-snap.png'});
  const commands=prefills.length;
  await runtime.getByText('일반 CLI 터미널에서 설치').click();
  for(let i=0;i<100&&prefills.length===commands;i++)await p.waitForTimeout(100);
  assert.equal(prefills.length,commands+1);
  assert.equal(prefills.at(-1),'curl -fsSL https://antigravity.google/cli/install.sh | bash');
  assert.doesNotMatch(prefills.at(-1),/[\r\n]/);
  await f.click('#more');
  await runtime.locator('button:enabled').last().waitFor();
  Object.assign(installed,{agySnap:false,agyPath:'/home/demo/.local/bin/agy'});
  await runtime.getByText('다시 확인').click();
  await runtime.getByText('사용자 설치본 · /home/demo/.local/bin/agy').waitFor();
  await runtime.getByText('일반 CLI 터미널에서 설치').waitFor({state:'hidden'});
  assert.doesNotMatch(await f.getAttribute('#modePicker','title'),/Snap/);
  assert.equal(await f.inputValue('#draft'),'preserve agy draft');
  assert(!sent.some(m=>m.op==='send'));
  await runtime.screenshot({path:'dist/agy-ssh-native.png'});
  console.log('PASS Antigravity Snap detection, reviewed prefill without Enter, standalone priority and SSH draft');
 }else if(terminal){
  if(restored){
   frames.set('alpha',p.mainFrame());
   await p.waitForFunction(()=>document.body.dataset.workspaceHost==='alpha');
  }else{
   if(process.argv.includes('--warm')){
    await p.waitForFunction(()=>document.body.dataset.preloaded==='true',null,{timeout:90000});
    assert.equal(launches,0);
   }
   await go('Local','alpha');
  }
  const f=await frame('alpha');
  f.setDefaultTimeout?.(12500);
  const command=id=>f.evaluate(id=>window.commands.executeCommand(id),id);
  const auto=f.locator('.part.panel .xterm-helper-textarea').first();
  await auto.waitFor({state:'attached',timeout:18000});
  await f.locator('.part.panel .xterm').first().waitFor({state:'visible'});
  assert.equal(loads,1);
  console.log('PASS first SSH visit opens terminal without pressing +');
  await f.locator('.sidebar .monaco-list-row').filter({hasText:'main.py'}).first().dblclick();
  for(const id of ['workbench.actions.view.problems','workbench.action.output.toggleOutput']){
   await command(id);
   if(id==='workbench.actions.view.problems')await f.locator('.part.panel').filter({hasText:/expected|syntax/i}).waitFor({timeout:9000});
   else {await command('agentcode.ssh.output');await f.locator('.part.panel').filter({hasText:/Connected/}).waitFor({timeout:9000});}
   console.log('PANEL',id,(await f.locator('.part.panel').innerText()).slice(0,160));
  }
  if(process.argv.includes('--panel'))await f.locator('.part.panel .title').getByText('Terminal',{exact:true}).first().click();
  else await command('workbench.action.terminal.focus');
  const input=f.locator('.part.panel .xterm-helper-textarea').first();
  await input.waitFor({state:'attached',timeout:13000});
  async function waitForResponse(pattern){
   const deadline=Date.now()+18000;
   while(Date.now()<deadline&&!pattern.test(terminalOutput))await p.waitForTimeout(80);
   assert.match(terminalOutput,pattern);
  }
  await waitForResponse(/[$#>]/);
  await input.focus();
  await p.keyboard.type(real?"marker=AGENTCODE_; printf '%s%s\\n' \"$marker\" PTY_OK":"$marker='AGENTCODE_'; Write-Output ($marker + 'PTY_OK')");
  await p.keyboard.press('Enter');
  await waitForResponse(/AGENTCODE_PTY_OK/);
  if(!restored){
   await go('alpha','Local');await go('Local','alpha');
  }
  await input.focus();
  await p.keyboard.type(real?"printf '%s%s\\n' \"$marker\" STILL_HERE":"Write-Output ($marker + 'STILL_HERE')");
  await p.keyboard.press('Enter');
  await waitForResponse(/AGENTCODE_STILL_HERE/);
  assert.equal(connections,1);assert.equal(launches,1);assert.equal(loads,1);
  await command('workbench.action.terminal.kill');
  console.log('PASS profile, PTY input/output and session retention');
 }else
 if(!process.argv.includes('--only-bots')){
 await p.waitForFunction(()=>document.body.dataset.preloaded==='true',null,{timeout:90000});
 assert.deepEqual(preflights.sort(),['alpha','beta','gamma','offline']);
 assert.equal(await p.locator('iframe.workspaceFrame[data-ready=true]').count(),0);
 assert.equal(await p.locator('iframe.workspaceFrame.front').count(),0);
 assert.deepEqual(await p.locator('#hostList [data-resident=true]').evaluateAll(list=>list.map(node=>node.dataset.host)),['Local','alpha','beta','gamma']);
 assert.equal(await p.evaluate(()=>document.body.dataset.workspaceHost),'Local');
 assert(!sent.some(r=>hosts.slice(1).includes(r.host)));
 console.log('PASS lightweight SSH preload, offline isolation, removed hosts skipped, no remote chat started');
 await go('Local','alpha');
 const a=await frame('alpha');
 await a.fill('#draft','alpha draft');
 await a.locator('.sidebar .monaco-list-row').filter({hasText:'main.py'}).first().dblclick();
 await a.waitForSelector('.monaco-editor .view-lines');
 await go('alpha','beta');
 const beta=await frame('beta');
 assert.equal(await beta.inputValue('#draft'),'');
 assert(await go('beta','alpha')<1500);
 assert.equal(await a.inputValue('#draft'),'alpha draft');
 assert(await a.isVisible('.monaco-editor .view-lines'));
 await a.fill('#draft','');
 await a.click(targets('offline'));
 await a.locator('#notice').filter({hasText:'Host offline'}).waitFor();
 await go('alpha','gamma');
 await go('gamma','Local');
 assert.equal(loads,1);
 assert.equal(await p.locator('iframe.workspaceFrame').count(),3);
 await go('Local','alpha');
 assert(await a.isVisible('.monaco-editor .view-lines'));
 await go('alpha','Local');
 console.log('PASS retained editor, draft isolation, failure, all workspaces resident and no navigation');
 }
 if(process.argv.includes('--bots'))await (await import('./bot-ui-test.mjs')).testBots({p,frame,frames,sent,go});
} catch(e){
 console.log('status',await p.locator('#notice').textContent(),await p.locator('#switchStatus').allTextContents(),await p.locator('iframe.workspaceFrame').count());
 const f=frames.get('alpha');
 if(terminal&&f)console.log('SSH UI',await f.locator('.part.panel .xterm').count(),await f.locator('.notification-toast').allTextContents());
 await p.screenshot({path:terminal?'dist/terminal-error.png':'dist/transition-error.png'});throw e;
}finally{await b.close();fakeShell?.close()}

