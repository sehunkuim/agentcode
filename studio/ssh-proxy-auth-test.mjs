// No SSH executable, network destination, real profile or user key is used.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter,once} from 'node:events';
import {PassThrough} from 'node:stream';
import net from 'node:net';
import fs from 'node:fs';
import {chromium} from 'playwright-core';

const originals={execFile:cp.execFile,spawn:cp.spawn};
const config={
 gateway:'hostname gateway.invalid\nuser gate\nport 2222\n',
 'gateway.invalid':'hostname gateway.invalid\nuser gate\nport 2222\n',
 local:'hostname 127.0.0.1\nuser dest\nport 2022\nproxyjump gateway\nhostkeyalias training\n',
 explicit:'hostname 127.0.0.1\nuser dest\nport 2023\nproxyjump gate@gateway.invalid:2222\n',
 plain:'hostname direct.invalid\nuser solo\nport 22\n',
};
const calls=[];
let scenario;
cp.execFile=(file,args,opts,cb)=>{
 assert.equal(args[0],'-G');
 assert(config[args.at(-1)]);
 calls.push(args);
 cb(null,config[args.at(-1)],'');
};
cp.execFile[Symbol.for('nodejs.util.promisify.custom')]=(...args)=>new Promise((resolve,reject)=>
 cp.execFile(...args,(e,stdout,stderr)=>e?reject(e):resolve({stdout,stderr})));
async function ask(env,q){
 const socket=net.createConnection('\\\\.\\pipe\\'+env.AGENTCODE_PROMPT_PIPE);
 await once(socket,'connect');
 socket.write(Buffer.from(q).toString('base64')+'\n');
 let raw='';
 for await(const chunk of socket)raw+=chunk;
 return Buffer.from(raw.trim(),'base64').toString();
}
const failures=[];
cp.spawn=(file,args,opts)=>{
 calls.push(args);
 const child=Object.assign(new EventEmitter(),{stderr:new PassThrough()});
 const run=scenario;
 setImmediate(async()=>{
  try{
   const [code,err='',retain=false]=await run(q=>ask(opts.env,q),args,opts);
   if(err)child.stderr.write(err);
   child.emit('exit',code);
   if(!retain)child.emit('close',code);
  }catch(e){failures.push(e);child.emit('error',e);}
 });
 return child;
};
syncBuiltinESMExports();
try{
 const {sshLogin,spawnSsh,sshTrace,forgetSsh}=await import('./ssh-auth.mjs');
 const jump="gate@gateway.invalid's password:", pass="dest@127.0.0.1's password:";
 const request={host:'local',method:'password',password:'destination-value'};
 const login=async req=>{
  const result=await sshLogin(req);
  if(failures.length)throw failures[0];
  return result;
 };
 const trigger=async query=>{
  assert.equal(await query(jump),'');
  return [255,'gate@gateway.invalid: Permission denied (publickey,password).\r\nConnection closed by UNKNOWN port 65535\r\n',true];
 };
 for(const host of ['local','explicit']){
  scenario=trigger;
  const challenge=await login({...request,host});
  assert.equal(challenge.code,'jumpRequired');
  assert.equal(challenge.jumpName,host==='local'?'gateway':undefined);
  const req={...request,host,jumpPassword:'gateway-value',jumpRef:challenge.jumpRef};
  const before=calls.length;
  assert.equal((await login({...req,jumpRef:'stale'})).code,'routeChanged');
  assert(calls.slice(before).every(a=>a[0]==='-G'));
  scenario=async query=>{
   assert.equal(await query(jump),'gateway-value');
   assert.equal(await query(jump),'');
   return [255,'gate@gateway.invalid: Permission denied (password).\n'];
  };
  assert.equal((await login(req)).code,'jumpDenied');
  scenario=async query=>{
   assert.equal(await query(jump),'gateway-value');
   assert.equal(await query(pass),'destination-value');
   return [255,'Authenticated to gateway.invalid\nPermission denied (password).\n'];
  };
  assert.equal((await login(req)).code,'password');
  scenario=async(query,args,opts)=>{
   assert(!JSON.stringify([args,opts.env]).includes('-value"'));
   assert.equal(await query("unexpected@another.invalid's password:"),'');
   assert.equal(await query(jump),'gateway-value');
   assert.equal(await query(host==='local'?"dest@training's password:":pass),'destination-value');
   assert.equal(await query(pass),'');
   return [0];
  };
  assert((await login(req)).ok);
  const worker=spawnSsh(host,['-T','-o','BatchMode=yes',host,'fixture'],{});
  await once(worker,'close');
  if(failures.length)throw failures[0];
  assert(calls.at(-1).includes('StrictHostKeyChecking=yes'));
  assert.equal(calls.at(-1).at(-2),host);
  const trace=JSON.stringify(sshTrace(host));
  assert(!/gateway-value|destination-value|gateway\.invalid|127\.0\.0\.1|dest@/.test(trace));
  forgetSsh(host);
 }
 assert(calls.some(a=>a.join(' ')==='-G -l gate -p 2222 gateway.invalid'));
 assert(calls.every(a=>a.every(v=>!/^(-J|ProxyJump=|ProxyCommand=)/i.test(v))));
 scenario=async query=>{
  assert.equal(await query("gate@gateway.invalid's password:"),'');
  assert.equal(await query("solo@direct.invalid's password:"),'destination-value');
  return [0];
 };
 assert((await login({...request,host:'plain'})).ok);
 forgetSsh('plain');
 scenario=async()=>[255,'channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed\n'];
 assert.equal((await login(request)).code,'forward');
 scenario=async()=>[255,'REMOTE HOST IDENTIFICATION HAS CHANGED!\n'];
 assert.equal((await login(request)).code,'changed');
 console.log('PASS configured jumps, separate credentials, alias, direct, exit without close, target denial, forwarding and host key errors');
}finally{Object.assign(cp,originals);syncBuiltinESMExports()}

