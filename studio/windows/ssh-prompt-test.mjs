// Windows integration test. Compile dist/win/ssh-prompt.exe first, then in PowerShell:
// npm install --prefix "$env:TEMP\agentcode-ssh-test" --ignore-scripts --no-audit --no-fund ssh2@2.0.0
// $env:NODE_PATH="$env:TEMP\agentcode-ssh-test\node_modules"
// node windows/ssh-prompt-test.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

assert.equal(process.platform,'win32');
const {Server,utils}=createRequire(import.meta.url)('ssh2');
const base=path.resolve(import.meta.dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agentcode ssh test '));
const file=name=>path.join(dir,name);
const config=file('config'),known=file('known_hosts');
const host='fixture-askpass',password='  α #한글 テスト  ',passphrase='Test only!';
const identity=file('fixture key '+'a'.repeat(75));
const hostKey=()=>generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'});
const publicPart=pem=>utils.parseKey(pem).getPublicSSH();

async function isolatedAuth(){
 // Force both -G and real connections to use the same isolated SSH config.
 const src=fs.readFileSync(path.join(base,'ssh-auth.mjs'),'utf8');
 const isolated=src.replace("run(ssh,['-G',host]", "run(ssh,['-F',"+JSON.stringify(config)+",'-G',host]")
  .replace('spawn(ssh,[...options',"spawn(ssh,['-F',"+JSON.stringify(config)+",...options");
 assert.equal(isolated.split(JSON.stringify(config)).length,3,'Check SSH config injection before running');
 fs.writeFileSync(file('ssh-auth.mjs'),isolated);
 fs.copyFileSync(path.join(base,'dist/win/ssh-prompt.exe'),file('ssh-prompt.exe'));
 return import(pathToFileURL(file('ssh-auth.mjs')));
}

async function followUp(auth){
 assert.deepEqual(auth.authenticatedHosts(),[host]);
 const args=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',host,'follow-up'];
 const child=auth.spawnSsh(host,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:8000});
 let out='',err='';
 child.stdout.on('data',b=>out+=b);
 child.stderr.on('data',b=>err+=b);
 const [status]=await once(child,'close');
 assert.equal(status,0,err);
 assert.equal(out,'OK follow-up\n');
 auth.forgetSsh(host);
 assert.deepEqual(auth.authenticatedHosts(),[]);
}

let server;
try{
 const auth=await isolatedAuth();
 assert.ok(Buffer.byteLength(identity)>100);
 execFileSync(path.join(process.env.SystemRoot,'System32/OpenSSH/ssh-keygen.exe'),
  ['-q','-t','ed25519','-N',passphrase,'-C','fixture','-f',identity],{windowsHide:true});
 const pub=utils.parseKey(fs.readFileSync(identity+'.pub'));
 const pem=hostKey();
 const fingerprint='SHA256:'+createHash('sha256').update(publicPart(pem)).digest('base64').replace(/=+$/,'');
 let attempts=0;
 server=new Server({hostKeys:[pem]},client=>{
  client.on('error',err=>{if(err.code!=='ECONNRESET')throw err});
  client.on('authentication',ctx=>{
   if(ctx.method!=='none')attempts++;
   const accepted=ctx.username==='fixture'&&(
    ctx.method==='password'&&ctx.password===password||
    ctx.method==='publickey'&&ctx.key.data.equals(pub.getPublicSSH())&&
     (!ctx.signature||pub.verify(ctx.blob,ctx.signature)===true));
   if(accepted)ctx.accept();
   else ctx.reject(['publickey','password']);
  });
  client.on('ready',()=>client.on('session',open=>{
   open().on('exec',(accept,reject,info)=>{
    if(!['exit 0','follow-up'].includes(info.command))return reject();
    const stream=accept();
    stream.write('OK '+info.command+'\n');
    stream.exit(0);
    stream.end();
   });
  }));
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 fs.writeFileSync(config,[
  'Host '+host,'  HostName 127.0.0.1',...(process.argv.includes('--direct')?[]:['  HostKeyAlias fixture-internal']),'  User fixture','  Port '+server.address().port,
  '  UserKnownHostsFile "'+known.replaceAll('\\','/')+'"','  GlobalKnownHostsFile NUL',
  '  IdentityAgent none','  IdentityFile none','  StrictHostKeyChecking ask','  UpdateHostKeys no',''
 ].join('\n'));
 const login=(method,fields)=>auth.sshLogin({host,method,...fields},AbortSignal.timeout(15000));
 const challenge=await login('password',{password});
 assert.deepEqual(challenge,{ok:false,code:'untrusted',fingerprint});
 assert.deepEqual(await login('password',{password,trust:'wrong'}),challenge);
 assert.equal(attempts,0);
 assert.deepEqual(await login('password',{password,trust:challenge.fingerprint}),{ok:true});
 const trace=auth.sshTrace(host).attempts[0];
 assert.equal(trace.state,'ok');
 for(const stage of ['methods','password','authenticated','command','ready'])assert(trace.events.some(e=>e.stage===stage),stage);
 assert.equal(trace.events.some(e=>e.stage==='alias'),!process.argv.includes('--direct'));
 assert(![password,passphrase,identity,'fixture@','127.0.0.1',fingerprint].some(x=>JSON.stringify(trace).includes(x)));
 await followUp(auth);
 assert.deepEqual(await login('password',{password:'incorrect'}),{ok:false,code:'password'});
 assert.deepEqual(auth.authenticatedHosts(),[]);
 assert.deepEqual(await login('key',{identity:identity+'.pub',passphrase}),{ok:true});
 await followUp(auth);
 assert.deepEqual(await login('key',{identity,passphrase:'incorrect'}),{ok:false,code:'passphrase'});
 assert.deepEqual(auth.authenticatedHosts(),[]);
 const entry=fs.readFileSync(known,'utf8');
 fs.writeFileSync(known,entry.replace(publicPart(pem).toString('base64'),publicPart(hostKey()).toString('base64')));
 attempts=0;
 assert.deepEqual(await login('password',{password}),{ok:false,code:'changed'});
 assert.equal(attempts,0);
 console.log('PASS Windows OpenSSH host verification, password, encrypted key, failed logins and follow-up sessions');
}finally{
 server?.close();
 for(const name of fs.readdirSync(dir))fs.unlinkSync(file(name));
 fs.rmdirSync(dir);
}
