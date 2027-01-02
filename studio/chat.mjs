import { spawn } from 'node:child_process';
import { randomUUID,randomBytes } from 'node:crypto';
import { EventEmitter as AgentEvents } from 'node:events';
import { PassThrough as AgentPipe } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { WebSocketServer } from 'ws';
import { knownHost,find,files,spawnSsh } from './backend.mjs';
import { deflateSync, deflate, inflateSync } from 'node:zlib';
import { ReviewQueue, LIMIT } from './reviews.mjs';
// A session owns its review limit, snapshots and subscribers. Drafts are socket-local.
const queues=new WeakMap();
function queueFor(s){
 if(cold.has(s))void s.turns;
 let queue=queues.get(s);
 if(!queue)queues.set(s,queue=new ReviewQueue());
 return queue;
}
function reviewState(ws){
 const q=ws.reviews;
 if(!q||ws.readyState!==1||ws.reviewRevision===q.revision)return;
 ws.reviewRevision=q.revision;
 ws.send(JSON.stringify({reviewSession:ws.reviewSession,reviews:q.list(ws.scope),limit:LIMIT,automatic:q.automatic}));
}
function subscribeReviews(ws,s){
 ws.reviews?.subscribers.delete(ws);
 ws.reviewSession=s?.id??null;
 ws.reviews=s?queueFor(s):new ReviewQueue();
 ws.reviews.subscribers.add(ws);
 ws.reviewRevision=-1;
 reviewState(ws);
}
function notifyReviews(q){
 for(const ws of q.subscribers)reviewState(ws);
}

const sessions = new Map();
const provider = ['codex','claude','agy'];
const script = path.join(import.meta.dirname,'turn.py');
function bridge(host){
 if(host==='Local')return spawn('python',['-I','-u',script],{windowsHide:true});
 // A channel is disposable, the owner of the running turn is not. Only the
 // first connection carries the prompt. A retry can only attach by capability.
 const proc=Object.assign(new AgentEvents(),{stdin:new AgentPipe(),stdout:new AgentPipe(),stderr:new AgentPipe(),exitCode:null});
 let key=randomBytes(32).toString('hex');
 const pack=code=>deflateSync(code).toString('base64');
 const relay=pack(fs.readFileSync(path.join(import.meta.dirname,'agent-lease.py')));
 const command='exec python3 -u -c "import sys,base64,zlib;exec(zlib.decompress(base64.b64decode(sys.stdin.buffer.readline())))"';
 const options=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',
  '-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3'];
 let channel,heartbeat,retry,expiry,active=false,connected=false,persistent=false,generation=0,after=0,control=0,attempt=0;
 const controls=new Map();
 let syncControl=false;
 function finish(code){
  if(proc.exitCode!==null)return;
  proc.exitCode=code;
  clearInterval(heartbeat);clearTimeout(retry);clearTimeout(expiry);
  controls.clear();
  const ssh=channel;
  channel=null;
  if(ssh){
   ssh.stderr.unpipe(proc.stderr);
   ssh.stdin.end();
   setTimeout(()=>{if(ssh.exitCode===null)ssh.kill()},1500).unref();
  }
  proc.stdout.end();proc.stderr.end();proc.stdin.destroy();
  proc.emit('close',code);
 }
 proc.kill=()=>{
  if(channel&&connected)channel.stdin.write(JSON.stringify(['input',++control,'stop\n'])+'\n');
  finish(255);
 };
 function attach(request){
  const header={key,generation:++generation,after,persistent,durable:!!proc.durable};
  if(generation===1){
   // Only ship the catalog adapter for an explicit manager request. Never
   // accept adapter code or an executable path from the browser.
   const packet=JSON.parse(request);
   const moduleName=packet.query==='addons'?(packet.addon.kind==='skills'?'skills.py':'addons.py'):'rpc.py';
   const code=fs.readFileSync(path.join(import.meta.dirname,moduleName),'utf8');
   const init=moduleName==='rpc.py'?code:
    '_addon_module={"__name__":"agentcode_addons"}\nexec('+JSON.stringify(code)+',_addon_module)'+
    (moduleName==='skills.py'?'\n_addon_module["addon_request"]=_addon_module["skill_request"]':'');
   header.adapter=pack(init+'\n'+fs.readFileSync(script,'utf8'));
   header.request=request;
  }
  const ssh=channel=spawnSsh(host,[...options,host,"bash -lc '"+command+"'"],{windowsHide:true});
  ssh.stdin.on('error',()=>{});
  ssh.stdout.on('error',()=>{});
  ssh.stderr.pipe(proc.stderr,{end:false});
  ssh.on('error',()=>{if(channel===ssh)finish(255)});
  let last=Date.now(),ack=after;
  const send=msg=>ssh.stdin.write(JSON.stringify(msg)+'\n');
  heartbeat=setInterval(()=>{
   if(channel!==ssh)return;
   if(Date.now()-last>30000){ssh.kill();return;}
   if(connected){ack=after;send(['ack',after]);}
  },5000);
  readline.createInterface({input:ssh.stdout}).on('line',line=>{
   if(channel!==ssh)return;
   last=Date.now();
   if(line==='R'){
    ssh.trackSsh?.('chat');
    connected=true;attempt=0;clearTimeout(expiry);
    if(!syncControl)for(const msg of controls.values())send(msg);
    if(generation>1)proc.emit('recovering',false);
   }else if(connected&&line.startsWith('B')&&proc.durable){
    const marker=line.indexOf(' '),offset=Number(line.slice(1,marker));
    if(offset!==after)return finish(255);
    const chunk=Buffer.from(line.slice(marker+1),'base64');
    after+=chunk.length;
    proc.stdout.write(chunk);
   }else if(line==='G'){
    proc.missing=true;
    finish(255); // no owner remains, never create a second turn
   }else if(connected&&line.startsWith('O')){
    const marker=line.indexOf(' '),n=Number(line.slice(1,marker));
    if(n<=after)return;
    if(n!==after+1)return finish(255);
    after=n;
    proc.stdout.write(Buffer.from(line.slice(marker+1),'base64'));
    if(after-ack>=24){ack=after;send(['ack',after]);}
   }else if(connected&&line.startsWith('I')){
    const upto=Number(line.slice(1));
    if(syncControl&&Number.isSafeInteger(upto)){
     syncControl=false;
     const queued=[...controls.values()];
     controls.clear();control=upto;
     for(const msg of queued){msg[1]=++control;controls.set(control,msg);send(msg)}
    }
    if(proc.durable&&Number.isSafeInteger(upto))control=Math.max(control,upto);
    for(const n of controls.keys())if(n<=upto)controls.delete(n);
   }else if(connected&&/^X-?\d+$/.test(line)){
    send(['done']);
    finish(Number(line.slice(1)));
   }
  });
  ssh.on('close',code=>{
   if(channel!==ssh)return;
   if(!connected&&generation===1)ssh.trackSsh?.('chat','failed');
   channel=null;
   clearInterval(heartbeat);
   if(!persistent||(!connected&&generation===1&&code!==255&&code!==null))return finish(code||255);
   if(connected||generation===1){
    expiry=setTimeout(()=>finish(255),proc.durable?86400000:180000);
    proc.emit('recovering',true);
   }
   connected=false;
   const delay=[500,1000,2000,5000,10000,30000,60000][Math.min(proc.durable?6:4,attempt++)];
   retry=setTimeout(()=>attach(),delay);
  });
  ssh.stdin.write(relay+'\n'+JSON.stringify(header)+'\n');
 }
 proc.stdin.on('data',data=>{
  const text=data.toString();
  if(!active){
   const cfg=JSON.parse(text);
   active=true;persistent=!cfg.query&&!cfg.login&&!cfg.interactiveLogin;
   if(proc.durable){
    key=proc.durable.key;
    if(proc.durable.resume){generation=Date.now();syncControl=true;expiry=setTimeout(()=>finish(255),86400000)}
   }
   attach(text.trimEnd());
   return;
  }
  const msg=['input',++control,text];
  controls.set(control,msg);
  if(connected&&!syncControl)channel.stdin.write(JSON.stringify(msg)+'\n');
 });
 return proc;
}
const catalogCache=new Map(),catalogPending=new Map(),titlePending=new Map();
const catalogKey=s=>JSON.stringify([s.host,s.root,s.agent,s.account,s.bot]);
function stampQuota(rows){
 return rows.map(q=>({...q,at:Date.now()}));
}
function updateQuota(s,rows){
 const key=catalogKey(s);
 const catalog=catalogCache.get(key)?.data.catalog;
 if(catalog)catalog.quota=rows;
}
async function query(r){
 const key=catalogKey(r);
 if(r.op==='title'){
  // Split panes can be observing the same thread.
  const id=JSON.stringify([key,r.ref]);
  if(titlePending.has(id))return titlePending.get(id);
  const request=runQuery(r,key);
  titlePending.set(id,request);
  try{return await request}finally{titlePending.delete(id)}
 }
 if(r.op!=='catalog')return runQuery(r,key);
 const cached=catalogCache.get(key);
 if(!r.reload&&cached?.until>Date.now())return cached.data;
 // The account shelf and split editors frequently ask for exactly the same CLI.
 const running=catalogPending.get(key);
 if(running)return running;
 const request=runQuery(r,key);
 catalogPending.set(key,request);
 try{return await request}finally{catalogPending.delete(key)}
}
async function runQuery(r,key){
 const cfg=invocation(r,'',[],false);
 if(r.op==='title'&&r.agent==='agy'&&r.titleRefs?.length)cfg.titleRefs=r.titleRefs;
 if(r.op==='addons'){
  const addon=r.addon;
  const allowed={plugins:['list','install'],mcp:['list','add','remove'],skills:['list','create']};
  if(!addon||!Object.hasOwn(allowed,addon.kind)||!allowed[addon.kind].includes(addon.action)||
    JSON.stringify(addon).length>(addon.kind==='skills'?140000:16384))throw Error('올바른 등록 정보를 입력하세요.');
  cfg.addon=addon;
  if(addon.action!=='list')catalogCache.delete(key);
 }
 const proc=bridge(r.host);
 const data=await new Promise((resolve,reject)=>{
  let result,warning;
  const history=r.op==='read'||r.op==='threads'||r.op==='files'&&!!r.ref;
  const timer=setTimeout(()=>{
   warning='History request timed out';
   if(r.op==='title')reject(Error('Title request timed out'));
   // A jump process may inherit stderr and postpone the SSH close event.
   // Bound a metadata lookup independently of the relay's cleanup.
   if(r.op==='catalog'){
    if(result?.catalog?.models?.length)resolve(result);
    else reject(Error('Unable to load catalog · '+r.agent+' / '+r.host));
   }
   proc.kill();
  },r.op==='addons'?88000:history?60000:25000);
  proc.on('error',reject);proc.stderr.resume();proc.stdin.on('error',()=>{});
  proc.stdin.end(JSON.stringify({...cfg,...routing(r),ref:r.ref,root:r.root,query:r.op})+'\n');
  readline.createInterface({input:proc.stdout}).on('line',line=>{
   try{
    const obj=JSON.parse(line);
    if(obj.catalog||obj.addons||obj.threads||obj.files||obj.transcript||
       (r.op==='title'&&typeof obj.nativeTitle==='string'))result=obj;
    // A jump host can keep stderr open after the title has arrived.
    if(r.op==='title'&&typeof obj.nativeTitle==='string')resolve(obj);
    if(history && (obj.warning||obj.data?.type==='error'))warning=String(obj.warning||obj.data.message).slice(0,400);
   }catch{}
  });
  proc.on('close',()=>{
   clearTimeout(timer);
   if(result)resolve(result);else reject(Error(history&&warning?warning:'Unable to load '+r.op+' · '+r.agent+' / '+r.host));
  });
 });
 if(r.op==='catalog'){
  if(data.catalog?.quota)data.catalog.quota=stampQuota(data.catalog.quota);
  if(data.catalog?.models?.length&&!data.catalog.fallback){
   if(catalogCache.size>=48)catalogCache.delete(catalogCache.keys().next().value);
   catalogCache.set(key,{data,until:Date.now()+120000});
  }else catalogCache.delete(key);
 }
 return data;
}
const idPattern=/^[A-Za-z0-9_.:-]{1,128}$/;
const validId=id=>typeof id==='string' && idPattern.test(id) && !id.startsWith('-');

