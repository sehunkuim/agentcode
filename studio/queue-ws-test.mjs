// Real WebSocket protocol with an in-memory provider, no CLI, credentials or user workspace.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import WebSocket from 'ws';
const source=fs.readFileSync(new URL('./chat.mjs',import.meta.url),'utf8')
 .replace("from 'ws'", "from '"+import.meta.resolve('ws')+"'")
 .replace("from './reviews.mjs'", "from '"+import.meta.resolve('./reviews.mjs')+"'")
 .replace(/import .* from '\.\/backend.mjs';/, "const knownHost=h=>h==='Local',find=a=>a;")
 .replace("path.join(import.meta.dirname,'turn.py')","''")
 .replace(/function bridge\(host\)\{[\s\S]*?\n\}/,'import {PassThrough} from "node:stream";import {EventEmitter} from "node:events";'+
 'const jobs=[];function bridge(){const job=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),writes:[]});'+
 'job.stdin.on("data",line=>job.writes.push(String(line).trim()==="stop"?"stop":JSON.parse(line)));job.output=m=>job.stdout.write(JSON.stringify(m)+String.fromCharCode(10));jobs.push(job);return job;}')
 .replace(/if\(process.env.STUDIO_RESTORE\)/,'if(false)')
 .replace(/const legacyPid=.*;/,'const legacyPid=0;')
 .replace(/const port=.*;/,'const port=0;')
 .replace("req.headers.host==='127.0.0.1:'+port","req.headers.host==='127.0.0.1:'+hub.address().port");
