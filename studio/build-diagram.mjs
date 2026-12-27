// The single-file distribution includes every diagram type. No CDN or extra
// dependencies are required in the deployed WebView or on the SSH host.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const version='11.17.2';
const expected='6ad2f42c3fc26bbf9e45cbb6d11898972573ea52b33a5f4ff51952899f950ffd';
const cache=path.join(import.meta.dirname,'dist','diagram-src');
const out=path.join(import.meta.dirname,'dist','out','diagram');
const tgz=path.join(cache,'mermaid-'+version+'.tgz');
fs.mkdirSync(cache,{recursive:true});
fs.mkdirSync(out,{recursive:true});
if(!fs.existsSync(tgz)){
 const response=await fetch('https://registry.npmjs.org/mermaid/-/mermaid-'+version+'.tgz');
 if(!response.ok)throw Error('Could not obtain pinned Mermaid archive');
 const archive=Buffer.from(await response.arrayBuffer());
 if(createHash('sha256').update(archive).digest('hex')!==expected)throw Error('Unexpected Mermaid archive');
 fs.writeFileSync(tgz,archive);
}
if(createHash('sha256').update(fs.readFileSync(tgz)).digest('hex')!==expected)throw Error('Unexpected cached Mermaid archive');
for(const [file,output] of [['dist/mermaid.min.js','mermaid.min.js'],['LICENSE','MERMAID-LICENSE.txt']]){
 const data=execFileSync('tar',['-xOf',tgz,'package/'+file],{maxBuffer:12*1024*1024,windowsHide:true});
 fs.writeFileSync(path.join(out,output),data);
}
for(const name of ['diagram.js','diagram.css'])fs.copyFileSync(path.join(import.meta.dirname,name),path.join(out,name));