const uuid=/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
function routing(s){
 return {agent:s.agent,profile:s.account,profileHost:s.host,isBot:!!s.bot};
}
const matches=(s,r)=>s.account===r.account&&s.bot===r.bot&&
 (!(s.account||s.bot)||(s.host===r.host&&s.agent===r.agent&&(!s.bot||s.root===r.root)));
export function invocation(s,prompt,images,login){
 const exe=s.host==='Local'?find(s.agent):s.agent;
 if(!exe)throw Error('Agent not installed on this host');
 if(login)return {cmd:[exe,...(s.agent==='agy'?['login','--no-browser']:s.agent==='claude'?['auth','login']:s.agent==='codex'&&s.host!=='Local'?['login','--device-auth']:['login'])],input:''};
 const ref=s.ref;
 const {model,effort,mode,tier}=s.options||{};
 const flags=[...(model?['--model',model]:[]),...(effort?['--effort',effort]:[])];
 if(s.agent==='codex'){
  return {cmd:[exe,'app-server'],rpc:true,ref,prompt,images,model,effort,mode,tier,input:''};
 }
 if(s.agent==='claude')return {
  cmd:[exe,'-p','--output-format','stream-json','--verbose','--include-partial-messages','--permission-mode',mode==='full'?'bypassPermissions':mode==='read'?'plan':'acceptEdits',...flags,...(ref?['--resume',ref]:[])],
  input:prompt,images,agent:s.agent
 };
 if(mode==='edit')return {cmd:[exe,'acp'],acp:true,ref,model,effort,input:prompt,images,agent:s.agent};
 return {cmd:[exe,'--input-format','stream-json','--output-format','stream-json',...(mode==='full'?['--dangerously-skip-permissions']:['--mode',mode==='read'?'plan':'accept-edits']),...flags,...(ref?['--conversation',ref]:[])],input:JSON.stringify({event:'user',message:{content:prompt}})+'\n',images,agent:s.agent};
}

