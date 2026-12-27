import {activityLocation,expandActions} from './activity.js';
import assert from 'node:assert/strict';

const root='/work';
const run=(command,output='')=>expandActions([{id:'a',command,output,cwd:root,type:'commandExecution',status:'completed'}],[],root)
 .map(({step,event})=>activityLocation(step,event,root)).filter(Boolean);

const suffix='vllm/v1/attention/backends/flashinfer.py';
const site='runtime/lib/python3.14/site-packages';
const file=site+'/'+suffix;
const expected=(file,start=0,end=0,column=1)=>({file,start,end,column});
assert.deepEqual(run('SITE=/work/'+site+'; sed -n "2100,2175p" "$SITE/'+suffix+'"'),[expected(file,2100,2175)]);
assert.deepEqual(run('export SITE=/work/'+site+'; grep -n -C 8 "self.page_size =" "${SITE}/'+suffix+'" | head -n 40',
 '2128-before\n2131:self.page_size = sizes\n2132-after'),[expected(file,2131)]);
assert.deepEqual(run('SITE="lib with spaces"; (SITE=other; cat "$SITE/x.py"); cat "$SITE/y.py"'),[expected('other/x.py'),expected('lib with spaces/y.py')]);
assert.deepEqual(run('BASE=/work/src; SITE=$BASE/pkg; cd "$SITE" && cat ../foo.py'),[expected('src/foo.py')]);
assert.deepEqual(run('cat "$SITE/'+suffix+'"'),[{...expected(suffix),lookup:true}]);
assert.deepEqual(run("cat '$SITE/file.py'"),[]);
assert.deepEqual(run('cat "$SITE/../other.py"'),[]);
assert.deepEqual(run('cat /outside/x.py'),[{...expected('/outside/x.py'),outside:true}]);
assert.deepEqual(run('ssh beta "cat /work/x.py"'),[]);
assert.deepEqual(run('cat "../../other.py"'),[]);
assert.deepEqual(activityLocation({kind:'read',path:'C:\\Work\\src\\x.py:10:3'}, {},'c:/work'),expected('src/x.py',10,0,3));
assert.deepEqual(activityLocation({kind:'read',path:'file.py#L32-45'}, {},root),expected('file.py',32,45));
console.log('PASS literal shell paths, grep lines, scopes, suffixes, quoted variables, workspace boundaries and Windows paths');

assert.deepEqual(run('tail -n +21 demo.py | head -n 10'),[expected('demo.py',21,30)]);
assert.deepEqual(run("awk 'NR>=12 && NR<=19' demo.py"),[expected('demo.py',12,19)]);
assert.deepEqual(run('Get-Content demo.py | Select-Object -Skip 10 -First 7'),[expected('demo.py',11,17)]);
assert.deepEqual(run('cat demo.py','one\ntwo\nthree'),[expected('demo.py',1,3)]);
assert.deepEqual(run('head -n 100 demo.py','one\ntwo\n'),[expected('demo.py',1,2)]);
assert.deepEqual(run('cat a.py; cat b.py','one\ntwo'),[expected('a.py'),expected('b.py')]);
assert.deepEqual(run('cat a.py','old\n…\ntail'),[expected('a.py')]);
assert.deepEqual(run('tail -n 5 demo.py','one\ntwo'),[expected('demo.py')]);
console.log('PASS precise read ranges, single-file stdout, truncated and ambiguous reads');
