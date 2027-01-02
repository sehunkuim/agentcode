// The file worker, chat bridge and terminal run in the same loopback service
// for an authenticated host. OpenSSH receives secrets on a per-child pipe,
// never in argv, environment, a terminal buffer or the workspace.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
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
async function routeFor(trace,config,signal){
 // Only report literal, named aliases. Never evaluate a ProxyCommand.
 for(let depth=0;depth<6;depth++){
  const jump=config.match(/^proxyjump ([\w.,-]+)\s*$/mi)?.[1];
  const forward=config.match(/^proxycommand (?:ssh|ssh\.exe) -W %h:%p ([\w.-]+)\s*$/mi)?.[1];
  if(!jump&&!forward){
   if(/^proxy(?:command|jump) /mi.test(config))trace.proxy=true;
   break;
  }
  const hops=(jump||forward).split(',');
  if(hops.some(h=>!/^[\w][\w-]{0,63}$/.test(h)||trace.route.includes(h)))break;
  trace.route.unshift(...hops);
  if(hops.length>1)break;
  try{
   config=(await run(ssh,['-G',hops[0]],{windowsHide:true,timeout:1500,signal})).stdout;
  }catch{break}
 }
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
function failure(reason,trace){
 if(/REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING/i.test(reason))return 'changed';
 if(/Could not resolve hostname|name or service not known/i.test(reason))return 'dns';
 if(/timed out|timeout, server/i.test(reason))return 'timeout';
 if(/connection refused/i.test(reason))return 'refused';
 if(/administratively prohibited|stdio forwarding failed|channel \d+: open failed/i.test(reason))return 'forward';
 if(/host key verification failed/i.test(reason))return 'hostkey';
 if(/bad configuration|bad owner|bad permissions|cannot execute command-line and remote command/i.test(reason))return 'config';
 if(/no matching (?:host key|key exchange|cipher)/i.test(reason))return 'negotiation';
 if(trace.events.some(e=>e.stage==='authenticated'))return 'command';
 if(trace.events.some(e=>e.stage==='proxy')&&!trace.events.some(e=>e.stage==='handshake'))return 'proxy';
 if(/connection closed|connection reset/i.test(reason))return 'dropped';
}
const invalid=()=>({ok:false,code:'missing'});
function dispose(profile){
 if(!profile)return;
 clearTimeout(profile.timer);
 profile.secret?.fill(0);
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
 let used=false;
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
   const password=profile.method==='password'&&question===profile.endpoint+"'s password:";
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
 // Use the same route for the probe and all subsequent terminal, file and chat workers.
 if(profile.jump)options.push('-J',profile.jump);
 // The login probe pins the destination, including the user and port.
 options.push('-o','HostName='+profile.hostname,'-p',profile.port,'-l',profile.user);
 const prompt=askpass(profile,probe);
 try{
  // First OpenSSH option wins. Drop the regular batch-mode defaults too.
  const rest=args.filter((v,i)=>!(v==='-o'&&/^(?:BatchMode|StrictHostKeyChecking)=/.test(args[i+1]))&&
   !(args[i-1]==='-o'&&/^(?:BatchMode|StrictHostKeyChecking)=/.test(v)));
  const child=spawn(ssh,[...options,...rest],{...opts,env:prompt.env});
  child.once('close',prompt.close);
  if(!probe)child.trackSsh=(stage,code)=>workspaceStep(host,stage,code);
  return child;
 }catch(e){prompt.close();throw e}
}
export async function sshLogin(request,signal){
 const {host,method,trust,jump}=request;
 if(jump!==undefined&&(typeof jump!=='string'||!/^[\w][\w.-]{0,127}$/.test(jump)||
    jump==='Local'||jump.toLowerCase()===String(host).toLowerCase()))return {ok:false,code:'invalidJump'};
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
  const {stdout}=await run(ssh,['-G',...(jump?['-J',jump]:[]),host],{windowsHide:true,timeout:5500,signal});
  const hostname=stdout.match(/^hostname (\S+)/m)?.[1],port=stdout.match(/^port (\d+)/m)?.[1],user=stdout.match(/^user (.+)/m)?.[1]?.trim();
  if(!hostname||!user||!port)return {ok:false,code:'config'};
  await routeFor(trace,stdout,signal);
  mark(trace,'resolved');
  // OpenSSH uses HostKeyAlias instead of the transport address in
  // the password prompt for forwarded hosts. Only match the resolved target.
  const hostKeyAlias=stdout.match(/^hostkeyalias (\S+)/m)?.[1];
  profile={method,jump,secret:Buffer.from(value),hostname,user,port,endpoint:user+'@'+(hostKeyAlias||hostname)};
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
  if(hostKeyAlias)mark(trace,'alias');
  const probe={trust,trace};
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
  const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  if(Number.isInteger(exit))trace.exit=exit;
  if(exit!==0){
   if(child.killed)return {ok:false,code:'timeout'};
   if(probe.fingerprint&&probe.fingerprint!==trust)return {ok:false,code:'untrusted',fingerprint:probe.fingerprint};
   const failed=failure(reason,trace);
   if(!probe.answered&&trace.events.some(e=>e.stage==='otherPrompt')&&
      (jump||trace.proxy||trace.route.length>1)&&!['changed','hostkey'].includes(failed))
    return {ok:false,code:'jumpAuth'};
   if(failed)return {ok:false,code:failed};
   if(method==='password'&&!probe.answered&&trace.events.some(e=>e.stage==='otherPrompt'))return {ok:false,code:'prompt'};
   const methods=reason.match(/Permission denied \(([^)]+)\)/i)?.[1];
   if(methods&&!methods.includes('password')&&methods.includes('publickey')&&method==='password')return {ok:false,code:'publickey'};
   if(method==='password'&&!probe.answered&&methods?.includes('password'))return {ok:false,code:'helper'};
   if(methods||/permission denied|passphrase|load key/i.test(reason))return {ok:false,code:method==='key'?(probe.answered?'passphrase':'publickey'):method};
   return {ok:false,code:'network'};
  }
  if(signal?.aborted)return {ok:false,code:'unknown'};
  forgetSsh(host);
  profile.timer=setTimeout(()=>forgetSsh(host),8*3600000);
  profile.timer.unref();
  profiles.set(host,profile);profile=null;
  return {ok:true};
 }
}