export function consume(s,t,d){
 const info=d.rate_limit_info||d.rateLimitInfo;
 if(s.agent==='claude'&&info){
  const n=info.utilization;
  const used=info.status==='rejected'?100:typeof n==='number'&&n>=0&&n<=1?n*100:null;
  const minutes={five_hour:300,seven_day:10080}[info.rateLimitType];
  if(used!==null&&minutes){
   t.quota=[...(t.quota||[]).filter(q=>q.minutes!==minutes),{minutes,used,reset:info.resetsAt,at:Date.now()}];
   updateQuota(s,t.quota);
  }
 }
 if(d.type==='system'&&d.subtype==='init'&&s.options?.mode==='full'&&d.permissionMode&&d.permissionMode!=='bypassPermissions')
  t.warning='Claude Code policy applied '+d.permissionMode+' instead of Full Permissions.';
 const ref=d.thread_id||d.session_id||d.conversation_id||d.result?.conversation_id;
 if(validId(ref))s.ref=ref;
 function tool(name){
  if(!name)return;
  const label=String(name).replaceAll('_',' ').slice(0,80);
  if(t.tools.at(-1)!==label && t.tools.length<32)t.tools.push(label);
 }
 const item=d.item;
 if(d.type==='item.completed'&&item?.type==='agent_message')t.answer+=(t.answer?'\n\n':'')+item.text;
 if(item&&['command_execution','file_change','mcp_tool_call','web_search'].includes(item.type))tool(item.tool||item.type);
 if(d.type==='stream_event'&&d.event?.delta?.type==='text_delta')t.partial=(t.partial||'')+d.event.delta.text;
 if(d.type==='assistant'){
  t.partial='';
  for(const block of d.message?.content||[]){
   if(block.type==='text')t.answer+=(t.answer?'\n\n':'')+block.text;
   if(block.type==='tool_use')tool(block.name);
  }
 }
 if(d.type==='result'&&!d.is_error&&!t.answer&&typeof d.result==='string')t.answer=d.result;
 const step=d.step_update;
 if(step?.step_type==='agent_response'&&step.text_delta){
  t.answer+=step.text_delta;
  if(step.from_transcript)t.fromTranscript=true;
 }
 if(step?.step_type==='tool')tool(step.tool_name);
 if(d.event==='result'&&d.result?.response&&!t.answer)t.answer=d.result.response;
 if(d.type==='turn.failed'||d.is_error||d.result?.status==='ERROR'||d.type==='error'){
  const reason=d.error?.message||d.result?.error||d.message||d.result;
  t.error=typeof reason==='string'?stripVTControlCharacters(reason).slice(0,520):'Agent request failed';
 }
}

