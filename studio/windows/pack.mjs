import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const base=path.resolve(import.meta.dirname,'..');
process.chdir(base);
const dest=path.join(process.env.LOCALAPPDATA,'Programs','agentcode');
const app=path.join(dest,'studio');
const licenses=path.join(dest,'licenses');
function copy(src,target,filter){
 fs.mkdirSync(path.dirname(target),{recursive:true});
 fs.cpSync(src,target,{recursive:true,filter});
}
for (const f of ['server.mjs','ports.mjs','addons.py','skills.py','chat.mjs','ssh-auth.mjs','backend.mjs','reviews.mjs','rpc.py','files.py','turn.py','agent-lease.py','ssh-terminal.py','ssh-notebook.py','ssh-notebook.mjs','client.js','index.html','style.css','package.json','dist/out'])
 copy(f,path.join(app,f),file=>path.resolve(file)!==path.resolve('dist/out/compat'));
for(const name of ['extension-host.mjs','ssh-runtime.mjs','ssh-runtime.py'])copy(name,path.join(app,name));
copy('windows/launch.mjs',path.join(app,'launch.mjs'));
copy('dist/win/ssh-prompt.exe',path.join(app,'ssh-prompt.exe'));
const modules=['ws','diff','node-pty','@xterm','vscode-textmate','vscode-oniguruma','@vscode/diff','@vscode/tree-sitter-wasm','@vscode/vscode-languagedetection'];
for(const name of modules){
 const dir=path.join('node_modules',name);
 copy(dir,path.join(app,dir),file=>{
  const rel=path.relative(dir,file).replaceAll('\\','/');
  if(!rel)return true;
  if(name==='node-pty' && !/^(?:package\.json|LICENSE|lib(?:\/|$)|prebuilds(?:$|\/win32-x64(?:\/|$)))/.test(rel))return false;
  return !/\.pdb$|\.map$|(?:^|\/)(?:test|tests|node_modules|\.git)(?:\/|$)/.test(rel);
 });
}
const extensions=fs.readFileSync('server.mjs','utf8').split('const extensions = [')[1].split(']')[0].matchAll(/'([\w-]+)'/g);
for(const [,name] of extensions){
 const folder=path.join('..','extensions',name);
 if(fs.existsSync(folder))copy(folder,path.join(dest,'extensions',name),file=>!['src','test','node_modules','.vscode'].includes(path.basename(file)));
}
const iframe='src/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html';
copy('dist/compatible/'+iframe,path.join(dest,iframe));
copy(process.execPath,path.join(dest,'node.exe'));
copy(path.join(path.dirname(process.execPath),'LICENSE'),path.join(licenses,'Node.txt'));
for(const f of ['LICENSE.txt','ThirdPartyNotices.txt'])copy('../'+f,path.join(licenses,f));
copy('node_modules/katex/LICENSE',path.join(licenses,'KaTeX.txt'));
if(fs.existsSync('dist/agy.exe'))copy('dist/agy.exe',path.join(app,'dist','agy.exe'));
const tools=[];
for(const exe of ['python.exe','git.exe','ssh.exe','codex.exe','claude.exe']){
 try{
  const file=execFileSync('where.exe',[exe],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim().split(/\r?\n/)[0];
  tools.push(path.dirname(file));
 }catch{}
}
fs.writeFileSync(path.join(app,'install.json'),JSON.stringify({workspace:path.resolve('..'),tools:[...new Set(tools)]},null,2));
