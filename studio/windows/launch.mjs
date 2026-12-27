import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import WS from 'ws';

const here = import.meta.dirname;
const data = path.join(process.env.LOCALAPPDATA, 'agentcode');
fs.mkdirSync(data, { recursive: true });
const config = JSON.parse(fs.readFileSync(path.join(here, 'install.json'), 'utf8').replace(/^\uFEFF/,''));
const root = fs.existsSync(config.workspace) ? config.workspace : path.join(data,'Workspace');
fs.mkdirSync(root, {recursive: true});
const origin='http://127.0.0.1:4173';
const env={...process.env, AGENTCODE_INSTALLED:'1', AGENTCODE_WORKSPACE:root};
for (const k of Object.keys(env)) if(k.toLowerCase()==='path') env[k]=[...config.tools,env[k]].join(';');

async function ready(name) {
 if(name==='ssh-service'){
  try{
   const res=await fetch('http://127.0.0.1:4187/ready',{signal:AbortSignal.timeout(1800),redirect:'error'});
   if(res.ok&&await res.text()==='agentcode-ssh-service')return true;
   throw Error('Port 4187 is in use by another app.');
  }catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
 }
 if(name==='extension-host'||name==='ssh-runtime'){
  const remote=name==='ssh-runtime';
  try {
   const res=await fetch('http://127.0.0.1:'+(remote?4182:4176)+'/ready',{signal:AbortSignal.timeout(1800),redirect:'error'});
   if((await res.text())===(remote?'agentcode-ssh':'agentcode'))return res.ok;
   throw Error('Port '+(remote?4182:4176)+' is in use by another app.');
  }catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw e;}
 }
 if(name==='server'){
  try {
   const res=await fetch(origin+'/',{signal:AbortSignal.timeout(1800),redirect:'error'});
   if(res.ok && (await res.text()).includes('<title>agentcode</title>'))return true;
   throw Error('Port 4173 is in use by another app.');
  }catch(e){ if(e.cause?.code==='ECONNREFUSED')return false; throw e; }
 }
 return new Promise((resolve,reject)=>{
  const ws=new WS('ws://127.0.0.1:4174',{origin,handshakeTimeout:2500});
  const timer=setTimeout(()=>{ws.terminate();reject(Error('Chat service timeout'));},3500);
  ws.on('open',()=>ws.send(JSON.stringify({op:'list'})));
  ws.on('message',m=>{
   clearTimeout(timer);ws.close();
   try { if(Array.isArray(JSON.parse(m).list))return resolve(true); }catch{}
   reject(Error('Port 4174 is in use by another app.'));
  });
  ws.on('error',e=>{clearTimeout(timer);if(e.code==='ECONNREFUSED')resolve(false);else reject(e);});
 });
}
async function start(name) {
 if(await ready(name))return;
 const serviceName=name==='ssh-service'?'ssh-access':name;
 const log=path.join(data,serviceName+'.log');
 const out=fs.openSync(log,'w');
 const proc=spawn(process.execPath,name==='ssh-service'?['server.mjs','--ssh-service']:[name+'.mjs'],{cwd:here,windowsHide:true,detached:true,stdio:['ignore',out,out],env});
 fs.closeSync(out);
 proc.unref();
 fs.writeFileSync(path.join(data,serviceName+'.pid'),String(proc.pid));
 for(let i=0;i<100;i++){
  await delay(180);
  if(await ready(name))return;
  if(proc.exitCode!==null)break;
 }
 throw Error('Could not start '+name+'. See '+log);
}
try {await Promise.all([start('server'),start('chat'),start('extension-host'),start('ssh-runtime').catch(e=>console.warn(e.message)),start('ssh-service').catch(e=>console.warn(e.message))]);}
catch(e){console.error(e.message);process.exitCode=1;}
