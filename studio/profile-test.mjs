// Exercise the actual session controller in memory. The fixture never starts a CLI or opens a port.
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import readline from 'node:readline';
import {stripVTControlCharacters} from 'node:util';
const src=readFileSync(new URL('./chat.mjs',import.meta.url),'utf8');
const code=src.slice(src.indexOf('const idPattern'),src.indexOf('if(process.env.STUDIO_RESTORE)')).replaceAll('export function','function');
const latest=[];
function bridge(){
 const p=new EventEmitter();
 p.stderr=new PassThrough();p.stdout=new PassThrough();p.stdin=new PassThrough();
 p.stdin.on('data',payload=>latest.push(JSON.parse(payload)));
 return p;
}
const {run,invocation,consume,matches}=new Function('bridge','readline','stripVTControlCharacters','randomUUID','updateQuota',[
 "const sessions=new Map(),hub={clients:[]},find=a=>a,reviews={detach(){}};",
 code,
 'return {run,invocation,consume,matches}'
].join('\n'))(bridge,readline,stripVTControlCharacters,randomUUID,()=>{});
const base={host:'Local',root:'/repo',agent:'codex',account:randomUUID(),bot:randomUUID(),options:{mode:'full'}};
assert(!matches(base,{...base,account:randomUUID()}));
assert(!matches(base,{...base,host:'ssh'}));
assert(!matches(base,{...base,bot:undefined}));
assert.deepEqual(invocation({...base,host:'ssh'},'',[],true).cmd,['codex','login','--device-auth']);
for(const [agent,flag] of [['claude','bypassPermissions'],['agy','--dangerously-skip-permissions']]){
 assert(invocation({...base,agent},'prompt',[],false).cmd.includes(flag));
}
for(const host of ['Local','ssh'])for(const ref of [undefined,'resume-id'])for(const mode of ['full','edit','read']){
 const {cmd,acp}=invocation({...base,host,agent:'agy',ref,options:{mode}},'test',[],false);
 assert.equal(cmd.includes('--dangerously-skip-permissions'),mode==='full');
 assert.equal(!!acp,mode==='edit');
 assert(!cmd.includes('--sandbox'));
 if(mode==='read')assert.equal(cmd[cmd.indexOf('--mode')+1],'plan');
 if(ref&&mode!=='edit')assert.equal(cmd[cmd.indexOf('--conversation')+1],ref);
}
console.log('PASS Antigravity permission flags on Local/SSH for new and resumed sessions');
const t={tools:[],answer:''};
consume({...base,agent:'claude'},t,{type:'rate_limit_event',rate_limit_info:{utilization:0.3,rateLimitType:'five_hour'}});
assert.equal(t.quota[0].used,30);
const turns=['one','two','three'].map(id=>({id,prompt:id,answer:id+' answer',nativeTurn:id,changes:[],tools:[]}));
const s={...base,ref:'orig',turns:[...turns]};
run(s,{regenerate:'two',botContext:'context'});
assert.equal(latest[0].forkThrough,'one');
assert.equal(latest[0].profile,s.account);
assert.equal(latest[0].prompt,'[Bot context]\ncontext\n[User]\ntwo');
assert.equal(s.turns.length,2);
s.proc.emit('close',1);
assert.deepEqual(s.turns,turns);
run(s,{regenerate:'two'});
s.proc.stdout.write(JSON.stringify({message:'replacement'})+'\n');
s.proc.emit('close',0);
assert.deepEqual(s.turns.map(t=>t.answer),['one answer','replacement']);
const c={...base,agent:'claude',ref:'orig',turns:[...turns]};
run(c,{regenerate:'two'});
assert.match(latest.at(-1).input,/one answer/);
assert.doesNotMatch(latest.at(-1).input,/two answer|three answer/);
assert(!latest.at(-1).cmd.includes('--resume'));
c.proc.emit('close',1);
console.log('PASS per-profile chat isolation, provider flags, Claude limits, replacement and failure recovery');
