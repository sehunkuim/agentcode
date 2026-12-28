import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({viewport:{width:1580,height:936}});
p.setDefaultTimeout(28000);
const host='alpha',root='/sandbox',suffix='vllm/v1/attention/backends/flashinfer.py';
const site='runtime/lib/python3.14/site-packages',file=site+'/'+suffix,reads=[],errors=[];
const fixture=Array.from({length:2200},(_,i)=>i===2130?'self.page_size = sizes':'# line '+(i+1)).join('\n');
const content=Buffer.from(fixture).toString('base64');
const events=[
 {type:'commandExecution',command:'SITE='+root+'/'+site+'; sed -n "2100,2175p" "$SITE/'+suffix+'"'},
 {type:'commandExecution',command:'SITE='+root+'/'+site+'; grep -n -C 8 "self.page_size =" "${SITE}/'+suffix+'" | head -n 40',output:'2129-before\n2131:self.page_size = sizes\n2132-after'},
 {type:'commandExecution',command:'grep -n "size" "$ENV_ROOT/'+suffix+'"',output:'2131:self.page_size = sizes'},
 {type:'Read',path:root+'/'+file,offset:28,limit:2},
 {type:'Read',path:'/another/unrelated.py',start:3},
 {type:'commandExecution',command:'ssh beta "cat /sandbox/private.py"'},
 {type:'Edit',path:root+'/'+file,positioned:true,patch:'@@ -419,2 +419,3 @@\n context\n-old\n+new\n+extra\n@@ -549,2 +550,2 @@\n-old\n+fixed\n context'}
].map((v,i)=>({id:'op'+i,cwd:root,status:'completed',...v}));
try{
 await prepareWorkbench(p);
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(w=>{if(window.top!==window)return;sessionStorage.workspace=JSON.stringify(w);sessionStorage.chatId='demo';},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init')return route.fulfill({json:{...await (await route.fetch()).json(),hosts:['Local',host],profileChat:true}});
  if(r.root==='/another'&&r.op==='stat'&&r.path==='/unrelated.py')return route.fulfill({json:{value:{type:1,size:fixture.length,mtime:1,ctime:1}}});
  if(r.op==='stat'&&r.path&&r.path!=='/'&&r.path!=='/'+file&&!file.startsWith(r.path.slice(1)+'/'))return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  if(r.op==='read')reads.push(r.path);
  if(r.op==='launch')return route.fulfill({json:{error:'No terminal'}});
  const value={info:{root:r.root||root,reviewWrite:true},git:{repository:false,files:[],branches:[]},stat:{type:r.path==='/'+file?1:2,size:fixture.length,mtime:1,ctime:1},list:[],read:content,findSource:r.name===suffix?[file]:[],cliStatus:{codex:true}}[r.op]??{};
  return route.fulfill({json:{value}});
 });
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw),send=o=>ws.send(JSON.stringify(o));
  if(r.op==='list')send({list:[]});
  if(r.op==='catalog')send({catalog:{models:[]},agent:r.agent});
  if(r.op==='files')send({files:[]});
  if(r.op==='get')send({history:{host,root,id:'demo',agent:'codex',turns:[{id:'check',prompt:'Review the page size',time:Date.now(),answer:'파일 확인 완료 · **검토 결과** `page_size`',changes:[],activities:events}]}});
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('.eventList');
 await p.locator('.eventList').first().evaluate(d=>d.open=true);
 const palette=()=>p.evaluate(()=>{
  const css=(s,attr='color',pseudo)=>getComputedStyle(document.querySelector(s),pseudo)[attr];
  const vars={};
  for(const k of ['activityBar-background','activityBar-foreground','sideBar-background','sideBar-foreground','editor-background','editor-foreground','foreground','input-foreground','input-background','descriptionForeground'])vars[k]=document.documentElement.style.getPropertyValue('--studio-'+k);
  return {vars,scheme:document.documentElement.style.colorScheme,targets:css('#targets','backgroundColor'),active:css('#hostList button[data-active=true]'),inactive:css('#hostList button[data-host=Local]'),draft:css('#draft'),placeholder:css('#draft','color','::placeholder'),body:css('.turn .body'),actions:css('.eventTarget'),chat:css('#messages','backgroundColor'),font:css('#targets','fontFamily')};
 });
 const setTheme=async (name,frame=p)=>{
  await frame.locator('#draft').fill('/theme');
  await frame.locator('#draft').press('Enter');
  const input=frame.locator('.quick-input-widget input:visible').first();
  await input.fill(name);
  const target=frame.locator('.quick-input-widget .monaco-list-row').filter({hasText:name}).first();
  await target.click();
  await input.waitFor({state:'hidden'});
  await p.waitForTimeout(420);
 };
 const rows=p.locator('.eventList [data-action]');
 const clickFile=async (id,line,end=line)=>{
  const row=rows.filter({has:p.locator('summary')}).and(p.locator('[data-action="'+id+'"]'));
  const target=row.locator('button.eventTarget');
  await target.click();
  await p.waitForFunction(async ({file,line,end})=>{
   const c=await window.commands.executeCommand('studio.activeContext');
   return c?.path.endsWith('/'+file)&&c.start===line&&c.end===end&&!!c.selection;
  },{file,line,end});
  assert(!await row.evaluate(n=>n.open));
 };

 await p.waitForFunction(()=>document.documentElement.style.colorScheme);
 assert.equal(await rows.and(p.locator('[data-action="op0"]')).locator('.eventLines').innerText(),'#L2100-2175');
 assert.equal(await rows.and(p.locator('[data-action="op3"]')).locator('.eventLines').innerText(),'#L28-29');
 await clickFile('op0',2100,2175);
 await clickFile('op1',2131);
 await clickFile('op3',28,29);
 await clickFile('op6',420,421);
 await p.locator('[data-action="op6"] .extraRanges button').click();
 await p.waitForFunction(async()=>{const c=await window.commands.executeCommand('studio.activeContext');return c.start===550&&c.selection==='# line 550';});
 await clickFile('op2',2131);
 assert.equal(await p.locator('[data-action=op5] button.eventTarget').count(),0);
 assert(!reads.some(path=>path.includes('$')||path.includes('unrelated.py')));
 await p.locator('[data-action=op1] .eventVerb').click();
 assert(await p.locator('[data-action=op1] pre').first().isVisible());
 await p.locator('[data-action=op1] .eventVerb').click();
 await p.click('#splitChat');
 const second=p.frameLocator('#secondChat');
 await p.waitForSelector('#secondChat[data-ready=true]');
 await second.locator('#draft').waitFor();
 console.log('PASS SSH activity links, ranges, suffix lookup and grep context');
 await p.waitForFunction(()=>document.documentElement.style.colorScheme==='dark');
 const dark=await palette();
 await setTheme('Light 2026');
 const light=await palette();

 for(const prop of ['targets','active','inactive','draft','placeholder','body','actions','chat'])assert.notEqual(light[prop],dark[prop],prop);
 assert.equal(light.scheme,'light');
 assert.equal(light.targets,light.chat);
 assert.equal(await second.locator('#draft').evaluate(n=>getComputedStyle(n).color),light.draft);
 assert(!errors.length,JSON.stringify(errors));
 console.log('PASS light theme, SSH rail, labels, chat, split pane and input');
 await p.click('#splitChat');
 if(await p.locator('#notice button[aria-label]').last().isVisible())await p.locator('#notice button[aria-label]').last().click();
 await p.locator('#targets').screenshot({path:'dist/rail-theme.png'});
 await p.locator('#agents').screenshot({path:'dist/activity-theme.png'});
 await p.locator('[data-action=op4] .eventTarget').click();
 await p.waitForSelector('#decision');
 assert(!reads.includes('/unrelated.py'));
 await p.click('#decisionAccept');
 const visible=p.locator('iframe.workspaceFrame.front');
 await visible.waitFor();
 const frame=await (await visible.elementHandle()).contentFrame();
 await frame.waitForFunction(async()=>{const c=await window.commands?.executeCommand('studio.activeContext');return c?.path.endsWith('/unrelated.py')&&c.start===3;});
 await frame.waitForFunction(()=>document.documentElement.style.colorScheme==='light');
 await frame.locator('#draft').waitFor();
 await setTheme('Dark 2026',frame);
 await frame.locator('#hostList button[data-host=alpha]').click({button:'right'});
 await frame.locator('.residentWorkspace button').filter({hasText:'/sandbox'}).first().click();
 await visible.waitFor({state:'hidden'});
 await p.waitForFunction(()=>document.documentElement.style.colorScheme==='dark');
 assert.equal((await palette()).targets,dark.targets);
 assert.equal((await palette()).body,dark.body);
 assert.deepEqual(errors,[]);
 console.log('PASS external folder confirmation, original SSH workspace and dark theme restored');
} catch(e){
 console.log('fixture',errors,await p.locator('#notice').textContent(),await p.evaluate(async()=>window.commands?.executeCommand('studio.activeContext')),(await p.locator('.quick-input-widget').first().textContent().catch(()=>''))?.slice(0,290));throw e;
}finally{await browser.close();}
