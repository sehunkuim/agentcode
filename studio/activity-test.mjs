import {describe} from './activity.js';
import assert from 'node:assert/strict';
const shell=command=>describe({type:'Bash',command});
for(const [cmd,kind] of [
 ["bash -lc 'cat hello.py'",'read'],['ls -la app','list'],['rg TODO src','search'],
 ['npm run test','test'],['python3 hello.py','run'],['echo test > out.txt','edit'],
 ['echo "a > b"','run'],['cat a && python3 b','run'],['sed -i s/a/b/ test.py','edit']
])assert.equal(shell(cmd).kind,kind,cmd);
const read=shell("cd src && nl -ba 'a b.py' | sed -n '5,23p'");
assert.deepEqual([read.kind,read.path,read.start,read.end,read.cwd],['read','a b.py',5,23,'src']);
console.log('PASS Bash classification, quoting, ranges and fallback');
import {previews} from './activity.js';
const edits=[1,2,3,4].map(id=>({id,type:'Edit',file_path:'/home/demo/example.py',patch:'-a\n+b',status:'completed'}));
const files=previews({activities:[...edits,{...edits[0],status:'failed'}],changes:[]},'/home/demo');
assert.equal(files.size,1);
assert.equal(files.get('example.py').length,4);
console.log('PASS edits grouped by file, excluding failed actions');
import {expandActions} from './activity.js';
const rowsFor=(command,opts={},changes=[])=>expandActions([{id:'test',type:'commandExecution',cwd:'/work',status:'completed',command,...opts}],changes,'/work').map(r=>r.step);
const chain="/bin/bash -lc \"sed -i -e '/\"'^ROOT$/{N;d;}'\"' check_version.py && \"'! grep -n ROOT check_version.py && python3 check_version.py && (cd /tmp && python3 /work/check_version.py)'";
const patch=[{file:'check_version.py',patch:'-old\n+new'}];
const result=rowsFor(chain,{},patch);
assert.deepEqual(result.map(s=>s.kind),['edit','search','run','run']);
assert.equal(result[0].path,'check_version.py');
assert.equal(result[1].target,'ROOT');
assert.equal(result[3].cwd,'/tmp');
assert.deepEqual(rowsFor(chain,{status:'failed',exit:1},patch).map(s=>s.kind),['run','edit']);
assert.deepEqual(rowsFor(chain,{status:'inProgress'}).map(s=>s.kind),['edit']);
assert.deepEqual(rowsFor('cat "a && b.py" c.py').map(s=>s.path),['a && b.py','c.py']);
assert.deepEqual(rowsFor('cat a || cat b').map(s=>s.kind),['run']);
assert.deepEqual(rowsFor('python3 script.py',{},patch).map(s=>s.kind),['run','edit']);
console.log('PASS compound commands and checkpoint fallback');
const recipe="/bin/bash -lc \"cd DemoApp; ssh orion 'cd runs/sft && python3 -' <<'PY' > data/meta/previous.sha256\nimport json,hashlib\nfor f in ('train.jsonl','valid.json'):\n for l in open(f): print(l)\nPY\nwc -l data/meta/previous.sha256; du -sh data; tail download.log; ls -lh sft*/model.safetensors; .venv/bin/python - <<'PY'\nfrom pathlib import Path\nPath('test.json').read_text()\nPath('unreached.py').write_text('x')\nPY\"";
const original={id:'ssh',type:'commandExecution',command:recipe,cwd:'/work',status:'failed',exit:1,output:'50208 data/meta/previous.sha256'};
const changed=[{file:'DemoApp/data/meta/previous.sha256',patch:''}];
const expanded=expandActions([original],changed,'/work');
assert.deepEqual(expanded.filter(r=>r.step.remoteHost).map(r=>[r.step.remoteHost,r.step.kind,r.step.path,r.step.cwd]),[
 ['orion','read','train.jsonl','runs/sft'],['orion','read','valid.json','runs/sft']]);