assert(!source.includes("spawn('ssh'"));
const {hub,jobs,compactChats,cold,sessions}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {hub,jobs,compactChats,cold,sessions};').toString('base64'));
if(!hub.address())await once(hub,'listening');
const sockets=[];
async function client(){
 const ws=new WebSocket('ws://127.0.0.1:'+hub.address().port,{origin:'http://127.0.0.1:4173'});
 sockets.push(ws);
 const messages=[];
 ws.on('message',raw=>messages.push(JSON.parse(raw)));
 await once(ws,'open');
 return {messages,send:r=>ws.send(JSON.stringify({host:'Local',root:'/test',agent:'codex',...r})),
  async read(predicate){
   for(let i=0;i<500;i++){
    const index=messages.findIndex(predicate);
    if(index>=0)return messages.splice(index,1)[0];
    await wait(5);
   }
   throw Error('Missing '+predicate+' '+JSON.stringify(messages).slice(-300));
  }};
}
try{
 const a=await client(),b=await client();
 a.send({op:'list'});
 assert.equal((await a.read(m=>m.list)).queueVersion,1);
 a.send({op:'send',text:'start',mode:'read'});
 const id=(await a.read(m=>m.selected)).selected;
 const send=(op,args={})=>a.send({id,op,...args});
 const get=async x=>{x.send({id,op:'get'});return x.read(m=>m.history)};
 const enqueue=(text,args={})=>{const key=randomUUID();send('enqueue',{key,text,mode:'read',...args});return key};
 const current=()=>jobs.at(-1);
 const finish=async (answer='done',code=0)=>{
  const job=current();
  if(answer)job.output({message:answer});
  job.emit('close',code);
  return a.read(m=>m.session&&!m.session.running);
 };
 assert.equal((await get(a)).queueVersion,1);
 assert.deepEqual((await get(a)).queue,[]);
 b.send({op:'enqueue',id,key:randomUUID(),text:'forbidden'});
 await b.read(m=>m.queueError);
 await get(b);
 for(const bad of [{account:randomUUID()},{root:'/foreign'},{images:['invalid']}]){enqueue('bad',bad);await a.read(m=>m.queueError)}
 const observer=await client();
 observer.send({op:'get',id,observeOnly:true});
 const watched=await observer.read(m=>m.session?.running);
 assert.equal(watched.session.id,id);
 assert(!watched.history&&!watched.turn?.prompt&&!watched.turn?.answer);
 const one=enqueue('next',{extra:'\ncontext',images:['/tmp/studio-123.png']});
 send('enqueue',{key:one,text:'duplicate'});
 const two=enqueue('second');
 send('queueEdit',{key:one,text:'edited'});
 await b.read(m=>m.queue?.[0]?.text==='edited');
 assert.equal((await get(a)).queue[0].images,1);
 assert.equal((await get(a)).queue.length,2);
 await finish();
 await observer.read(m=>m.session&&!m.session.running);
 await observer.read(m=>m.session?.running);
 assert(!observer.messages.some(m=>m.queue||m.history||m.turn?.prompt||m.turn?.answer));
 assert.equal(current().writes[0].prompt,'edited\ncontext');
 assert.deepEqual(current().writes[0].images,['/tmp/studio-123.png']);
 send('enqueue',{key:one,text:'duplicate'});
 assert.deepEqual((await get(a)).queue.map(q=>q.key),[two]);
 await finish('',1);
 assert((await get(a)).queuePaused);
 send('queueResume');
 await a.read(m=>m.turn?.prompt==='second'&&m.session.running);
 assert.equal(current().writes[0].prompt,'second');
 const steer=enqueue('live',{immediate:'steer',extra:'!'});
 await a.read(m=>m.queue?.find(q=>q.key===steer&&q.steering));
 assert.deepEqual(current().writes.at(-1),{op:'steer',requestId:steer,text:'live!',images:[]});
 const firstCall={id:'a',type:'commandExecution',command:'cat foo',status:'inProgress'};
 current().output({activity:firstCall});
 current().output({message:'🔎 A'});
 current().output({activity:{...firstCall,id:'b'}});
 current().output({steered:{requestId:steer,ok:true}});
 current().output({activity:{...firstCall,id:'c'}});
 current().output({activity:{...firstCall,status:'completed'}});
 const live=(await get(a)).history.turns.at(-1);
 assert.equal(live.activities.a.textOffset,0);
 assert.equal(live.activities.b.textOffset,4);
 assert.deepEqual(live.followupPositions,[{textOffset:4,order:3}]);
 assert.equal(live.activities.c.order,4);
 assert.equal(live.activities.a.order,1);
 await b.read(m=>m.turn?.followups?.[0]==='live!');
 assert.deepEqual((await get(a)).queue,[]);
 const reject=enqueue('reject',{immediate:'steer'});
 await a.read(m=>m.queue?.find(q=>q.key===reject&&q.steering));
 current().output({steered:{requestId:reject,ok:false}});
 await a.read(m=>m.queueNotice&&m.queue?.[0]?.key===reject);
 const last=enqueue('now',{mode:'full',immediate:'steer'});
 assert(!(await get(a)).queue.at(-1).steering);
 send('queueNow',{key:last,immediate:'interrupt'});
 await a.read(m=>m.queue?.[0]?.key===last&&m.queue[0].interrupting);
 assert.equal(current().writes.at(-1),'stop');
 await finish('');
 assert.equal(current().writes[0].prompt,'now');
 assert.equal(current().writes[0].mode,'full');
 send('stop');
 await get(a);
 await finish('');
 assert((await get(a)).queuePaused);
 send('queueResume');
 await a.read(m=>m.turn?.prompt==='reject'&&m.session.running);
 const unknown=enqueue('uncertain',{immediate:'steer'});
 await a.read(m=>m.queue?.find(q=>q.key===unknown&&q.steering));
 current().output({steered:{requestId:unknown,ok:null}});
 const before=jobs.length;
 await finish();
 const state=await get(a);
 assert(state.queuePaused&&!state.queue[0].steering&&jobs.length===before);
 send('queueRemove',{key:unknown});
 assert(!(await get(a)).queuePaused);
 send('send',{text:'approval'});
 await a.read(m=>m.selected);
 const held=enqueue('hold');
 await get(a);
 current().output({activity:{id:'tool',status:'declined'}});
 await finish('');
 assert((await get(a)).queuePaused);
 send('queueRemove',{key:held});
 send('send',{text:'bounds'});
 await a.read(m=>m.selected);
 for(let i=0;i<17;i++)enqueue(String(i));
 await a.read(m=>m.queueError);
 assert.equal((await get(a)).queue.length,16);
 assert(!b.messages.some(m=>m.selected));
 const c=await client(),d=await client();
 const ref=randomUUID();
 c.send({op:'send',ref,text:'one'});
 const native=(await c.read(m=>m.selected)).selected;
 const total=jobs.length;
 d.send({op:'send',ref,text:'not duplicated'});
 assert.equal((await d.read(m=>m.writerBlocked)).text,'not duplicated');
 d.send({op:'send',ref,root:'/second',text:'different root'});
 assert.equal((await d.read(m=>m.writerBlocked)).text,'different root');
 assert.equal(jobs.length,total);
 current().output({message:'released'});
 current().emit('close',0);
 d.send({op:'send',ref,text:'two'});
 assert.equal((await d.read(m=>m.selected)).selected,native);
 assert.equal(jobs.length,total+1);
 console.log('PASS one writer per native thread, manual resume reuses session');
 console.log('PASS FIFO, duplicate, cross-socket, scope, images, edits, pause/resume, steer ack/reject/unknown, interrupt, 16-item limit');
 const left=await client(),right=await client();
 const openReview=async c=>{
  c.send({op:'watchReviews',reviewSession:null});
  await c.read(m=>m.reviewSession===null);
  c.send({op:'send',text:'review',mode:'edit'});
  const id=(await c.read(m=>m.selected)).selected;
  c.send({op:'get',id});
  assert.deepEqual((await c.read(m=>m.reviewSession===id)).reviews,[]);
  return {id,job:current()};
 };
 // Replay an older worker with no competing chat in the workspace.
 const solo=await openReview(left);
 solo.job.output({changes:[{file:'unrelated.py',attributed:false,patch:'+background'},
  {file:'ours.csv',attributed:true,patch:'+metric'}],overflow:['external.log'],ownedOverflow:[]});
 solo.job.output({message:'done'});solo.job.emit('close',0);
 const snapshot=await left.read(m=>m.reviewSession===solo.id&&m.reviews?.length);
 assert.deepEqual(snapshot.reviews.map(c=>c.file),['ours.csv']);
 assert.equal(snapshot.automatic,0);
 assert.deepEqual(sessions.get(solo.id).turns.at(-1).changes.map(c=>c.file),['ours.csv']);
 console.log('PASS one chat ignores background changes and unowned overflow in replay');
 const review_one=await openReview(left),review_two=await openReview(right);
 for(const [s,value] of [[review_one,'A'],[review_two,'B']]){
  s.job.output({changes:[{file:'main.py',attributed:true,patch:'+'+value,snapshot:['base',value]},
   {file:'another.py',attributed:false,patch:'+foreign'}]});
  s.job.output({message:'ok'});s.job.emit('close',0);
 }
 const firstReview=await left.read(m=>m.reviews?.length);
 const secondReview=await right.read(m=>m.reviews?.length);
 assert.equal(firstReview.reviews.length,1);assert.equal(secondReview.reviews.length,1);
 assert.equal(firstReview.reviews[0].patch,'+A');
 assert.equal(secondReview.reviews[0].patch,'+B');
 const review_ids=[firstReview,secondReview].map(m=>m.reviews[0].reviewId);
 left.send({op:'reviewPair',reviewId:review_ids[1],reviewSession:review_one.id});
 assert.match((await left.read(m=>m.error)).error,/expired/);
 left.send({op:'accept',reviewSession:review_one.id,ids:review_ids});
 await left.read(m=>m.reviewSession===review_one.id&&!m.reviews.length);
 right.send({op:'reviewPair',reviewId:review_ids[1],reviewSession:review_two.id});
 assert.deepEqual((await right.read(m=>m.pair)).pair,['base','B']);
 assert.equal(right.messages.filter(m=>m.reviews).length,0);
 right.send({op:'watchReviews',reviewSession:null});
 await right.read(m=>m.reviewSession===null);
 left.send({op:'get',id:review_two.id});
 assert.equal((await left.read(m=>m.reviewSession===review_two.id)).reviews[0].reviewId,review_ids[1]);
 left.send({op:'watchReviews',reviewSession:null});
 await left.read(m=>m.reviewSession===null);
 console.log('PASS same path in two chats, foreign accept and pair blocked, no unrelated broadcasts');
 const first=[];
 const payload='테스트 abc '.repeat(2000);
 for(let i=0;i<60;i++){
  a.send({op:'send',text:'chat '+i,images:['/tmp/studio-fixture.png']});
  const created=await a.read(m=>m.selected||m.error);
  assert(!created.error,created.error);
  first.push(created.selected);
  current().output({message:payload+i});current().emit('close',0);
 }
 const imported=randomUUID();
 const preImport=jobs.length;
 a.send({op:'read',ref:imported,historyRequest:1});
 while(jobs.length===preImport)await wait(5);
 current().output({transcript:[{id:randomUUID(),prompt:'imported',answer:'history'}]});
 current().emit('close',0);
 assert((await a.read(m=>m.selected||m.warning)).selected);
 for(let i=0;i<8;i++)await compactChats();
 const packed=first.map(key=>sessions.get(key)).filter(s=>cold.has(s));
 assert(packed.length>=40);
 assert(!cold.has(sessions.get(native)));
 const bytes=packed.reduce((n,s)=>n+cold.get(s).bytes.length,0);
 a.send({op:'list'});
 assert((await a.read(m=>m.list)).list.length>=61);
 assert(cold.has(sessions.get(review_two.id)));
 right.send({op:'get',id:review_two.id});
 const restoredReview=await right.read(m=>m.reviewSession===review_two.id);
 assert.equal(restoredReview.reviews[0].reviewId,review_ids[1]);
 right.send({op:'reviewPair',reviewId:review_ids[1],reviewSession:review_two.id});
 assert.deepEqual((await right.read(m=>m.pair)).pair,['base','B']);
 console.log('PASS pending review snapshot survives session compression');
 const old=sessions.get(first[0]);
 assert(cold.has(old));
 a.send({op:'get',id:old.id,observeOnly:true});
 await a.read(m=>m.session?.id===old.id);
 assert(cold.has(old));
 a.send({op:'get',id:old.id});
 const restored=(await a.read(m=>m.history?.id===old.id)).history;
 assert.equal(restored.turns[0].answer,payload+'0');
 assert.deepEqual(old.turns[0].sources,['/tmp/studio-fixture.png']);
 assert(!('sources' in restored.turns[0]));
 d.send({op:'remove',id:native});
 assert.match((await d.read(m=>m.error)).error,/작업/);
 a.send({op:'remove',id:old.id,root:'/wrong'});
 assert((await a.read(m=>m.error)).error);
 assert(sessions.has(old.id));
 a.send({op:'remove',id:old.id});
 assert.equal((await a.read(m=>m.removed)).removed,old.id);
 assert(!sessions.has(old.id));
 a.send({op:'remove',ref:imported});
 assert.equal((await a.read(m=>m.removed)).ref,imported);
 console.log('PASS reject active and wrong-scope deletion, remove by ID and native reference');
 console.log('PASS 60 chats + import, active protection, lazy restore, attachments',packed.length,'packed into',bytes,'bytes');
}finally{
 for(const ws of sockets)ws.terminate();
 hub.close();
}
