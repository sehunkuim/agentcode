import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';

const browser=await chromium.launch({channel:'chrome'});
const viewport={width:1540,height:850};
const p=await browser.newPage({viewport});
const root='/fixture',host=process.argv.includes('--ssh')?'alpha':'Local';
const demo={id:'second',agent:'claude',host,root,title:'Secondary chat',time:Date.now(),running:false};
const widths=()=>p.evaluate(()=>{
 const width=id=>document.getElementById(id).getBoundingClientRect().width;
 return [width('agents'),width('secondChat'),width('chatDock')];
});
async function drag(handle,dx){
 const {x,y,width}=await p.locator(handle).boundingBox();
 await p.mouse.move(x+width/2,y+100);
 await p.mouse.down();
 await p.mouse.move(x+width/2+dx,y+100,{steps:8});
 await p.mouse.up();
 return widths();
}
function check(actual,expected){
 assert(actual.every((v,i)=>Math.abs(v-expected[i])<1),`Measured ${actual}, expected ${expected}`);
}
try{
 await prepareWorkbench(p);
 if(host!=='Local')await p.addInitScript(w=>{
  if(!localStorage.getItem('agentcode.lastWorkspace'))sessionStorage.workspace=JSON.stringify(w);
 },{host,root});
 if(!process.argv.includes('--installed')){
  await p.route('**/out/chat-layout.js',r=>r.fulfill({path:'chat-layout.js'}));
  await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 }
 await p.route('http://127.0.0.1:4176/session',r=>r.fulfill({json:{}}));
 await p.route('**/api',async r=>{
  const req=r.request().postDataJSON();
  if(req.op!=='init'){
   if(req.path&&req.path!=='/')return r.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
   const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},list:[],stat:{type:2,mtime:1,ctime:1,size:0}}[req.op]||{};
   return r.fulfill({json:{value}});
  }
  const json=await (await r.fetch()).json();
  return r.fulfill({json:{extensions:json.extensions,profileChat:true,root:host==='Local'?root:'/local',hosts:[...new Set(['Local',host])]}});
 });
 let saved=false;
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data);
  if(r.op==='list')ws.send(JSON.stringify({list:saved?[demo]:[],profiles:true}));
  if(r.op==='send'){
   saved=true;
   ws.send(JSON.stringify({selected:demo.id}));
  }
  if(r.op==='get'&&r.id===demo.id)ws.send(JSON.stringify({history:{...demo,turns:[{id:'fixture',prompt:'test',answer:'Saved reply',time:demo.time,finishedAt:demo.time,activities:{},changes:[]}]}}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:[],quota:[]}}));
 }));
 await p.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.evaluate(()=>{localStorage.dualWidth='906'});
 await p.click('#splitChat');
 await p.frameLocator('#secondChat').locator('#draft').waitFor();
 const second=p.frameLocator('#secondChat');
 await second.locator('#draft').fill('test');
 await second.locator('#send').click();
 await second.getByText('Saved reply').waitFor();
 check(await widths(),[450,450,906]);
 check(await drag('#chatSash',-50),[400,500,906]);
 check(await drag('#split',-120),[520,500,1026]);
 await p.click('#splitChat');
 await p.click('#splitChat');
 check(await widths(),[520,500,1026]);
 await p.setViewportSize({width:810,height:850});
 await p.waitForFunction(()=>document.getElementById('chatDock').clientWidth<670);
 const [left,right]=await widths();
 assert(left>=270&&right>=270);
 await p.setViewportSize(viewport);
 await p.waitForFunction(()=>document.getElementById('chatDock').clientWidth===1026);
 check(await widths(),[520,500,1026]);
 check(await drag('#split',350),[270,500,776]);
 check(await drag('#chatSash',350),[500,270,776]);
 await p.evaluate(()=>{
  sessionStorage.clear();
  // A second workspace can change these legacy defaults before a cold start.
  localStorage.setItem('secondary:agent','agy');
  localStorage.setItem('agent','claude');
 });
 await p.reload();
 await p.waitForFunction(host=>document.getElementById('place').title==='/fixture'&&document.getElementById('place').textContent.includes(host),host);
 assert.equal(await p.locator('#agent').inputValue(),'codex');
 await second.getByText('Saved reply').waitFor();
 assert.equal(await second.locator('#agent').inputValue(),demo.agent);
 assert.equal(await p.getByText('Saved reply').count(),0);
 check(await widths(),[500,270,776]);
 console.log('PASS outer resize, middle divider, minimum widths, viewport and saved split');
}finally{await browser.close()}