assert.deepEqual(expanded.filter(r=>r.step.kind==='edit').map(r=>[r.step.path,r.step.cwd,r.event.status]),[['data/meta/previous.sha256','/work/DemoApp','completed']]);
assert.equal(expanded.filter(r=>r.event.status==='failed').length,1);
assert.equal(expanded.filter(r=>r.event.output).length,1);
assert.equal(expanded.at(-1).event.command,recipe);
assert.deepEqual(expandActions([original],[],'/work').filter(r=>r.step.kind==='edit').map(r=>[r.step.path,r.event.status]),[['data/meta/previous.sha256','unknown']]);
for(const output of ['','50208 data/meta/previous.sha256.bak','bad data/meta/previous.sha256'])
 assert(!expandActions([{...original,output}],[],'/work').some(r=>r.step.kind==='edit'));
assert(!expandActions([{...original,command:recipe.replace('wc -l','wc -c')}],[],'/work').some(r=>r.step.kind==='edit'));
assert.equal(expandActions([{...original,status:'declined'}],[],'/work').length,1);
assert.deepEqual(rowsFor("cat input.txt >> 'out log.txt'").map(s=>[s.kind,s.path]),[['read','input.txt'],['edit','out log.txt']]);
assert.deepEqual(rowsFor("python - <<'PY'\nprint(\"open('fake', 'w')\")\n# open('comment', 'w')\nwith open('ok.txt',mode='w') as out: pass\nPath('hello.py').read_text()\nPY").map(s=>[s.kind,s.path]),[['edit','ok.txt'],['read','hello.py']]);
assert.deepEqual(rowsFor('rg function | head',{actions:[{type:'search',query:'function',path:'src'}]}).map(s=>s.kind),['search']);
const events=[{id:'patches',type:'fileChange',status:'completed',files:['first.py','second.py'],filePatches:[
 {path:'first.py',patch:'-a\n+b'},{path:'second.py',patch:'-x\n+y'}]}];
assert.deepEqual(expandActions(events,[],'/work').map(r=>[r.step.path,r.event.patch]),[['first.py','-a\n+b'],['second.py','-x\n+y']]);
assert.deepEqual([...previews({activities:events,changes:[{file:'first.py',patch:'+b'}]},'/work').keys()],['second.py']);
assert.equal(expandActions([{...events[0],filePatches:undefined}],[],'/work').length,2);
console.log('PASS SSH heredocs, output redirects, failed chains, explicit metadata and multi-file previews');
const emptyChanges=['src/convert.py','other/convert.py','src/main.ts','src/unrelated.sh','events.jsonl','debug.log'].map(file=>({file,patch:''}));
const fallback=(cmd,status='failed')=>rowsFor(cmd,{status},emptyChanges).filter(s=>s.kind==='edit').map(s=>s.path);
assert.deepEqual(fallback('python src/convert.py main.ts events.jsonl debug.log'),['src/convert.py','src/main.ts']);
assert.deepEqual(fallback('python convert.py unrelated.sh.old'),[]);
assert.deepEqual(fallback('python src/convert.py','declined'),[]);
console.log('PASS specifically referenced source checkpoints without patches');
const script="/bin/bash -lc \"cd DemoApp; cat > verify.py <<'PY'\nimport sys\nprint(\"literal\")\n# cat > fake.py\nPY\"";
const ignore="cd DemoApp; du -sh data/raw | grep part; cat > .gitignore <<'EOF'\nlogs/\n*.csv\nEOF";
for(const line of [script,script.slice(0,-8),ignore,ignore.slice(0,-6)]){
 const steps=rowsFor(line,{actions:[{type:'unknown'}]});
 assert.deepEqual(steps.filter(s=>s.kind==='edit').map(s=>[s.path,s.cwd]),[[line.startsWith('/')?'verify.py':'.gitignore','/work/DemoApp']]);
 assert(!rowsFor(line,{status:'failed'}).some(s=>s.kind==='edit'));
}
assert.deepEqual(rowsFor(ignore).map(s=>s.kind),['list','edit']);
assert.deepEqual(rowsFor('wc -l data/train | sort; rg KEY src | head; .venv/bin/python train.py').map(s=>s.kind),['read','search','run']);
console.log('PASS truncated Codex wrappers, piped commands and heredoc output targets');

