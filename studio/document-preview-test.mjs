// Isolated package fixtures, served through the same virtual filesystem as SSH.
import {chromium} from 'playwright-core';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const fixtures=JSON.parse(execFileSync('python',['-I','-c',`
import io,zipfile,base64,json
def pack(files):
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:
        for name,text in files.items():z.writestr(name,text)
    return base64.b64encode(b.getvalue()).decode()
samples={
 'Report.docx':pack({'word/document.xml':'<w:document xmlns:w="urn:test"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Document preview</w:t></w:r></w:p><w:p><w:r><w:t>&lt;img src="https://external.invalid/" /&gt;</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table value</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'}),
 'Project.hwpx':pack({'Contents/section0.xml':'<section xmlns:hp="urn:test"><hp:p><hp:run><hp:t>검증 보고서</hp:t></hp:run><hp:run><hp:tbl><hp:tr><hp:tc><hp:p><hp:run><hp:t>실험 조건</hp:t></hp:run></hp:p></hp:tc></hp:tr></hp:tbl></hp:run></hp:p></section>',
 'Contents/section1.xml':'<section><p><run><t>측정 결과</t></run></p></section>'}),
 'Sales.xlsx':pack({'xl/sharedStrings.xml':'<sst><si><t>Quarter</t></si></sst>',
 'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1"><v>2026</v></c></row></sheetData></worksheet>'}),
 'Slides.pptx':pack({'ppt/slides/slide10.xml':'<slide><p><r><t>End</t></r></p></slide>','ppt/slides/slide1.xml':'<slide><p><r><t>Start</t></r></p></slide>'}),
 'Invalid.docx':pack({'word/document.xml':'<!DOCTYPE x SYSTEM "https://external.invalid/"><document><p><t>Bad</t></p></document>'}),
 'Oversized.hwpx':pack({'Contents/section0.xml':'<section>'+'x'*(9*1024*1024)+'</section>'})
}
print(json.dumps(samples))`],{encoding:'utf8'}));
const b=await chromium.launch({channel:'chrome'});
const p=await b.newPage({viewport:{width:1450,height:900}});
const local=process.argv.includes('--local');
const root=local?mkdtempSync(path.join(os.tmpdir(),'agentcode-documents-')):'/sandbox';
const host=local?'Local':'fixture',reads=[],errors=[];
if(local)for(const [name,base64] of Object.entries(fixtures))writeFileSync(path.join(root,name),Buffer.from(base64,'base64'),{flag:'wx'});
try{
 await prepareWorkbench(p);
 p.setDefaultTimeout(25000);
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',e=>{if(e.type()==='error'&&/document-preview|documentPreview/.test(e.text()))console.log('viewer',e.text().slice(0,320))});
 await p.addInitScript(w=>{if(window.top===window)sessionStorage.workspace=JSON.stringify(w)},{host,root});
 await p.route('**/api',async route=>{
  const r=route.request().postDataJSON();
  if(r.op==='init')return route.fulfill({json:{...await(await route.fetch()).json(),root,hosts:local?[host]:['Local',host],profileChat:true}});
  if(local)return route.continue();
  const file=fixtures[r.path?.slice(1)];
  if(r.op==='read')reads.push([r.host,r.path]);
  if(r.op==='write')errors.push('unexpected write');
  if(['read','stat'].includes(r.op)&&!file&&r.path&&r.path!=='/')return route.fulfill({json:{error:'Missing',code:'FileNotFoundError'}});
  const value={info:{root,reviewWrite:true},git:{files:[],branches:[]},stat:{type:file?1:2,size:file?Buffer.from(file,'base64').length:0,mtime:1,ctime:1},list:Object.keys(fixtures).map(name=>[name,1]),read:file,cliStatus:{codex:true}}[r.op]??{};
  return route.fulfill({json:{value}});
 });
 await p.route('https://external.invalid/**',r=>{errors.push('external request');return r.abort()});
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(raw=>{
  const r=JSON.parse(raw);
  if(r.op==='list')ws.send(JSON.stringify({list:[],profiles:true}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:[]}}));
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.waitForSelector('#welcome');
 await p.click('#draft');
 // studio.openSource is also available while the built-in extension registry starts.
 await p.waitForTimeout(2200);
 for(const [file,expected] of Object.entries({'Report.docx':['Document preview','<img src=','Table value'],'Project.hwpx':['검증 보고서','실험 조건','측정 결과'],'Sales.xlsx':['Quarter','2026'],'Slides.pptx':['Start','End'],'Invalid.docx':['암호화된 문서'],'Oversized.hwpx':['미리 보기 한도']})){
  await p.evaluate(async({file,host,root})=>{
   const h=[...new TextEncoder().encode(JSON.stringify([host,root]))].reduce((h,c)=>Math.imul(h^c,16777619)>>>0,2166136261).toString(36);
   const uri=host==='Local'?
     window.URI.from({scheme:'vscode-remote',authority:'127.0.0.1:4175',path:window.URI.file(root).path+'/'+file}):
     window.URI.from({scheme:'studio',authority:host+'-'+h,path:root+'/'+file});
   await window.commands.executeCommand('studio.openSource',uri);
  },{file,host,root});
  let text='',frame;
  for(let n=0;n<60&&!text;n++){
   await p.waitForTimeout(220);
   for(const f of p.frames())if(await f.locator('header strong').filter({hasText:file}).count()){
    const candidate=await f.locator('main').innerText();
    if(!candidate.includes('읽고 있습니다')){text=candidate;frame=f;break;}
   }
  }
  assert(text,'No viewer for '+file);
  let prev=-1;
  for(const key of expected){assert(text.indexOf(key)>prev,file+' '+text.slice(0,240));prev=text.indexOf(key)}
  assert.equal(await frame.locator('main img,main a,main script').count(),0);
  if(file==='Project.hwpx')assert.equal((text.match(/실험 조건/g)||[]).length,1);
  console.log('PASS',file);
 }
 if(local)for(const [name,base64] of Object.entries(fixtures)){
  assert.equal(readFileSync(path.join(root,name)).toString('base64'),base64);
 }
 else assert(Object.keys(fixtures).every(file=>reads.some(([name,target])=>name===host&&target==='/'+file)));
 assert.deepEqual(errors,[]);
} catch(e){
 console.log('reads',reads.slice(-10),'errors',errors,await p.locator('.notification-list-item-message').allTextContents());
 console.log('frames',p.frames().map(f=>f.url().split('?')[0].slice(0,68)));
 throw e;
 } finally{
 await b.close();
 if(local){
  for(const name of Object.keys(fixtures))unlinkSync(path.join(root,name));
  rmdirSync(root);
 }
}
