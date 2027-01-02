// Offline route test. Replace process creation before importing the SSH adapter.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
const original={spawn:cp.spawn,execFile:cp.execFile};
const calls=[];
cp.execFile=(file,args,opts,cb)=>{
 assert.equal(args[0],'-G');
 calls.push(args);
 const target=args.at(-1);
 const route=target==='destination'?'proxyjump gateway\n':'';
 cb(null,'hostname fixture.invalid\nuser fixture\nport 22\n'+route,'');
};
// promisify(execFile) expects a structured result.
cp.execFile[Symbol.for('nodejs.util.promisify.custom')]=(...args)=>new Promise((resolve,reject)=>
 cp.execFile(...args,(e,stdout,stderr)=>e?reject(e):resolve({stdout,stderr})));
cp.spawn=(file,args)=>{
 calls.push(args);
 const child=Object.assign(new EventEmitter(),{stderr:new PassThrough()});
 queueMicrotask(()=>child.emit('close',0));
 return child;
};
syncBuiltinESMExports();
try{
 const {sshLogin,sshTrace,spawnSsh,forgetSsh}=await import('./ssh-auth.mjs');
 const req={host:'destination',method:'agent'};
 for(const jump of ['-W','foo;command','destination','Local','user@host:22']){
  assert.equal((await sshLogin({...req,jump})).code,'invalidJump');
 }
 assert.equal(calls.length,0);
 assert((await sshLogin({...req,jump:'gateway'})).ok);
 assert.deepEqual(sshTrace(req.host).attempts[0].route,['gateway','destination']);
 spawnSsh(req.host,['-T',req.host,'terminal'],{});
 const routed=calls.filter(row=>row.includes('destination'));
 assert.equal(routed.length,3);
 assert(routed.every(row=>row[row.indexOf('-J')+1]==='gateway'));
 assert(routed.at(-1).includes('StrictHostKeyChecking=yes'));
 forgetSsh(req.host);
 console.log('PASS isolated jump selection, route validation, login probe and subsequent worker arguments');
}finally{
 Object.assign(cp,original);syncBuiltinESMExports();
}
const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage();
 await page.route('**/*',r=>r.abort());
 await page.setContent('<body></body>');
 await page.addStyleTag({content:fs.readFileSync('style.css','utf8')});
 await page.addScriptTag({content:fs.readFileSync('ssh-login.js','utf8').replace('export async function sshLogin','async function sshLogin')});
 await page.evaluate(()=>{
  window.attempts=[];
  window.login=sshLogin('destination',{request:async(op,args)=>{
   if(op==='sshTrace')return {attempts:[],jumpHosts:['Local','gateway','destination']};
   window.attempts.push([args.jump,args.trust]);
   if(!args.jump)return {ok:false,code:'jumpAuth'};
   if(!args.trust)return {ok:false,code:'untrusted',fingerprint:'SHA256:fixture'};
   return {ok:true};
  }});
 });
 const jump=page.locator('select[name=jump]');
 assert.equal(await jump.inputValue(),'');
 assert.equal(await jump.locator('option').count(),2);
 await page.locator('[data-method=agent]').click();
 await page.click('#decisionAccept');
 await page.locator('[role=status]').filter({hasText:'경유 서버에서'}).waitFor();
 await jump.selectOption('gateway');
 await page.click('#decisionAccept');
 assert(await page.locator('#decisionAccept').isDisabled());
 await page.locator('[name=trust]').check();
 await page.click('#decisionAccept');
 assert(await page.evaluate(()=>window.login));
 assert.deepEqual(await page.evaluate(()=>window.attempts),[[undefined,undefined],['gateway',undefined],['gateway','SHA256:fixture']]);
 console.log('PASS isolated login dialog, default route, gateway retry and explicit host key trust');
}finally{await browser.close()}