import {activityLocation} from './activity.js';
const links=command=>expandActions([{id:'p',type:'Bash',command,cwd:'/work',status:'completed'}],[],'/work')
 .map(({step,event})=>activityLocation(step,event,'/work')?.file).filter(Boolean);
assert.deepEqual(links('cd project; cat run/{files,hashes.tmp}'),['project/run/files','project/run/hashes.tmp']);
assert.deepEqual(links('bash -lc "ls -lh data/{blocks,blocks2,v3}/{recipe,pairs}.json"'),[
 'data/blocks/recipe.json','data/blocks/pairs.json','data/blocks2/recipe.json','data/blocks2/pairs.json','data/v3/recipe.json','data/v3/pairs.json']);
assert.deepEqual(links("cat 'report{old,new}.txt'"),['report{old,new}.txt']);
assert.deepEqual(links("sh -c 'cat data/{a,b}.txt'"),[]);
assert.deepEqual(links('cat data/{a,b}.txt > data/{out,log}'),['data/a.txt','data/b.txt']);
for(const command of ['ls -la data/*tmp','wc -l run/hash*','cat data/[123].json','cat data/file?.tmp','cat data/{1..10000}.txt','ls a/{a,b,c,d,e,f}/{1,2,3,4,5,6}']){
 const row=rowsFor(command);
 assert.deepEqual(links(command),[],command);
 assert.equal(row.length,1,command);
 assert.equal(row[0].kind,'search',command);
 assert.equal(row[0].raw,command);
}
assert.deepEqual(links('cd data*; cat x.txt'),[]);
assert.deepEqual(links('cat src/input.py|head -n 3 > summary.txt'),['src/input.py','summary.txt']);
const head=rowsFor('cat src/input.py|head -n 3')[0];
assert.deepEqual([head.kind,head.path,head.start,head.end],['read','src/input.py',1,3]);
assert.deepEqual(links("cat 'a|b.txt'|head -c 10"),['a|b.txt']);
assert.deepEqual(links('cat src/input.py|grep x|head -n 3'),['src/input.py']);
assert.equal(rowsFor('cat src/input.py|grep x|head -n 3')[0].start,undefined);
assert.deepEqual(links('cat src/input.py 2>/dev/null|head'),['src/input.py']);
assert.deepEqual(rowsFor('cat src/*.py',{actions:[{type:'read',path:'src/a.py',start:8,end:15}]})[0],
 {kind:'read',path:'src/a.py',cwd:'/work',start:8,end:15});
const numbered=rowsFor("nl -ba 'a b.py'|sed -n '5,23p'")[0];
assert.deepEqual([numbered.path,numbered.start,numbered.end],['a b.py',5,23]);
const remotePipe="ssh demo 'cd src; cat data/v3/recipe.json|head -n 9'";
assert.deepEqual(links(remotePipe),[]);
const nested=rowsFor(remotePipe)[0];
assert.deepEqual([nested.kind,nested.remoteHost,nested.cwd,nested.path,nested.start,nested.end],['read','demo','src','data/v3/recipe.json',1,9]);
assert.deepEqual(links("cat 'a && b.py' | sed -n '2,6p'"),['a && b.py']);
assert.deepEqual(links("cat script.py|head -n 1; wc -l *.tmp; ls {one,two}.txt"),['script.py','one.txt','two.txt']);
const combined='cat src/input.py|head -n 5 > out.txt';
const raw=expandActions([{id:'p',type:'commandExecution',command:combined,status:'completed',output:'text'}],[],'/work');
assert.equal(raw.at(-1).event.fullCommand,combined);
assert.equal(raw.at(-1).event.output,'text');
console.log('PASS bounded Bash paths, pattern labels, pipes, redirects and remote scopes');

const polling='cd tools; for i in $(seq 1 10); do tmux has-session -t upload && sleep 2; done';
assert.equal(rowsFor(polling,{status:'inProgress'})[0].target,'tmux · upload 세션 확인');
assert.match(rowsFor('cd data; for x in a b; do test -f "$x" && echo found; done')[0].target,/for x/);