const meta=({id,agent,host,root,account,bot,time,title,nativeTitle,running,options,ref,nativeTime,recovering})=>({id,agent,host,root,account,bot,time,title,nativeTitle,running,options,ref,nativeTime,recovering});
// Inactive chats only need transitions and approval IDs, never streaming
// text, file contents, or a full conversation replay.
function observation(s){
 const t=s.turns.at(-1);
 const approvals=Object.fromEntries(Object.keys(t?.approvals||{}).map(k=>[k,true]));
 return {session:{id:s.id,running:s.running,ref:s.ref,nativeTitle:s.nativeTitle},turn:{id:t?.id,approvals,stopped:t?.stopped,login:!!t?.login,error:!!t?.error,outcome:t?.outcome}};
}
function broadcast(s){
 let packet,status;
 for(const ws of hub.clients)if(ws.selected===s.id&&ws.readyState===1&&ws.bufferedAmount<2000000){
  if(ws.observeOnly){
   status??=JSON.stringify(observation(s));
   if(ws.lastStatus!==status)ws.send(ws.lastStatus=status);
  }else ws.send(packet??=JSON.stringify({session:meta(s),turn:s.turns.at(-1)},stripSnapshot));
 }
}
function stripSnapshot(key,value){ return key==='snapshot'?undefined:value }
function validateImages(images){
 if(!Array.isArray(images)||images.length>6||images.some(p=>typeof p!=='string'||!/[/\\]studio-[\w-]+\.(png|jpg|gif|webp)$/.test(p)))throw Error('Invalid attachment');
}
function runOptions(r){
 const option=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,120}$/.test(v)?v:undefined;
 return {model:option(r.model),effort:option(r.effort),tier:option(r.tier),mode:['read','full'].includes(r.mode)?r.mode:'edit'};
}
function queueState(s){
 return {
  queueVersion:1,queuePaused:!!s?.queuePaused,
  queue:(s?.queue||[]).map(({key,text,extra,images,mode,model,effort,tier,steering})=>
   ({key,text,extra,images:images.length,mode,model,effort,tier,steering,interrupting:s.interruptKey===key}))
 };
}
function notifyQueue(s,queueNotice){
 const packet=JSON.stringify({...queueState(s),queueSession:s.id,queueNotice});
 for(const ws of hub.clients)if(!ws.observeOnly&&ws.selected===s.id&&ws.readyState===1)ws.send(packet);
}
function dispatchQueue(s,notice){
 if(!s.queue.length)s.queuePaused=false;
 if(!s.running&&!s.queuePaused&&s.queue.length){
  const row=s.queue[0];
  try{
   run(s,{...row,text:row.text+row.extra});
   s.queue.shift();
  }catch(e){
   s.queuePaused=true;
   notice=e.message;
  }
 }
 notifyQueue(s,notice);
}
function finishQueue(s,t){
 if(!s.queue?.length)return;
 let notice;
 const uncertain=s.queue.find(row=>row.steering);
 if(uncertain){
  delete uncertain.steering;
  s.queuePaused=true;
  notice='추가 요청의 전달 여부를 확인하지 못했습니다. 대화를 확인한 뒤 삭제하거나 다시 보내세요.';
 }else if(s.interruptKey===s.queue[0].key){
  s.queuePaused=false;
 }else if(t.error||t.stopped||t.outcome==='denied'){
  s.queuePaused=true;
  notice='응답이 중단되어 대기열을 일시 정지했습니다.';
 }
 delete s.interruptKey;
 dispatchQueue(s,notice);
}
// Index into the rendered text, including the separator for an in-progress message.
function position(t){
 const textOffset=t.answer.length+(t.partial?(t.answer?2:0)+t.partial.length:0);
 return {textOffset,order:t.nextOrder=(t.nextOrder||0)+1};
}
function steerResult(s,t,{requestId,ok}){
 const row=s.queue?.find(item=>item.steering&&item.key===requestId);
 if(!row||typeof ok!=='boolean')return;
 delete row.steering;
 if(ok===true){
  (t.followupPositions??=[]).push(position(t));
  (t.followups??=[]).push(row.text+row.extra);
  s.queue.splice(s.queue.indexOf(row),1);
  broadcast(s);
  notifyQueue(s);
 }else notifyQueue(s,'현재 응답에 전달할 수 없어 대기열에 유지했습니다.');
}
function queueRequest(ws,s,r){
 if(!s||ws.selected!==s.id||s.host!==r.host||s.root!==r.root||s.agent!==r.agent)throw Error('Select this conversation first');
 const queue=s.queue??=[];
 if(r.op==='queueResume'){
  if(!s.queuePaused)return notifyQueue(s);
  s.queuePaused=false;
  return dispatchQueue(s);
 }
 if(r.immediate!==undefined&&!['steer','interrupt'].includes(r.immediate))throw Error('Invalid queue action');
 if(typeof r.key!=='string'||!uuid.test(r.key))throw Error('Invalid queue key');
 let row=queue.find(item=>item.key===r.key);
 const clean=text=>{
  if(typeof text!=='string'||!text.trim())throw Error('Enter a message');
  return text.trim();
 };
 if(r.op==='enqueue'){
  const keys=s.queueKeys??=new Set();
  if(keys.has(r.key))return notifyQueue(s);
  if(queue.length>=16)throw Error('대기열에는 메시지를 최대 16개까지 추가할 수 있습니다.');
  const images=r.images??[];
  validateImages(images);
  row={key:r.key,text:clean(r.text),extra:typeof r.extra==='string'?r.extra:'',images,
   botContext:s.bot&&typeof r.botContext==='string'?r.botContext.slice(0,6400):'',...runOptions(r)};
  keys.add(row.key);
  queue.push(row);
 }else{
  if(!row||row.steering||s.interruptKey===row.key)throw Error('Queue item unavailable');
  if(r.op==='queueRemove')queue.splice(queue.indexOf(row),1);
  if(r.op==='queueEdit')row.text=clean(r.text);
  if(r.op!=='queueNow')return dispatchQueue(s);
 }
 let notice;
 if(!s.running&&(r.immediate||r.op==='queueNow')){
  queue.splice(queue.indexOf(row),1);
  queue.unshift(row);
  s.queuePaused=false;
 }else if(s.running&&r.immediate){
  const current=s.turns.at(-1);
  if(s.interruptKey||current.stopped||queue.some(item=>item.steering)){
   notice='다른 요청을 처리 중이어서 대기열에 유지했습니다.';
  }else if(r.immediate==='interrupt'){
   queue.splice(queue.indexOf(row),1);
   queue.unshift(row);
   s.interruptKey=row.key;
   current.stopped=true;
   current.stopReason='queue';
   s.proc.stdin.write('stop\n');
  }else if(r.immediate==='steer'&&s.agent==='codex'&&!current.login&&!row.images.length&&
           Object.keys(s.options).every(k=>row[k]===s.options[k])){
   row.steering=true;
   s.proc.stdin.write(JSON.stringify({op:'steer',requestId:row.key,text:row.text+row.extra,images:[]})+'\n');
  }else notice='현재 응답의 설정과 호환되지 않아 대기열에 유지했습니다.';
 }
 dispatchQueue(s,notice);
}
function run(s,r){
 if(s.running)throw Object.assign(Error('This conversation is busy'),{writerBlocked:true});
 // A second pane or a manually resumed ID can refer to the same native thread.
 if(s.agent==='codex'&&s.ref&&!r.action&&!r.regenerate){
  for(const other of sessions.values()){
   if(other!==s&&other.running&&other.agent===s.agent&&other.host===s.host&&other.account===s.account&&other.ref===s.ref)
    throw Object.assign(Error('같은 Codex 대화가 다른 창에서 작업 중입니다. 해당 대화의 대기열을 이용하세요.'),{writerBlocked:true});
  }
 }
 const index=r.regenerate?s.turns.findIndex(t=>t.id===r.regenerate):-1;
 const original=s.turns[index];
 if(r.regenerate&&(!original||original.login||r.action))throw Error('Cannot regenerate this message');
 const prompt=original?.prompt||String(r.text||'').trim(), images=original?.sources||r.images||[],login=r.action==='login';
 if(!login&&!prompt)throw Error('Enter a message');
 validateImages(images);
 s.options=runOptions(r);
 const context=!login&&s.bot&&typeof r.botContext==='string'?r.botContext.slice(0,6400):'';
 let input=context?'[Bot context]\n'+context+'\n[User]\n'+prompt:prompt;
 const previous=original?s.turns.slice(0,index).filter(turn=>!turn.login):[];
 const forkThrough=original&&s.agent==='codex'&&s.ref&&previous.at(-1)?.nativeTurn;
 if(original&&!forkThrough&&previous.length){
  // Start a fresh branch when the provider has no turn-addressable fork API.
  const transcript=previous.map(t=>'User: '+[t.prompt,...(t.followups||[])].join('\nUser: ')+'\nAssistant: '+t.answer).join('\n').slice(-24000);
  input='[Prior conversation]\n'+transcript+'\n[Current request]\n'+input;
 }
 const cfg=invocation(original&&!forkThrough?{...s,ref:undefined}:s,input,images,login);
 if(forkThrough)cfg.forkThrough=forkThrough;
 const checkpoint=original&&{ref:s.ref,time:s.time,nativeTime:s.nativeTime,turns:s.turns.slice(index)};
 if(original){
  if(!forkThrough)delete s.ref;
  s.turns.splice(index);
 }
 const t={id:randomUUID(),prompt:login?'Sign in':prompt,answer:'',tools:[],changes:[],images:images.map(p=>p.split(/[\\/]/).pop()),time:Date.now()};
 if(login)t.login=true;
 Object.defineProperty(t,'sources',{value:images});
 t.options=s.options;
 delete s.nativeTime;
 s.time=t.time;s.title ||= t.prompt.slice(0,54);s.turns.push(t);
 let budget=1500000, keepFrom=s.turns.length;
 while(keepFrom>0 && s.turns.length-keepFrom<100){
  budget-=JSON.stringify(s.turns[keepFrom-1],stripSnapshot).length+1;
  if(budget<0 && keepFrom<s.turns.length)break;
  keepFrom--;
 }
 for(const discarded of s.turns.splice(0,keepFrom))queues.get(s)?.detach(discarded);
 const ticket=!login&&s.host!=='Local'?saveTicket(s):undefined;
 watchTurn(s,t,cfg,login,checkpoint,ticket);
}
// Two scanners in the same folder observe each other's writes. During
// overlap, attribute only paths reported by this turn's tools.
const scanning=new Map();
function watchTurn(s,t,cfg,login,checkpoint,ticket){
 const versions=new Map();
 const proc=bridge(s.host);
 const folder=JSON.stringify([s.host,s.host==='Local'?s.root.toLowerCase():s.root]);
 const peers=scanning.get(folder)||new Set();
 const scan={overlap:false};
 if(!login){
  for(const other of peers)other.overlap=scan.overlap=true;
  peers.add(scan);scanning.set(folder,peers);
 }
 if(ticket)proc.durable=ticket;
 s.proc=proc;s.running=true;broadcast(s);
 let timer,diagnostic='';
 proc.on('recovering',value=>{if(s.proc===proc){s.recovering=value;broadcast(s)}});
 proc.on('error',()=>{t.error='Could not start agent bridge'});
 proc.stdin.on('error',()=>{});
 proc.stderr.on('data',b=>{diagnostic=(diagnostic+b).slice(-3500)});
 proc.stdin.write(ticket?.resume?'{}\n':JSON.stringify({...cfg,...routing(s),root:s.root,login})+'\n');
 readline.createInterface({input:proc.stdout}).on('line',line=>{
  try{
   const event=JSON.parse(line);
   if(event.steered)return steerResult(s,t,event.steered);
   if(event.background===true)t.background=true;
   const data=event.data;
   if(data)consume(s,t,data);
   // Transport heartbeats, quota refreshes and workspace scans are not agent progress.
   const live=event.commandOutput;
   if(live){
    const row=t.activities?.[live.id];
    if(row?.type!=='commandExecution'||!['started','inProgress','running'].includes(row.status)||typeof live.tail!=='string')return;
    row.output=live.tail.slice(-1600);
   }
   const writing=event.delta||data?.event?.delta?.type==='text_delta'||data?.step_update?.text_delta;
   const working=event.activity||event.message||live||data?.type==='assistant'||event.plan;
   // Keep public summaries out of the answer and its text offsets.
   const summary=event.summaryUpdate;
   if(s.agent==='codex'&&typeof summary?.id==='string'&&typeof summary.text==='string'&&summary.text.trim()){
    const rows=t.summaries??=[];
    let row=rows.find(v=>v.id===summary.id);
    if(!row){
     if(rows.length>=12)rows.shift();
     rows.push(row={id:summary.id,...position(t)});
    }
    row.text=summary.text.slice(0,4096);
    t.progressAt=Date.now();
   }
   if(event.phase==='thinking'||event.phase==='waiting'||event.phase==='terminalWait')t.phase=event.phase;
   else if(writing)t.phase='answering';
   else if(working)t.phase='working';
   if(event.phase||writing||working||event.approval||event.clear!==undefined||data?.type==='tool_progress')
    t.progressAt=Date.now();
   if(typeof event.nativeTitle==='string'&&!s.bot)s.nativeTitle=event.nativeTitle.slice(0,120);
   if(event.delta)t.partial=(t.partial||'')+event.delta;
   if(event.message){t.answer+=(t.answer?'\n\n':'')+event.message;t.partial=''}
   if(event.activity){
    const activity=event.activity;
    t.activities??=Object.create(null);
    const before=t.activities[activity.id];
    const pos=before||position(t);
    // Completing an existing command must never move it past newer text.
    activity.textOffset=before?.textOffset??activity.textOffset??pos.textOffset;
    activity.order=pos.order;
    t.activities[activity.id]=activity;
    if(Object.keys(t.activities).length>100){
     const rows=Object.values(t.activities);
     const oldest=rows.find(a=>!a.patch&&a.type!=='fileChange'&&a.type!=='subagent'&&a.status!=='inProgress')||rows.find(a=>a.type!=='subagent')||rows[0];
     delete t.activities[oldest.id];
    }
   }
   if(event.approval){t.approvals??={};t.approvals[event.approval.id]=event.approval}
   if(event.clear!==undefined&&t.approvals)delete t.approvals[event.clear];
   if(event.plan)t.plan=event.plan;
   if(event.usage)t.usage=event.usage;
   if(event.nativeTurn)t.nativeTurn=event.nativeTurn;
   if(event.quota){
    t.quota=stampQuota(event.quota);
    updateQuota(s,t.quota);
   }
   if(event.changes){
    const q=queueFor(s);
    const changes=scan.overlap?event.changes.filter(c=>c.attributed!==false||versions.get(c.file)===(c.stamp??c.patch)):event.changes;
    q.ingest(s,t,changes,versions,scan.overlap?event.ownedOverflow:event.overflow);
    notifyReviews(q);
   }
   if(event.warning)t.warning=event.warning;
   if(event.diagnostic){
    diagnostic=(diagnostic+event.diagnostic).slice(-3500);
    if(login){
     const url=stripVTControlCharacters(diagnostic).match(/https:\/\/[^\s<>"']+/)?.[0];
     if(url)t.link=url;
     const code=stripVTControlCharacters(diagnostic).match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/)?.[0];
     t.answer='Complete sign-in in the browser.'+(code?' Device code: '+code:'');
    }
   }
   timer??=setTimeout(()=>{timer=null;broadcast(s)},90);
  }catch{}
 });
 proc.on('close',code=>{
  if(peers.delete(scan)&&!peers.size)scanning.delete(folder);
  if(ticket){
   if(code!==255||proc.missing)discardTicket(s.id);
   else t.warning='SSH 연결을 복구하지 못했습니다. 서비스 재시작 시 같은 작업을 조회합니다.';
   if(code===124)t.error='서버의 오프라인 작업 유지 시간(24시간)이 지났습니다.';
   if(code===122)t.error='서버 작업 기록이 128 MiB 한도에 도달했습니다.';
  }
  clearTimeout(timer);s.proc=null;s.running=false;delete s.recovering;t.finishedAt=Date.now();delete t.approvals;
  if(login){
   delete t.link;
   t.answer='';
   catalogCache.delete(catalogKey(s));
  }
  if(code===255&&s.host!=='Local'){
   delete s.interruptKey;
   t.error='SSH 연결이 끊겨 작업을 재개하지 못했습니다. 기존 대화는 유지됩니다.';
  }else if(t.stopped){t.error='Stopped';}
  else if(code!==0){
   if(!t.error&&/FileNotFoundError|No such file/i.test(diagnostic))t.error='Agent executable or folder unavailable on '+s.host;
   else if(!t.error&&/authentication failed|login required|unauthorized|not signed in|invalid API key/i.test(diagnostic))t.error='Sign in or check access on '+s.host;
   else t.error ||= '에이전트 실행이 중단됐습니다. 종료 코드 '+(code??'없음');
  }else if(login){t.answer='Signed in.';delete t.link}
  else if(!t.answer&&!t.partial&&(!t.changes.length||Object.values(t.activities||{}).some(a=>a.type==='schedule'))){
   const steps=Object.values(t.activities||{});
   if(steps.some(a=>a.status==='declined'))t.outcome='denied';
   else t.error ||= steps.length?'에이전트가 작업 후 최종 답변을 보내지 않았습니다.':'에이전트가 빈 응답을 반환했습니다.';
  }
  if(checkpoint){
   if(t.error&&!t.answer&&!t.partial&&!t.changes.length&&!t.activities&&!t.tools.length){
    s.turns.pop();
    s.turns.push(...checkpoint.turns);
    s.time=checkpoint.time;s.ref=checkpoint.ref;s.nativeTime=checkpoint.nativeTime;s.options=s.turns.at(-1).options;
    for(const peer of hub.clients)if(!peer.observeOnly&&peer.selected===s.id&&peer.readyState===1){
     peer.send(JSON.stringify({history:{...meta(s),turns:s.turns}},stripSnapshot));
     peer.send(JSON.stringify({error:'Regeneration failed. Previous answer restored. '+t.error}));
    }
    finishQueue(s,t);
    return;
   }
   for(const discarded of checkpoint.turns)queues.get(s)?.detach(discarded);
  }
  broadcast(s);
  finishQueue(s,t);
 });
}

if(process.env.STUDIO_RESTORE){
 const previous=JSON.parse(process.env.STUDIO_RESTORE);
 delete process.env.STUDIO_RESTORE;
 const {transcript,nativeTitle}=await query({...previous,op:'read'});
 sessions.set(previous.id,{...previous,nativeTitle,turns:transcript,title:transcript[0]?.prompt.slice(0,54)||'Codex',time:Date.now(),running:false});
}
// A sign-in socket owns one subprocess and is never part of session broadcasts.
function interactiveLogin(ws){
 let proc,request,submitted=false,ready=false,finished=false;
 const send=msg=>{if(ws.readyState===1)ws.send(JSON.stringify(msg))};
 const timeout=setTimeout(()=>finish('expired'),600000);
 function finish(status){
  if(finished)return;
  finished=true;
  clearTimeout(timeout);
  if(proc&&proc.exitCode===null&&!proc.stdin.destroyed){
   proc.stdin.end('stop\n');
   setTimeout(()=>{if(proc.exitCode===null)proc.kill()},2500).unref();
  }
  if(status)send({status});
  ws.close();
 }
 ws.on('close',()=>finish());
 ws.on('message',raw=>{
  try{
   if(finished)return;
   const r=JSON.parse(raw);
   if(proc){
    if(r.op!=='code'||!ready||submitted||!['claude','agy'].includes(request.agent))return;
    if(typeof r.code!=='string'||r.code.length>4096||!(request.agent==='agy'?/^[-A-Za-z0-9._~+/=]{8,4096}$/:/^[-A-Za-z0-9._~+/=]+#[-A-Za-z0-9._~+/=]+$/).test(r.code))
     return send({status:'invalid'});
    submitted=true;
    proc.stdin.write(r.code+'\n');
    return;
   }
   if(r.op!=='login'||!knownHost(r.host)||!provider.includes(r.agent)||
      typeof r.root!=='string'||!r.root||r.account!==undefined&&(typeof r.account!=='string'||!uuid.test(r.account)))return finish('failed');
   request={agent:r.agent,host:r.host,root:r.root,account:r.account};
   const cfg=invocation(request,'',[],true);
   if(r.agent==='codex'&&r.device&&!cfg.cmd.includes('--device-auth'))cfg.cmd.push('--device-auth');
   proc=bridge(request.host);
   proc.on('error',()=>finish('failed'));
   proc.stdin.on('error',()=>finish('failed'));
   proc.stderr.resume();
   proc.stdin.write(JSON.stringify({...cfg,...routing(request),root:r.root,interactiveLogin:true,login:true})+'\n');
   readline.createInterface({input:proc.stdout}).on('line',line=>{
    try{
     const packet=JSON.parse(line);
     if(['missingCli','profileAccess','profileUnsupported','grantRejected','accessDenied','authNetwork','exchangeFailed','missingCode','authSetup','agyFailed','authNotSaved','authUnverified'].includes(packet.loginError))return finish(packet.loginError);
     if(request.agent==='agy'&&submitted&&typeof packet.verificationUrl==='string'){
      let url;
      try{url=new URL(packet.verificationUrl);}catch{}
      if(url?.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
         ['accounts.google.com','antigravity.google','myaccount.google.com','g.co','www.google.com'].includes(url.hostname)){
       send({verificationUrl:url.href});
      }
      return finish('verificationRequired');
     }
     if(packet.loginUrl){
      const url=new URL(packet.loginUrl);
      const domains=request.agent==='agy'?['accounts.google.com']:request.agent==='claude'?['claude.ai','anthropic.com']:['openai.com','chatgpt.com'];
      if(url.protocol!=='https:'||url.username||url.password||url.port||
          !domains.some(d=>url.hostname===d||url.hostname.endsWith('.'+d)))return finish('unsupported');
      ready=true;
      send({url:url.href});
     }
     if(packet.deviceCode&&request.agent==='codex'&&/^[A-Z0-9]{4,5}-[A-Z0-9]{4,5}$/.test(packet.deviceCode))send({device:packet.deviceCode});
     if(packet.invalidCode){submitted=false;send({status:'invalid'});}
    }catch{}
   });
   proc.on('close',code=>{
    if(finished)return;
    if(code===0)catalogCache.delete(catalogKey(r));
    finish(code===0?'success':'failed');
   });
  }catch{finish('failed');}
 });
}
const authOnly=process.argv.includes('--auth-bridge');
const legacyPid=Number(process.env.AGENTCODE_AGY_UPGRADE_PID);
const secureService=process.argv.includes('--ssh-service');
const upgrade=secureService||process.argv.includes('--upgrade-hosts');
const addonsOnly=process.argv.includes('--addon-bridge');
const titlesOnly=process.argv.includes('--title-bridge');
const port=titlesOnly?4194:addonsOnly?4191:secureService?4187:upgrade?4183:legacyPid&&authOnly?4181:legacyPid?4180:authOnly?4179:process.env.AGENTCODE_PROFILE_PORT==='4177'?4177:4174;
// Each service owns its own recovery tickets. Never expose a capability in
// a WebSocket response, send it as an SSH argument, or resubmit an old prompt.
const tickets=port&&!authOnly&&!addonsOnly&&!titlesOnly&&process.env.LOCALAPPDATA?
 path.join(process.env.LOCALAPPDATA,'agentcode','ssh-turns',String(port)):null;
function discardTicket(id){
 if(tickets&&uuid.test(id))try{fs.unlinkSync(path.join(tickets,id+'.json'))}catch{}
}
function saveTicket(s){
 if(!tickets)return;
 const key=randomBytes(32).toString('hex');
 const file=path.join(tickets,s.id+'.json');
 const tmp=file+'.tmp';
 try{
  fs.mkdirSync(tickets,{recursive:true,mode:0o700});
  const history={...meta(s),turns:s.turns.filter(t=>!t.login)};
  fs.writeFileSync(tmp,JSON.stringify({key,history},stripSnapshot),{mode:0o600});
  fs.renameSync(tmp,file);
  return {key};
 }catch{
  try{fs.unlinkSync(tmp)}catch{}
  throw Error('SSH 작업 복구 정보를 저장할 수 없습니다. 로컬 저장 폴더를 확인하세요.');
 }
}
const recoveries=new Map();
if(tickets&&fs.existsSync(tickets)){
 for(const name of fs.readdirSync(tickets)){
  if(!name.endsWith('.json')||!uuid.test(name.slice(0,-5)))continue;
  try{
   const file=path.join(tickets,name);
   const {key,history:s}=JSON.parse(fs.readFileSync(file,'utf8'));
   if(!/^[a-f0-9]{64}$/.test(key)||s.id+'.json'!==name||!provider.includes(s.agent)||!s.turns?.length||
      s.host==='Local'||!knownHost(s.host)||sessions.has(s.id))continue;
   s.running=true;s.recovering=true;
   recoveries.set(s.id,{key,resume:true});
   sessions.set(s.id,s);
  }catch{}
 }
}
function recover(s){
 const ticket=recoveries.get(s.id);
 if(!ticket)return;
 recoveries.delete(s.id);
 watchTurn(s,s.turns.at(-1),null,false,null,ticket);
}
const hub=new WebSocketServer({...(upgrade?{noServer:true}:{host:'127.0.0.1',port}),maxPayload:600000,verifyClient:({origin,req})=>
 ['http://localhost:4173','http://127.0.0.1:4173'].includes(origin)&&req.headers.host==='127.0.0.1:'+port
});
// Keep metadata available across workspaces. Only inactive transcripts are
// compressed, without writing local chat contents or attachments to disk.
const cold=new WeakMap(), warmCount=12;
function replaceTurns(turns){
 cold.delete(this);
 Object.defineProperty(this,'turns',{value:turns,writable:true,enumerable:true,configurable:true});
}
function restoreTurns(){
 const {bytes,sources}=cold.get(this);
 const {turns,reviews}=JSON.parse(inflateSync(bytes).toString());
 if(reviews)queues.set(this,ReviewQueue.restore(this,turns,reviews));
 for(const [i,value] of sources)Object.defineProperty(turns[i],'sources',{value});
 replaceTurns.call(this,turns);
 return turns;
}
function idleChat(s){
 return !s.running&&!s.proc&&!s.queue?.length&&!cold.has(s)&&
  ![...hub.clients].some(ws=>!ws.observeOnly&&ws.selected===s.id);
}
async function compactChats(){
 if(sessions.size<=warmCount)return;
 const candidates=[...sessions.values()].filter(idleChat)
  .sort((a,b)=>(b.lastViewed||b.time)-(a.lastViewed||a.time)).slice(warmCount);
 let count=0;
 for(const s of candidates){
  if(!idleChat(s)||sessions.get(s.id)!==s)continue;
  const turns=s.turns, last=turns.at(-1), viewed=s.lastViewed;
  const q=queues.get(s),revision=q?.revision;
  if(!last||q?.subscribers.size)continue;
  const raw=JSON.stringify({turns,reviews:q?.pack()});
  const bytes=await new Promise(resolve=>deflate(raw,{level:1},(err,b)=>resolve(err?null:b)));
  if(!bytes||!idleChat(s)||sessions.get(s.id)!==s||turns!==s.turns||
     last!==turns.at(-1)||viewed!==s.lastViewed||q!==queues.get(s)||revision!==q?.revision||q?.subscribers.size)continue;
  queues.delete(s);
  const sources=[];
  turns.forEach((t,i)=>{if(t.sources?.length)sources.push([i,t.sources])});
  cold.set(s,{bytes,sources,status:observation(s)});
  Object.defineProperty(s,'turns',{get:restoreTurns,set:replaceTurns,enumerable:true,configurable:true});
  if(++count===8)break;
 }
}
function scheduleCompaction(){
 setTimeout(()=>compactChats().catch(()=>{}).finally(scheduleCompaction),15000).unref();
}
scheduleCompaction();
export function upgradeChat(req,socket,head){
 if(!upgrade)return socket.destroy();
 hub.handleUpgrade(req,socket,head,ws=>hub.emit('connection',ws,req));
}
export function chatsInUse(){
 return hub.clients.size||[...sessions.values()].some(s=>s.running);
}
// A temporary companion for installations with an older chat service still
// holding open tabs. Normal launches serve all profiles on the same port.
if(legacyPid)setInterval(()=>{
 try{process.kill(legacyPid,0);}
 catch{if(!hub.clients.size&&![...sessions.values()].some(s=>s.running))hub.close();}
},30000).unref();
hub.on('connection',(ws,req)=>{
 ws.once('close',()=>ws.reviews?.subscribers.delete(ws));
 ws.on('error',()=>ws.terminate());
 if(!addonsOnly&&!titlesOnly&&req.url==='/auth')return interactiveLogin(ws);
 if(authOnly)return ws.close();
 const send=o=>{if(ws.readyState===1)ws.send(JSON.stringify(o,stripSnapshot))};
 let readGeneration=0;
 ws.on('message',data=>{
  let r,isQueue;
  try{
   r=JSON.parse(data);
   if(titlesOnly&&r.op!=='title')return ws.close();
   if(addonsOnly&&r.op!=='addons')return ws.close();
   isQueue=['enqueue','queueEdit','queueRemove','queueNow','queueResume'].includes(r.op);
   if(['get','read','send'].includes(r.op))readGeneration++;
   for(const field of ['bot','account']){
    if(r[field]!==undefined&&(typeof r[field]!=='string'||!uuid.test(r[field])))throw Error('Invalid profile');
   }
   if(r.account&&!provider.includes(r.agent))throw Error('Unsupported account provider');
   if(r.bot&&(['threads','read'].includes(r.op)||r.ref))throw Error('Use the bot history');
   if(r.op==='previewImage'&&ws.scope){
    const {image,requestId}=r;
    files({...ws.scope,op:'previewImage',image}).then(({value,error})=>{
     if(ws.readyState===1)send({requestId,value,error});
    }).catch(()=>{if(ws.readyState===1)send({requestId,error:'Image unavailable'})});
    return;
   }
   if(r.op==='watchReviews'){
    if(!knownHost(r.host)||typeof r.root!=='string')throw Error('Invalid workspace');
    ws.scope={host:r.host,root:r.root};
    if(r.reviewSession===null)ws.selected=undefined;
    subscribeReviews(ws,null);return;
   }
   if(['accept','saved','reviewPair'].includes(r.op)){
    const q=ws.reviews;
    if(!q||r.host!==ws.scope.host||r.root!==ws.scope.root||
       (r.reviewSession!==undefined&&r.reviewSession!==ws.reviewSession))return;
    if(r.op==='accept'){
     if(Array.isArray(r.ids))q.accept(r.ids);
     notifyReviews(q);return;
    }
    if(r.op==='saved'){
     q.save(ws.scope,r.file,r.pair);notifyReviews(q);return;
    }
    const item=q.list(ws.scope).find(e=>e.reviewId===r.reviewId);
    const pair=item&&q.pair(r.reviewId);
    if(!pair)throw Error('Comparison expired');
    send({pair,file:item.file,turn:item.reviewId,reviewId:item.reviewId,reviewSession:ws.reviewSession});return;
   }
   if(r.op==='title'){
    if(!knownHost(r.host)||!provider.includes(r.agent)||typeof r.root!=='string'||!validId(r.ref)||r.bot)
     throw Error('Invalid title request');
    const {host,root,agent,account,ref}=r;
    const rows=[...sessions.values()].filter(s=>matches(s,r)&&s.host===host&&s.root===root&&s.agent===agent&&validId(s.ref));
    const titleRefs=agent==='agy'?rows.map(s=>s.ref).slice(-256):undefined;
    const previous=new Map(rows.map(s=>[s.ref,s.nativeTitle]));
    query({op:'title',host,root,agent,account,ref,titleRefs}).then(({nativeTitle,nativeTitles})=>{
     const updates=Object.create(null);
     for(const s of rows){
      const name=s.ref===ref?nativeTitle:nativeTitles?.[s.ref];
      if(typeof name!=='string'||!name||name===s.title||!previous.has(s.ref))continue;
      if(s.nativeTitle!==name&&s.nativeTitle!==previous.get(s.ref))continue;
      s.nativeTitle=name;
      if(s.ref!==ref)updates[s.ref]=name;
     }
     send({nativeTitle,ref,nativeTitles:updates});
    }).catch(()=>send({nativeTitle:'',ref}));
    return;
   }
   if(['catalog','threads','read','files','addons'].includes(r.op)){
    if(!knownHost(r.host)||!provider.includes(r.agent)||typeof r.root!=='string')throw Error('Invalid workspace');
    if(r.op==='threads'&&!['codex','claude'].includes(r.agent))throw Error('Unsupported history provider');
    if((r.op==='read'||r.op==='files'&&r.ref!==undefined)&&!validId(r.ref))throw Error('Invalid thread ID');
    const generation=readGeneration;
    const catalogRequest=r.op==='catalog'&&typeof r.catalogRequest==='string'?r.catalogRequest.slice(0,64):undefined;
    const imported=()=>[...sessions.values()].find(s=>matches(s,r)&&s.host===r.host&&s.root===r.root&&s.agent===r.agent&&s.ref===r.ref);
    const previous=r.op==='read'&&imported();
    const priorNames=r.op==='threads'&&!r.ref?new Map([...sessions.values()]
     .filter(s=>matches(s,r)&&s.host===r.host&&s.root===r.root&&s.agent===r.agent&&s.ref)
     .map(s=>[s.ref,s.nativeTitle])):null;
    if(previous&&(previous.running||r.agent==='agy'))return send({selected:previous.id,historyRequest:r.historyRequest});
    const priorTurns=previous?.turns, lastTurn=priorTurns?.at(-1), wasRunning=previous?.running;
    query(r).then(result=>{
     if(result.transcript){
      if(generation!==readGeneration||ws.readyState!==1)return;
      if(!result.transcript.length)throw Error('No messages in this conversation');
      let found=imported();
      if(previous&&!found)throw Error('Conversation changed. Refresh history.');
      const nativeTime=result.nativeTime||result.transcript.at(-1)?.time||Date.now();
      if(!found){
       found={id:randomUUID(),agent:r.agent,host:r.host,root:r.root,ref:r.ref,turns:result.transcript,running:false,title:result.transcript[0]?.prompt.slice(0,54)||r.agent,time:Date.now()};
       found.account=r.account;
       found.time=found.nativeTime=nativeTime;
       sessions.set(found.id,found);
      }else if(!wasRunning && !found.running && previous===found && priorTurns===found.turns && lastTurn===found.turns.at(-1) && r.historyRequest){
       // A CLI may have continued this thread since the last import.
       found.turns=result.transcript;
       found.time=found.nativeTime=nativeTime;
      }
      if(result.nativeTitle&&!found.running)found.nativeTitle=result.nativeTitle;
      send({selected:found.id,historyRequest:r.historyRequest});
     }else{
      if(result.threads&&!r.ref){
       const rows=new Map(result.threads.map(t=>[t.id,t]));
       for(const s of sessions.values()){
        if(!matches(s,r)||s.host!==r.host||s.root!==r.root||s.agent!==r.agent)continue;
        const row=rows.get(s.ref);
        if(!row)continue;
        // A stream rename can arrive during a long paginated history lookup.
        if(s.nativeTitle&&s.nativeTitle!==priorNames?.get(s.ref))Object.assign(row,{title:s.nativeTitle,named:true});
        else if(row.named&&row.title&&row.title!==s.title)s.nativeTitle=row.title;
       }
      }
      send({...result,agent:r.agent,historyRequest:r.historyRequest,catalogRequest});
     }
    }).catch(e=>send({warning:e.message,agent:r.agent,historyRequest:r.historyRequest,catalogRequest}));
    return;
   }
   if(r.op==='list')return send({queueVersion:1,profiles:true,list:[...sessions.values()].filter(s=>matches(s,r)).map(meta).sort((a,b)=>b.time-a.time)});
   let s=sessions.get(r.id);
   if(s&&!matches(s,r))throw Error('Different account or bot');
   if(s&&r.op==='get'&&!r.observeOnly){s.lastViewed=Date.now();recover(s)}
   if(isQueue)return queueRequest(ws,s,r);
   if(r.op==='decision'&&s?.proc&&ws.selected===s.id){
    s.proc.stdin.write(JSON.stringify({id:r.requestId,decision:r.decision})+'\n');return
   }
   if(r.op==='get'){
    ws.selected=s?.id;ws.observeOnly=r.observeOnly===true;ws.lastStatus=undefined;
    if(ws.observeOnly&&s)return send(cold.get(s)?.status??observation(s));
    if(!ws.observeOnly&&ws.scope)subscribeReviews(ws,s&&s.host===ws.scope.host&&s.root===ws.scope.root?s:null);
    return send({...queueState(s),requestedId:r.id,history:s?{...meta(s),turns:s.turns}:null});
   }
   if(r.op==='diff'){
    const pair=s?.turns.find(t=>t.id===r.turn)?.changes.find(c=>c.file===r.file)?.snapshot;
    if(!pair)throw Error('Full comparison unavailable for this file. Use the inline preview.');
    return send({pair,file:r.file,turn:r.turn,id:s.id});
   }
   if(r.op==='stop'&&s?.proc){delete s.interruptKey;s.turns.at(-1).stopped=true;s.turns.at(-1).stopReason=r.reason==='queue'?'queue':'user';s.proc.stdin.write('stop\n');return}
   if(r.op==='remove'){
    if(!s&&r.ref&&validId(r.ref))s=[...sessions.values()].find(t=>matches(t,r)&&t.host===r.host&&t.root===r.root&&t.agent===r.agent&&t.ref===r.ref);
    if(!s)return send({absent:true});
    if(s.host!==r.host||s.root!==r.root||s.agent!==r.agent||r.ref&&s.ref!==r.ref)throw Error('Different workspace or provider');
    if(s.running||s.proc||s.queue?.length)throw Error('작업을 종료하고 대기열을 비운 뒤 삭제하세요.');
    if(tickets&&uuid.test(s.id)&&fs.existsSync(path.join(tickets,s.id+'.json')))throw Error('SSH 연결을 복구하고 작업 상태를 확인한 뒤 삭제하세요.');
    const q=queues.get(s);
    if(q)for(const client of [...q.subscribers]){client.selected=undefined;subscribeReviews(client,null);}
    queues.delete(s);
    sessions.delete(s.id);
    return send({removed:s.id,ref:s.ref});
   }
   if(r.op!=='send')throw Error('Session unavailable');
   if(!s&&!r.id&&!r.action&&!r.regenerate&&r.agent==='codex'&&validId(r.ref))
    s=[...sessions.values()].find(t=>matches(t,r)&&t.agent===r.agent&&t.host===r.host&&t.root===r.root&&t.ref===r.ref);
   if(!s){
    if(!knownHost(r.host)||!provider.includes(r.agent)||typeof r.root!=='string'||!r.root)throw Error('Invalid workspace');
    s={id:randomUUID(),host:r.host,root:r.root,agent:r.agent,account:r.account,bot:r.bot,turns:[],ref:validId(r.ref)?r.ref:undefined};
   }
   if(s.host!==r.host||s.root!==r.root||s.agent!==r.agent)throw Error('Different workspace or provider');
   if(r.regenerate&&ws.selected!==s.id)throw Error('Select this chat first');
   run(s,r);
   if(r.regenerate)for(const peer of hub.clients)if(!peer.observeOnly&&peer.selected===s.id&&peer.readyState===1)
    peer.send(JSON.stringify({history:{...meta(s),turns:s.turns}},stripSnapshot));
   sessions.set(s.id,s);send({selected:s.id});
  }catch(e){if(isQueue)return send({error:e.message,queueError:true,queueSession:r.id,key:r.key,agent:r.agent});
   if(e.writerBlocked&&r.op==='send')return send({error:e.message,writerBlocked:true,text:r.text});
   send({error:e.message,requestedId:r?.op==='get'?r.id:undefined,historyRequest:r?.historyRequest,agent:r?.agent})}
 });
});

