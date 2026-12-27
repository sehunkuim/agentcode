import path from 'node:path';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const root=path.resolve(import.meta.dirname,'..');
const data=path.join(process.env.LOCALAPPDATA,'agentcode','host');
const run=(exe,...args)=>execFileSync(exe,args,{stdio:'inherit',windowsHide:true});
for(const id of ['ms-python.python','ms-python.debugpy','ms-toolsai.jupyter','ms-toolsai.jupyter-renderers']){
 run(path.join(root,'host/node.exe'),path.join(root,'host/out/server-main.js'),'--server-data-dir',data,'--extensions-dir',path.join(data,'extensions'),'--telemetry-level','off','--install-extension',id,'--do-not-include-pack-dependencies');
}
const env=path.join(data,'python'),python=path.join(env,'Scripts/python.exe');
if(!fs.existsSync(python))run('python.exe','-m','venv',env);
run(python,'-m','pip','install','ipykernel==7.4.0');
run(python,'-m','ipykernel','install','--user','--name','agentcode-local','--display-name','agentcode (Python)');
console.log('Jupyter setup complete.');

