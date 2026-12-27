// One authenticated, loopback-only SSH extension host per selected SSH alias.
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {knownHost,spawnSsh} from './backend.mjs';

const origins=new Set(['http://127.0.0.1:4173','http://localhost:4173','http://127.0.0.1:4573']);
const sessions=new Map();
const port=process.argv.includes('--ssh-service')?4188:4182;
const key=()=>randomBytes(32).toString('hex');
const ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2'];
const addr='127.0.0.1';
const retryDelays=[250,1000,2000,4000,8000,12000];
const idleMs=150000;
const owns=(s,link)=>!s.closed&&s.link===link;
function retire(s,link,stopOwner=false){
 if(!link||s.link!==link)return;
 s.link=null;
 s.ready=false;
 clearInterval(link.heartbeat);
 clearTimeout(link.timeout);
 link.abort.abort();
 for(const child of [link.child,link.forward]){
  if(!child)continue;
  child.stdin.end(stopOwner&&child===link.child?'stop\n':undefined);
  setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill()},1500).unref();
 }
}
function stop(s){
 if(s.closed)return;
 s.closed=true;
 clearTimeout(s.retry);
 if(sessions.get(s.host)===s)sessions.delete(s.host);
 retire(s,s.link,true);
}
function retry(s){
 if(s.closed||s.retry||s.ready||Date.now()-s.last>idleMs)return;
 const delay=retryDelays[Math.min(s.failures++,retryDelays.length-1)];
 s.retry=setTimeout(()=>{
  s.retry=null;
  if(!s.closed&&!s.ready&&Date.now()-s.last<=idleMs)connect(s).catch(()=>{});
 },delay);
 s.retry.unref();
}
function dropped(s,link){
 if(!owns(s,link))return;
 if(link.upAt&&Date.now()-link.upAt>=60000)s.failures=0;
 retire(s,link);
 if(s.generation)retry(s);
}
function transport(s,link,args){
 const proc=spawnSsh(s.host,[...ssh,...args],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 const fail=()=>dropped(s,link);
 proc.once('error',fail);
 proc.once('exit',fail);
 proc.stdin.on('error',fail);
 return proc;
}
async function start(s,link){
 const source=fs.readFileSync(path.join(import.meta.dirname,'ssh-runtime.py')).toString('base64');
 // The runtime reads fd 0 directly. Leave the hello and any following stop on the pipe.
 const command='python3 -u -c "import sys,base64;exec(base64.b64decode(sys.stdin.buffer.raw.readline()))"';
 const child=link.child=transport(s,link,['-T',s.host,command]);
 const signal=link.abort.signal;
 const remote=await new Promise((resolve,reject)=>{
  const fail=()=>reject(Error('SSH 확장 호스트 연결이 중단되었습니다.'));
  signal.addEventListener('abort',fail,{once:true});
  createInterface({input:child.stdout}).on('line',line=>{
   try{
    const obj=JSON.parse(line);
    if(obj.error)reject(Error(String(obj.error).slice(0,220)));
    if(Number.isInteger(obj.port)&&obj.port>0&&obj.port<=65535)resolve(obj);
   }catch{}
  });
  child.stdin.write(source+'\n'+JSON.stringify({v:2,id:s.id,token:s.token})+'\n');
 });
 if(!owns(s,link))throw Error('SSH connection cancelled');
 // Bind the original authority on every retry. Never point open workbenches
 // at another authority just because the old ssh.exe is still unwinding.
 const base=s.local??(20000+createHash('sha256').update(s.host).digest().readUInt16BE()%22000);
 let local;
 for(let i=0;i<(s.local?1:8);i++){
  const available=await new Promise(resolve=>{
   const probe=net.createServer();
   probe.once('error',()=>resolve(false));
   probe.listen({host:addr,port:base+i,exclusive:true},()=>probe.close(()=>resolve(true)));
  });
  if(!owns(s,link))throw Error('SSH connection cancelled');
  if(available){local=base+i;break;}
 }
 if(!local)throw Error('SSH 포트가 사용 중입니다.');
 // A foreground command with a bounded stdin lease dies with its parent,
 // unlike a detached ssh -N forward. The port stays loopback-only.
 const guard='python3 -u -c "import sys,select\nwhile select.select([sys.stdin],[],[],40)[0] and sys.stdin.readline(): pass"';
 const f=link.forward=transport(s,link,['-T','-o','ExitOnForwardFailure=yes','-L',addr+':'+local+':'+addr+':'+remote.port,s.host,guard]);
 f.stdout.resume();
 link.heartbeat=setInterval(()=>{
  if(!owns(s,link))return;
  if(child.stdin.writable)child.stdin.write('ping\n');
  if(f.stdin.writable)f.stdin.write('ping\n');
 },10000);
 link.heartbeat.unref();
 for(let n=0;n<48&&owns(s,link);n++){
  await wait(n===0?250:180,undefined,{signal});
  try{
   const resp=await fetch('http://'+addr+':'+local+'/version',{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(1800)])});
   const body=await resp.text();
   if(resp.ok&&/^[a-f0-9]{40}$/i.test(body.trim())&&owns(s,link)){
    child.trackSsh?.('extensions');
    s.ready=true;
    s.local=local;
    link.upAt=Date.now();
    s.generation++;
    return {remoteAuthority:addr+':'+local,connectionToken:s.token,resourceKey:s.resource,generation:s.generation,reused:!!remote.reused};
   }
  }catch{}
 }
 throw Error('SSH 포트 전달을 시작할 수 없습니다. 서버의 TCP 전달 설정을 확인하세요.');
}
function connect(s){
 if(s.pending)return s.pending;
 clearTimeout(s.retry);s.retry=null;
 const link=s.link={abort:new AbortController()};
 link.timeout=setTimeout(()=>dropped(s,link),s.generation?24000:240000);
 s.pending=start(s,link).then(result=>{
  if(!owns(s,link))throw Error('SSH connection cancelled');
  s.result=result;
  s.last=Date.now();
  return result;
 }).catch(error=>{
  link.child?.trackSsh?.('extensions','failed');
  if(s.generation)dropped(s,link);else stop(s);
  throw error;
 }).finally(()=>{
  clearTimeout(link.timeout);
  s.pending=null;
 });
 return s.pending;
}
function session(host){
 let s=sessions.get(host);
 if(!s){
  s={host,token:key(),id:key(),resource:key(),generation:0,failures:0};
  sessions.set(host,s);
 }
 s.last=Date.now();
 return s.ready?s.result:connect(s);
}
setInterval(()=>{for(const s of sessions.values())if(s.generation&&Date.now()-s.last>idleMs)stop(s)},10000).unref();
for(const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>{
 for(const s of sessions.values())stop(s);
 setTimeout(()=>process.exit(0),1800);
});
http.createServer(async(req,res)=>{
 const reject=()=>{res.writeHead(403);res.end()};
 if(req.headers.host!==addr+':'+port)return reject();
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Cache-Control','no-store');
 if(req.url==='/ready'){res.end('agentcode-ssh');return;}
 const allowed=origins.has(req.headers.origin);
 if(allowed)res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
 if(req.method==='POST'&&allowed&&req.url==='/session'){
  res.setHeader('Content-Type','application/json');
  try{
   let host='';
   for await(const chunk of req){host+=chunk;if(host.length>256)return reject()}
   if(!/^[a-z0-9_][a-z0-9_.-]*$/i.test(host)||host==='Local'||!knownHost(host))return reject();
   res.end(JSON.stringify(await session(host)));
  }catch(e){res.writeHead(503);res.end(JSON.stringify({error:e.message}))}
  return;
 }
 if(req.method==='GET'&&(!req.headers.origin||allowed)){
  const url=new URL(req.url,'http://'+addr);
  const s=[...sessions.values()].find(s=>s.ready&&url.pathname==='/assets/'+s.resource);
  if(!s)return reject();
  s.last=Date.now();
  const src=new URL('http://'+addr+':'+s.local+'/vscode-remote-resource');
  src.searchParams.set('path',url.searchParams.get('path')||'');
  src.searchParams.set('tkn',s.token);
  http.get(src,up=>{
   res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
   res.setHeader('Content-Type',up.headers['content-type']||'application/octet-stream');
   res.writeHead(up.statusCode);up.pipe(res);
  }).on('error',()=>{res.writeHead(502);res.end()});
  return;
 }
 reject();
}).listen(port,addr);
