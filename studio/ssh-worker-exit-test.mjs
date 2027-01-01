// A ProxyJump subprocess may keep OpenSSH stdio open after its parent dies.
// Simulate exit without close, including a final reply still buffered on stdout.
import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const temp=mkdtempSync(join(tmpdir(),'agentcode-worker-'));
mkdirSync(join(temp,'.ssh'));
writeFileSync(join(temp,'.ssh','config'),'Host slow\nHost healthy\n');
process.env.USERPROFILE=process.env.HOME=temp;
const hooks=registerHooks({resolve(specifier,context,next){
 if(specifier!=='./ssh-auth.mjs')return next(specifier,context);
 return {shortCircuit:true,url:'data:text/javascript,export const spawnSsh=globalThis.mockFileWorker'};
}});
const children=[];
globalThis.mockFileWorker=host=>{
 const child=new EventEmitter();
 child.stdin=new PassThrough();
 child.stdout=new PassThrough();
 child.stderr=new PassThrough();
 child.kill=()=>child.emit('exit',1);
 child.stdin.on('data',data=>{
  if(data[0]!==123)return;
  const {id}=JSON.parse(String(data));
  if(children.length===1){
   child.stderr.write('connection timed out');
   queueMicrotask(()=>child.emit('exit',1));
  }else{
   if(host==='healthy')queueMicrotask(()=>child.emit('exit',0));
   setTimeout(()=>child.stdout.write(JSON.stringify({id,value:host})+'\n'),10);
  }
 });
 children.push(child);
 return child;
};
const timer=setTimeout(()=>{throw Error('exit without close stalled the file service');},2500);
try{
 const {files}=await import('./backend.mjs');
 const info=host=>files({host,op:'info',root:'~'});
 const slow=assert.rejects(info('slow'),/timed out/);
 assert.equal((await info('healthy')).value,'healthy');
 await slow;
 assert.equal((await info('slow')).value,'slow');
 assert.equal(children.length,3);
 console.log('PASS independent host, exit without close, buffered reply, fresh retry');
}finally{
 clearTimeout(timer);
 for(const child of children)child.emit('close');
 hooks.deregister();
 rmSync(temp,{recursive:true,force:true});
}