const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(4000);
 await page.route('**/*',r=>r.abort());
 await page.setContent('<body></body>');
 await page.addStyleTag({content:fs.readFileSync('style.css','utf8')});
 await page.addScriptTag({content:fs.readFileSync('ssh-login.js','utf8').replace('export async function sshLogin','async function sshLogin')});
 await page.evaluate(()=>{
  window.attempts=[];
  window.result=sshLogin('local',{request:async(op,args)=>{
   if(op==='sshTrace')return {attempts:[]};
   window.attempts.push(args);
   if(!args.jumpPassword)return {code:'jumpRequired',jumpName:'gateway',jumpRef:'a'.repeat(64)};
   if(!args.trust)return {code:'untrusted',fingerprint:'SHA256:fixture'};
   return {ok:true};
  }});
 });
 const gateway=page.locator('input[name=jumpPassword]'),accept=page.locator('#decisionAccept');
 assert(await gateway.isHidden());
 await page.fill('[name=password]','dest-value');
 await accept.click();
 await gateway.waitFor();
 assert(await accept.isDisabled());
 assert.equal(await gateway.getAttribute('type'),'password');
 await gateway.fill('jump-value');
 await accept.click();
 assert(await accept.isDisabled());
 await page.check('[name=trust]');
 await accept.click();
 assert(await page.evaluate(()=>window.result));
 const attempts=await page.evaluate(()=>window.attempts);
 assert.deepEqual(attempts.map(x=>x.jumpPassword),[undefined,'jump-value','jump-value']);
 assert(attempts.every(x=>x.password==='dest-value'));
 assert.equal(attempts.at(-1).trust,'SHA256:fixture');
 assert.equal(await page.locator('dialog').count(),0);
 console.log('PASS offline login UI and explicit trust confirmation');
}finally{await browser.close()}
