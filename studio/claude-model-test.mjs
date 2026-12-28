// No provider calls. Use a synthetic SDK initialization response and the real picker.
import {chromium} from 'playwright-core';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {prepareWorkbench,mockChat} from './test-workbench.mjs';
const result=spawnSync('python',['-c',String.raw`
import json,turn
from unittest.mock import patch
rows=[
 dict(value='default',displayName='Default',resolvedModel='claude-opus-5-5'),
 dict(value='opus',displayName='Opus',resolvedModel='claude-opus-5-5'),
 dict(value='claude-fable-5-1[1m]',displayName='Fable',resolvedModel='claude-fable-5-1',supportedEffortLevels=['low','max']),
 dict(value='sonnet',displayName='Sonnet',description='Sonnet 5.6 · Efficient'),
 dict(value='haiku',displayName='Haiku',resolvedModel='claude-haiku-4-5-20251001')]
with patch('turn.subprocess.run') as run:
 run.return_value.stdout=json.dumps(dict(type='control_response',response=dict(request_id='catalog',response=dict(models=rows)))).encode()
 models=turn.claude_models('claude')
 assert json.loads(run.call_args.kwargs['input'])['request']=={'subtype':'initialize'}
 assert turn.claude_model_arg(models[2]['id'])==rows[2]['value']
 assert models[-1]['efforts']==[]
 print(json.dumps(models))
`],{encoding:'utf8'});
assert.equal(result.status,0,result.stderr);
const models=JSON.parse(result.stdout);
assert.deepEqual(models.map(m=>m.label),['Default · Opus 5.5','Opus 5.5','Fable 5.1 · 1M','Sonnet 5.6','Haiku 4.5']);
const b=await chromium.launch({channel:'chrome'});
try{
 const p=await b.newPage({viewport:{width:1450,height:870}});
 p.setDefaultTimeout(17000);
 await prepareWorkbench(p);
 await p.route('**/client.js',r=>r.fulfill({path:'client.js'}));
 await p.route('**/api',async r=>{
  if(r.request().postDataJSON()?.op!=='init')return r.continue();
  const json=await (await r.fetch()).json();json.hosts=['Local'];return r.fulfill({json});
 });
 const sent=[];
 await p.routeWebSocket(mockChat,ws=>ws.onMessage(data=>{
  const r=JSON.parse(data);
  if(r.op==='list')ws.send(JSON.stringify({profiles:true,list:[]}));
  if(r.op==='catalog')ws.send(JSON.stringify({agent:r.agent,catalog:{models:r.agent==='claude'?models:[]}}));
  if(r.op==='send')sent.push(r);
 }));
 await p.goto('http://127.0.0.1:4173');
 await p.selectOption('#agent','claude');
 await p.waitForFunction(()=>document.querySelector('#modelPicker')?.textContent.includes('Opus 5.5'));
 assert.equal(await p.locator('#model option').count(),5);
 await p.click('#modelPicker');
 await p.locator('#composerMenu [role=option]').filter({hasText:'Fable 5.1'}).click();
 await p.click('#effortPicker');
 await p.click('#composerMenu [data-value=max]');
 await p.fill('#draft','fixture');
 await p.press('#draft','Enter');
 for(let i=0;i<50&&!sent.length;i++)await p.waitForTimeout(100);
 assert.equal(sent[0]?.model,models[2].id);
 assert.equal(sent[0]?.effort,'max');
 console.log('PASS Claude CLI versions, default, 1M context and effort in chat request');
}finally{await b.close()}
