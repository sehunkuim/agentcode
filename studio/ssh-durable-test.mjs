// Opt-in Linux SSH test. A synthetic Python adapter runs in place of any agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import WS from 'ws';
const host=process.argv[2];
assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(host||''));
const silent=process.argv.includes('--silent');
if(process.argv[3]==='worker'){
 const adapter=`# ${randomBytes(65536).toString('hex')}
import sys,os,json,time,select
req=json.loads(sys.stdin.readline())
print(json.dumps(dict(message='PID '+str(os.getpid()))),flush=True)
${silent?`job=dict(id='silent',type='commandExecution',command='sleep 35')
print(json.dumps(dict(activity=dict(**job,status='inProgress'))),flush=True)
print(json.dumps(dict(commandOutput=dict(id='silent',tail='starting'))),flush=True)
time.sleep(35)
print(json.dumps(dict(activity=dict(**job,status='completed',exit=0))),flush=True)`:`if select.select([sys.stdin],[],[],9)[0] and sys.stdin.readline().strip()=='stop': sys.exit(0)`}
print(json.dumps(dict(message='finished offline')),flush=True)`;
 const source=fs.readFileSync(new URL('./chat.mjs',import.meta.url),'utf8')
 .replace("from 'ws'", "from '"+import.meta.resolve('ws')+"'")
 .replace("from './reviews.mjs'", "from '"+import.meta.resolve('./reviews.mjs')+"'")
 .replace(/import .* from '\.\/backend.mjs';/, "const knownHost=h=>h===process.argv[2],find=a=>a,spawnSsh=(host,args,opts)=>{if(args.join(' ').length>1024)throw Error('Oversize SSH command');return spawn('ssh',args,opts)};")
 .replaceAll('import.meta.dirname',JSON.stringify(import.meta.dirname))
 .replace(/header\.adapter=pack\(.*\);/,'header.adapter=pack('+JSON.stringify(adapter)+');')
 .replace(/const port=.*;/,'const port=0;').replace('tickets=port&&','tickets=')
 .replace("req.headers.host==='127.0.0.1:'+port","req.headers.host==='127.0.0.1:'+hub.address().port");
 assert(source.includes('finished offline'));
 try{
  const {hub}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {hub};').toString('base64'));
  if(!hub.address())await once(hub,'listening');
  process.send(hub.address().port);
 }catch(e){console.error(e.message.slice(0,100));process.exit(1)}
}else{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'agentcode-reconnect-'));
 let job,ws,events;
 const start=async()=>{
  events=[];
  job=spawn(process.execPath,[import.meta.filename,host,'worker',...(silent?['--silent']:[])],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true,env:{...process.env,LOCALAPPDATA:data,AGENTCODE_AGY_UPGRADE_PID:'',STUDIO_RESTORE:''}});
  const [port]=await Promise.race([once(job,'message'),once(job,'exit').then(()=>{throw Error('worker exited')})]);
  ws=new WS('ws://127.0.0.1:'+port,{origin:'http://127.0.0.1:4173'});
  ws.on('message',m=>events.push(JSON.parse(m)));
  await once(ws,'open');
 };
 const stop=async()=>{ws?.terminate();if(job&&job.exitCode===null&&!job.killed){const done=once(job,'exit');job.kill();await done}};
 const send=msg=>ws.send(JSON.stringify({host,root:'/tmp',agent:'claude',...msg}));
 async function read(fn){
  for(let i=0;i<(silent?1050:300);i++){
   const value=events.find(fn);
   if(value)return value;
   if(events.some(e=>e.error||e.turn?.error))throw Error(JSON.stringify(events.map(e=>e.error||e.turn?.error)));
   await delay(50);
  }
  throw Error('Timed out: '+events.map(e=>Object.keys(e).join('/')));
 }
 try{
  await start();send({op:'send',mode:'read',text:'offline fixture '+randomBytes(65536).toString('hex')});
  const {selected:id}=await read(e=>e.selected);
  send({op:'get',id});
  const pid=(await read(e=>e.turn?.answer.startsWith('PID'))).turn.answer;
  if(silent){
   const first=await read(e=>e.turn?.activities?.silent?.output==='starting');
   assert.equal(first.turn.activities.silent.status,'inProgress');
   assert(first.turn.progressAt>=first.turn.time);
   const started=Date.now();
   const done=await read(e=>e.session&&!e.session.running);
   assert.equal(done.turn.answer,pid+'\n\nfinished offline');
   assert.equal(done.turn.activities.silent.status,'completed');
   assert(done.turn.progressAt-first.turn.progressAt>=30000);
   assert(!done.turn.error&&!events.some(e=>e.session?.recovering));
   console.log('PASS no-output SSH command, no reconnect or timeout in',Date.now()-started,'ms');
  }else{
   await stop();await start();send({op:'get',id});
   assert.equal((await read(e=>e.turn?.answer.startsWith('PID'))).turn.answer,pid);
   console.log('PASS active reattach after killing the PC service');
   await stop();await delay(10000);
   await start();send({op:'get',id});
   const done=await read(e=>e.session&&!e.session.running);
   assert.equal(done.turn.answer,pid+'\n\nfinished offline');
   assert(!done.turn.error);
   console.log('PASS same PID, offline completion, cold replay, no duplicate prompt');
   events=[];send({op:'send',mode:'read',text:'stop fixture'});
   const next=(await read(e=>e.selected)).selected;
   send({op:'get',id:next});
   await read(e=>e.turn?.answer.startsWith('PID'));
   await stop();await start();send({op:'get',id:next});
   send({op:'stop',id:next});
   const stopped=await read(e=>e.session&&!e.session.running);
   assert.equal(stopped.turn.error,'Stopped');
   assert(!stopped.turn.answer.includes('finished offline'));
   console.log('PASS stop after cold reattach');
  }
 }finally{await stop();fs.rmSync(data,{recursive:true,force:true})}
}
