// The file worker, chat bridge and terminal run in the same loopback service
// for an authenticated host. OpenSSH receives secrets on a per-child pipe,
// never in argv, environment, a terminal buffer or the workspace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomBytes} from 'node:crypto';
const run=promisify(execFile);
const helper=path.resolve(import.meta.dirname,fs.existsSync(path.join(import.meta.dirname,'ssh-prompt.exe'))?'ssh-prompt.exe':'dist/win/ssh-prompt.exe');
const profiles=new Map();
const pending=new Set();
const ssh=process.platform==='win32'?path.join(process.env.SystemRoot,'System32/OpenSSH/ssh.exe'):'ssh';
// Bounded, in-memory progress for the desktop. Never store stderr, prompts,
// SSH command lines, credentials, identity paths, user names or host addresses.
const traces=new Map();
export function sshTrace(host){
 const rows=traces.get(host)||[];
 return {attempts:rows.filter(t=>Date.now()-t.started<3600000)};
}
function startTrace(host,method){
 const trace={started:Date.now(),method,route:[host],events:[],state:'pending'};
 if(!traces.has(host)&&traces.size>=64)traces.delete(traces.keys().next().value);
 traces.set(host,[trace,...sshTrace(host).attempts.slice(0,3)]);
 return trace;
}
function mark(trace,stage,detail){
 if(!trace||trace.events.some(e=>e.stage===stage))return;
 trace.events.push({stage,ms:Date.now()-trace.started,...(detail?{detail}:{})});
}
export function workspaceStep(host,stage,code){
 const trace=traces.get(host)?.[0];
 if(!trace||trace.state!=='ok'||Date.now()-trace.started>120000)return;
 mark(trace,stage,code);
}
function endpoint(config){
 const hostname=config.match(/^hostname (\S+)/mi)?.[1],port=config.match(/^port (\d+)/mi)?.[1];
 const user=config.match(/^user (.+)/mi)?.[1]?.trim(),alias=config.match(/^hostkeyalias (\S+)/mi)?.[1];
 if(!hostname||!user||!port)return;
 // OpenSSH versions differ on whether HostKeyAlias is used for the prompt.
 const names=[...new Set([alias,hostname].filter(Boolean).map(h=>user+'@'+h))];
 return {hostname,user,port,alias,names};
}
async function routeFor(trace,config,signal){
 // Inspect only. The actual ssh process always gets the original host alias.
 // Keep addresses and user names out of traces, even for user@host:port.
 for(let depth=0;depth<6;depth++){
  const jump=config.match(/^proxyjump (\S+)/mi)?.[1];
  const forward=config.match(/^proxycommand (?:ssh|ssh\.exe) -W %h:%p ([\w.-]+)\s*$/mi)?.[1];
  if(!jump&&!forward){
   if(/^proxycommand /mi.test(config))trace.proxy=true;
   break;
  }
  const hops=(jump||forward).split(',');
  if(hops.every(h=>/^[\w][\w-]{0,63}$/.test(h)&&!trace.route.includes(h)))trace.route.unshift(...hops);
  else trace.proxy=true;
  if(hops.length!==1)break;
  const spec=hops[0].match(/^(?:([\w.-]+)@)?([\w][\w.-]*|\[[\da-f:]+\])(?::(\d{1,5}))?$/i);
  if(!spec)break;
  const [,user,name,port]=spec;
  const args=['-G'];
  if(user)args.push('-l',user);
  if(port)args.push('-p',port);
  args.push(name.replace(/^\[|\]$/g,''));
  try{
   config=(await run(ssh,args,{windowsHide:true,timeout:2500,signal})).stdout;
  }catch{break}
  // No password guessing across opaque commands or multiple gateways.
  if(!/^proxy(?:jump|command) /mi.test(config)){
   if(jump&&depth===0)return endpoint(config);
   break;
  }
 }
}
function jumpRef(host,target,jump){
 return createHash('sha256').update(JSON.stringify([host,target,jump])).digest('hex');
}
function progress(trace,line){
 if(/^debug1: Executing proxy command:/i.test(line))mark(trace,'proxy');
 if(/^debug1: Connecting to /i.test(line))mark(trace,'tcp');
 if(/^debug1: Remote protocol version/i.test(line))mark(trace,'handshake');
 if(/^debug1: Server host key:/i.test(line))mark(trace,'key');
 if(/^debug1: Host .* is known and matches/i.test(line))mark(trace,'trusted');
 const allowed=line.match(/^debug1: Authentications that can continue: ([\w,-]+)/i);
 if(allowed)mark(trace,'methods',allowed[1].split(',').filter(x=>['publickey','password','keyboard-interactive'].includes(x)).join(', '));
 if(/^Authenticated to |^debug1: Authentication succeeded/i.test(line))mark(trace,'authenticated');
 if(/^debug1: Sending command:/i.test(line))mark(trace,'command');
}
function failure(reason,trace,probe){
 if(/REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING/i.test(reason))return 'changed';
 if(/Could not resolve hostname|name or service not known/i.test(reason))return 'dns';
 if(/bad configuration|bad owner|bad permissions|cannot execute command-line and remote command/i.test(reason))return 'config';
 if(/administratively prohibited|stdio forwarding failed|channel \d+: open failed/i.test(reason))return 'forward';
 if(/host key verification failed/i.test(reason))return 'hostkey';
 if(probe.jumpRequested&&!probe.jumpAnswered)return 'jumpRequired';
 const denied=reason.match(/(?:^|\n)([^\r\n]+): Permission denied \(/i)?.[1];
 if(probe.jumpDenied||(denied&&probe.jump?.names.includes(denied)))return 'jumpDenied';
 if(/timed out|timeout, server/i.test(reason))return 'timeout';
 if(/connection refused/i.test(reason))return 'refused';
 if(/no matching (?:host key|key exchange|cipher)/i.test(reason))return 'negotiation';
 if(/permission denied|passphrase|load key/i.test(reason))return;
 if(trace.events.some(e=>e.stage==='command'))return 'command';
 if(trace.events.some(e=>e.stage==='proxy')&&!trace.events.some(e=>e.stage==='handshake'))return 'proxy';
 if(/connection closed|connection reset/i.test(reason))return 'dropped';
}
const invalid=()=>({ok:false,code:'missing'});
function dispose(profile){
 if(!profile)return;
 clearTimeout(profile.timer);
 profile.secret?.fill(0);
 profile.jumpSecret?.fill(0);
 if(profile.temporary)try{fs.unlinkSync(profile.temporary);}catch{}
}
export function forgetSsh(host){
 dispose(profiles.get(host));profiles.delete(host);
}
export function authenticatedHosts(){return [...profiles.keys()]}
export async function pickIdentity(){
 const {stdout}=await run(helper,['--pick-key'],{windowsHide:true,timeout:120000});
 return {identity:stdout.trim()};
}
function askpass(profile,probe){
 const name='agentcode-ssh-'+randomBytes(16).toString('hex');
 let used=false,jumpUsed=false;
 const pipe=net.createServer(socket=>{
  socket.setTimeout(4000,()=>socket.destroy());
  socket.on('error',()=>socket.destroy());
  let text='';
  socket.on('data',chunk=>{
   text+=chunk.toString('ascii');
   if(text.length>32768)return socket.destroy();
   if(!text.includes('\n'))return;
   const question=Buffer.from(text.trim(),'base64').toString('utf8').trim();
   const fingerprint=question.match(/SHA256:[a-zA-Z0-9+/]{43}=?/)?.[0];
   if(probe&&fingerprint&&/authenticity of host/i.test(question)&&/continue connecting/i.test(question)){
    probe.fingerprint=fingerprint;
    mark(probe.trace,'fingerprint');
    return socket.end(Buffer.from(fingerprint===probe.trust?'yes':'no').toString('base64')+'\n');
   }
   const matches=names=>names?.some(name=>question===name+"'s password:");
   const target=matches(profile.names);
   if(matches(profile.jump?.names)){
    if(target){if(probe)mark(probe.trace,'otherPrompt');return socket.end('\n');}
    if(probe){
     probe.jumpRequested=true;
     mark(probe.trace,'jumpPrompt');
     if(jumpUsed)probe.jumpDenied=true;
    }
    if(jumpUsed||!profile.jumpSecret?.length)return socket.end('\n');
    jumpUsed=true;
    if(probe){probe.jumpAnswered=true;mark(probe.trace,'jumpPassword');}
    return socket.end(profile.jumpSecret.toString('base64')+'\n');
   }
   const password=profile.method==='password'&&target;
   // Windows OpenSSH limits the displayed key path to 100 bytes.
   const normalize=s=>s.replaceAll('\\','/').toLowerCase();
   const passphrase=profile.method==='key'&&[profile.identity,Buffer.from(profile.identity).subarray(0,100).toString()].some(
    file=>normalize(question)===normalize("Enter passphrase for key '"+file+"':"));
   if(probe&&profile.method==='password'&&!password&&/password:/i.test(question))mark(probe.trace,'otherPrompt');
   if(used||!profile.secret.length||!(password||passphrase))return socket.end('\n');
   used=true;
   if(probe){probe.answered=true;mark(probe.trace,password?'password':'passphrase');}
   socket.end(profile.secret.toString('base64')+'\n');
  });
 });
 pipe.on('error',()=>pipe.close());
 pipe.listen('\\\\.\\pipe\\'+name);
 const timer=setTimeout(()=>pipe.close(),30000);
 timer.unref();
 return {env:{...process.env,SSH_ASKPASS:helper,SSH_ASKPASS_REQUIRE:'force',AGENTCODE_PROMPT_PIPE:name,DISPLAY:'agentcode:0'},
  close(){clearTimeout(timer);if(pipe.listening)pipe.close()}};
}
export function spawnSsh(host,args,opts,profile=profiles.get(host),probe){
 if(!profile)return spawn('ssh',args,opts);
 const flags=['BatchMode=no','NumberOfPasswordPrompts=1','StrictHostKeyChecking='+(probe?'ask':'yes'),
  'ControlMaster=no','ControlPath=none','ForwardAgent=no','KbdInteractiveAuthentication=no',
  'PreferredAuthentications='+(profile.method==='password'?'password':'publickey')];
 if(profile.method==='password')flags.push('PubkeyAuthentication=no','PasswordAuthentication=yes');
 else flags.push('PubkeyAuthentication=yes','PasswordAuthentication=no');
 if(profile.identity)flags.push('IdentitiesOnly=yes');
 if(probe)flags.push('LogLevel=DEBUG1');
 const options=flags.flatMap(flag=>['-o',flag]);
 if(profile.identity)options.push('-i',profile.identity);
 // The login probe pins the destination, including the user and port.
 options.push('-o','HostName='+profile.hostname,'-p',profile.port,'-l',profile.user);
 const prompt=askpass(profile,probe);
 try{
  // First OpenSSH option wins. Drop the regular batch-mode defaults too.
  const rest=args.filter((v,i)=>!(v==='-o'&&/^(?:BatchMode|StrictHostKeyChecking)=/.test(args[i+1]))&&
   !(args[i-1]==='-o'&&/^(?:BatchMode|StrictHostKeyChecking)=/.test(v)));
  const child=spawn(ssh,[...options,...rest],{...opts,env:prompt.env});
  child.once('exit',prompt.close);
  child.once('close',prompt.close);
  if(!probe)child.trackSsh=(stage,code)=>workspaceStep(host,stage,code);
  return child;
 }catch(e){prompt.close();throw e}
}
export async function sshLogin(request,signal){
 const {host,method,trust}=request;
 if(!['password','key','agent'].includes(method)||!/^[\w][\w.-]*$/.test(host))return invalid();
 if(pending.has(host))return {ok:false,code:'busy'};
 pending.add(host);
 const trace=startTrace(host,method);
 mark(trace,'config');
 let profile,result;
 try{
  result=await attempt();
  return result;
 }catch(e){
  result={ok:false,code:signal?.aborted?'cancelled':e.killed?'timeout':!profile?'config':e.code==='ENOENT'?'missing':'unknown'};
  return result;
 }finally{
  trace.state=result?.ok?'ok':result?.code||'unknown';
  mark(trace,result?.ok?'ready':'failed',result?.code);
  dispose(profile);pending.delete(host);
 }
 async function attempt(){
  const value=method==='password'?request.password:method==='key'?request.passphrase??'':'';
  if(typeof value!=='string'||value.length>4096||/[\r\n\0]/.test(value)||method==='password'&&!value)return invalid();
  const {stdout}=await run(ssh,['-G',host],{windowsHide:true,timeout:5500,signal});
  const target=endpoint(stdout);
  if(!target)return {ok:false,code:'config'};
  const jump=await routeFor(trace,stdout,signal);
  const ref=jump&&jumpRef(host,target,jump);
  const jumpPassword=request.jumpPassword??'';
  if(typeof jumpPassword!=='string'||jumpPassword.length>4096||/[\r\n\0]/.test(jumpPassword))return invalid();
  if(jumpPassword&&(!jump||request.jumpRef!==ref))return {ok:false,code:'routeChanged'};
  mark(trace,'resolved');
  profile={method,secret:Buffer.from(value),...target,jump,jumpSecret:Buffer.from(jumpPassword)};
  if(method==='key'){
   if(typeof request.identity!=='string'||/[\r\n\0]/.test(request.identity))return invalid();
   let file=request.identity.trim().replace(/^~(?=[\\/])/,os.homedir());
   if(!path.isAbsolute(file)||file.startsWith('\\\\'))return invalid();
   if(file.endsWith('.pub')&&fs.existsSync(file.slice(0,-4)))file=file.slice(0,-4);
   if(!fs.statSync(file).isFile())return invalid();
   profile.identity=path.resolve(file);
  }
  if(method==='agent'&&request.publicKey){
   const key=request.publicKey.trim();
   if(key.length>16000||!/^(?:ssh-|sk-|ecdsa-)[\w.@-]+ [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/.test(key))return invalid();
   // Public key only. ssh-agent keeps the corresponding private key.
   const file=path.join(os.tmpdir(),'agentcode-'+randomBytes(16).toString('hex')+'.pub');
   fs.writeFileSync(file,key+'\n',{flag:'wx',mode:0o600});
   profile.identity=profile.temporary=file;
  }
  if(target.alias)mark(trace,'alias');
  const probe={trust,trace,jump};
  mark(trace,'start');
  const child=spawnSsh(host,['-T','-o','ConnectTimeout=10','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no',host,'exit 0'],
   {windowsHide:true,stdio:['ignore','ignore','pipe'],timeout:22000,signal},profile,probe);
  let reason='';
  let pendingLine='';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{
   reason=(reason+chunk).slice(-12288);
   const lines=(pendingLine+chunk).split(/\r?\n/);
   pendingLine=lines.pop().slice(-2048);
   for(const line of lines)progress(trace,line);
  });
  // A Windows jump process can retain stderr after the main ssh exits.
  // Allow the last diagnostic to drain, without waiting forever for close.
  const exit=await new Promise((resolve,reject)=>{
   let drain;
   child.once('error',reject);
   child.once('exit',code=>{drain=setTimeout(()=>{child.stderr.destroy();resolve(code)},100)});
   child.once('close',code=>{clearTimeout(drain);resolve(code)});
  });
  if(Number.isInteger(exit))trace.exit=exit;
  if(exit!==0){
   if(signal?.aborted)return {ok:false,code:'cancelled'};
   if(probe.fingerprint&&probe.fingerprint!==trust)return {ok:false,code:'untrusted',fingerprint:probe.fingerprint};
   const failed=failure(reason,trace,probe);
   if(failed==='jumpRequired'||(failed==='jumpDenied'&&probe.jumpRequested)){
    return {ok:false,code:failed,jumpRef:ref,jumpName:trace.route.length===2?trace.route[0]:undefined};
   }
   if(child.killed)return {ok:false,code:'timeout'};
   if(failed)return {ok:false,code:failed};
   if(method==='password'&&!probe.answered&&trace.events.some(e=>e.stage==='otherPrompt'))return {ok:false,code:'prompt'};
   const methods=reason.match(/Permission denied \(([^)]+)\)/i)?.[1];
   if(methods&&!methods.includes('password')&&methods.includes('publickey')&&method==='password')return {ok:false,code:'publickey'};
   if(method==='password'&&!probe.answered&&methods?.includes('password'))return {ok:false,code:'helper'};
   if(methods||/permission denied|passphrase|load key/i.test(reason))return {ok:false,code:method==='key'?(probe.answered?'passphrase':'publickey'):method};
   return {ok:false,code:'network'};
  }
  if(signal?.aborted)return {ok:false,code:'unknown'};
  if(!probe.jumpAnswered){profile.jumpSecret.fill(0);profile.jumpSecret=undefined;}
  forgetSsh(host);
  profile.timer=setTimeout(()=>forgetSsh(host),8*3600000);
  profile.timer.unref();
  profiles.set(host,profile);profile=null;
  return {ok:true};
 }
}
