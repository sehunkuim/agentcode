import {build} from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
process.chdir(import.meta.dirname);
await import('./build-diagram.mjs');
const src='dist/compatible/src';
fs.mkdirSync('dist/out',{recursive:true});
for(const file of ['browser-preview.js','slash-menu.js','addon-manager.js','workspace-switch.js','bots.js','chat-layout.js','activity.js','chat-code.js','ssh-login.js','ssh-order.js']) fs.copyFileSync(file,'dist/out/'+file);
fs.cpSync('remote-ssh','dist/out/remote-ssh',{recursive:true});
fs.cpSync('document-preview','dist/out/document-preview',{recursive:true});
// Ship the terminal's optional addons alongside the workbench for both desktop and web.
for(const name of fs.readdirSync('node_modules/@xterm').filter(n=>n.startsWith('addon-'))){
 fs.mkdirSync('dist/out/xterm',{recursive:true});
 fs.copyFileSync('node_modules/@xterm/'+name+'/lib/'+name+'.mjs','dist/out/xterm/'+name+'.mjs');
}
const web='dist/out/notebook';
const runtime=path.join(process.env.LOCALAPPDATA,'Programs','agentcode','host','extensions');
const builtins=['ipynb','notebook-renderers','markdown-language-features'].map(name=>{
 const dir=path.join(runtime,name);
 const packageJSON=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
 delete packageJSON.main;
 if(name==='markdown-language-features'){
  delete packageJSON.browser;
  delete packageJSON.activationEvents;
  packageJSON.contributes={notebookRenderer:packageJSON.contributes.notebookRenderer};
 }
 const folder=name==='notebook-renderers'?'renderer-out':'notebook-out';
 fs.cpSync(path.join(dir,folder),path.join(web,name,folder),{recursive:true});
 return {extensionPath:'../out/notebook/'+name,packageJSON,packageNLS:JSON.parse(fs.readFileSync(path.join(dir,'package.nls.json'),'utf8'))};
});
fs.writeFileSync(path.join(web,'extensions.json'),JSON.stringify(builtins));
await build({
 entryPoints:{'ipynbMain.browser':'dist/compatible/extensions/ipynb/src/ipynbMain.browser.ts',
  notebookSerializerWorker:'dist/compatible/extensions/ipynb/src/notebookSerializerWorker.web.ts'},
 outdir:web+'/ipynb/dist/browser',format:'cjs',platform:'browser',bundle:true,external:['vscode'],target:'esnext',
 alias:{path:path.resolve(src,'vs/base/common/path.ts')}
});
const entryPoints = {app:'app.ts',math:'math.ts'};
for(const name of ['vs/workbench/contrib/output/common/outputLinkComputerMain','vs/workbench/services/search/worker/localFileSearchMain']){
 entryPoints[name]=src+'/'+name+'.ts';
}
for(const os of ['win','darwin','linux']){
 const name='vs/workbench/services/keybinding/browser/keyboardLayouts/layout.contribution.'+os;
 entryPoints[name]=src+'/'+name+'.ts';
}
for (const file of fs.globSync('vs/**/*WorkerMain.ts',{cwd:src})) if (!/node|electron|test/i.test(file)) entryPoints[file.replaceAll('\\','/').slice(0,-3)] = src+'/'+file;
for (const file of fs.globSync('vs/**/*.workerMain.ts',{cwd:src})) entryPoints[file.replaceAll('\\','/').slice(0,-3)] = src+'/'+file;
await build({
 entryPoints, outdir:'dist/out', format:'esm', bundle:true, target:'esnext',
 nodePaths:[path.resolve('node_modules')], tsconfigRaw:{compilerOptions:{experimentalDecorators:true,useDefineForClassFields:false}},
 loader:{'.ttf':'file','.svg':'dataurl','.png':'dataurl','.woff':'file','.woff2':'file','.wasm':'file','.gif':'dataurl'},
 plugins:[{name:'assets',setup(b){
  // Use the same preview implementation for local and SSH Simple Browser hosts.
  b.onLoad({filter:/[\\/]webview[\\/]browser[\\/]webviewElement\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='contents: this._content.html,';
   if(source.split(marker).length!==2)throw Error('Review browser webview content hook');
   const content="contents: this.extension?.id.value === 'vscode.simple-browser' ? ((globalThis as any).agentcodeBrowserContent?.(this._content.html, this) ?? this._content.html) : this._content.html,";
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,content)};
  });
  // The workbench probes a default provider before SSH extensions are ready.
  // An optional warm-up can fail. Let registration continue and keep explicit
  // account operations on the normal error path.
  b.onLoad({filter:/[\\/]accounts[\\/]browser[\\/]defaultAccount\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='void this.authenticationService.getSessions(provider.id, undefined, {}, true);';
   if(source.split(marker).length!==2)throw Error('Review default account activation');
   const warmup=marker.slice(0,-1)+'.catch(error => this.logService.debug("[DefaultAccount] Optional activation failed", error));';
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,warmup)};
  });
  // Keep VS Code's connection/replay protocol. In a managed SSH workspace only,
  // render our non-modal status instead of a workbench-wide reload dialog.
  b.onLoad({filter:/[\\/]contrib[\\/]remote[\\/]browser[\\/]remote\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='this._register(connection.onDidStateChange((e) => {';
   if(source.split(marker).length!==2)throw Error('Review remote connection status handler');
   const insert=" if ((globalThis as any).agentcodeSshConnectionState?.(e)) return;";
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,marker+insert)};
  });
  b.onLoad({filter:/[\\/]remote[\\/]common[\\/]remoteAgentConnection\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='await sleepPromise;';
   if(source.split(marker).length!==2)throw Error('Review SSH retry wait');
   const wake="if ((globalThis as any).agentcodeSshConnectionState) { const wake=()=>sleepPromise.cancel(); globalThis.addEventListener('agentcodeTunnelReady',wake); try { await sleepPromise; } finally { globalThis.removeEventListener('agentcodeTunnelReady',wake); } } else await sleepPromise;";
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,wake)};
  });
  // In virtual SSH, the remote authority belongs to the desktop extension
  // host. The SSH profile owns startup and panel visibility (bindStudioChat).
  // A restored panel can otherwise launch a second, process-backed terminal
  // before the extension has registered its profile.
  b.onLoad({filter:/terminal[\\/]browser[\\/]terminalView\.ts$/},({path:file})=>{
   let source=fs.readFileSync(file,'utf8');
   const init='private _initializeTerminal(checkRestoredTerminals: boolean) {';
   const focus='if (this._terminalGroupService.instances.length === 0 && !this._isTerminalBeingCreated) {';
   if(source.split(init).length!==2||source.split(focus).length!==2)throw Error('Review SSH terminal view lifecycle');
   source=source.replace(init,init+'\n\t\tif ((globalThis as any).agentcodeVirtualSsh) return;')
    .replace(focus,focus.replace('if (','if (!(globalThis as any).agentcodeVirtualSsh && '));
   return {loader:'ts',resolveDir:path.dirname(file),contents:source};
  });
  // A studio: SSH workspace uses the local Node host for extension management
  // only. Never register that host as a shell or wait for its PTY backend.
  b.onLoad({filter:/terminal[\\/]browser[\\/](remoteTerminalBackend|terminalInstanceService)\.ts$/},({path:file})=>{
   let source=fs.readFileSync(file,'utf8');
   const remote=file.endsWith('remoteTerminalBackend.ts');
   const marker=remote?'if (connection?.remoteAuthority) {':'async getBackend(remoteAuthority?: string): Promise<ITerminalBackend | undefined> {';
   if(!source.includes(marker))throw Error('Review virtual SSH terminal isolation: '+file);
   source=source.replace(marker,remote?'if (connection?.remoteAuthority && !(globalThis as any).agentcodeVirtualSsh) {':
     marker+' if ((globalThis as any).agentcodeVirtualSsh) return undefined;');
   if(remote)source+='\n(globalThis as any).agentcodeSupportsVirtualSshHost = true;\n';
   return {loader:'ts',resolveDir:path.dirname(file),contents:source};
  });
  // A Windows extension that assumes local filesystem paths must not receive
  // an SSH path as a Windows cwd. Respect declared virtual-workspace support.
  b.onLoad({filter:/extensionManagement[\\/]browser[\\/]extensionEnablementService\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='// Supports virtual workspace';
   if(!source.includes(marker))throw Error('Review virtual SSH extension isolation');
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,
     "if ((globalThis as any).agentcodeVirtualSsh && extension.manifest.main && !extension.manifest.browser && extension.manifest.capabilities?.virtualWorkspaces === undefined && extension.identifier.id.toLowerCase() !== 'openai.codex-audio') return true;\n"+marker)};
  });
  // While the chat editor owns input, coalesce menu notifications from
  // background extension registration. Leave command execution and all
  // non-menu emitters alone. Resume on blur or after the typing burst.
  b.onLoad({filter:/platform[\\/]actions[\\/]common[\\/]menuService\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='this._onDidChange = new DebounceEmitter({';
   if(!source.includes(marker))throw Error('Review menu notification scheduling');
   return {loader:'ts',resolveDir:path.dirname(file),contents:source.replace(marker,`
     class WorkbenchMenuEvents extends DebounceEmitter<IMenuChangeEvent> {
       private retry: ReturnType<typeof setTimeout> | undefined;
       override resume(): void {
         if (typeof window !== 'undefined' && (window.top as any)?.agentcodeTypingUntil > Date.now()) {
           this.retry=setTimeout(()=>this.resume(),120);
           return;
         }
         super.resume();
       }
       override dispose(): void {
         clearTimeout(this.retry);
         super.dispose();
       }
     }
     this._onDidChange = new WorkbenchMenuEvents({`)};
  });
  // Keep the restored phase progressing, but yield optional startup work to chat IME.
  b.onLoad({filter:/workbench[\\/]common[\\/]contributions\.ts$/},({path:file})=>{
   const source=fs.readFileSync(file,'utf8');
   const marker='const instantiateSome = (idle: IdleDeadline) => {';
   if(!source.includes(marker)||!source.includes('if (idle.timeRemaining() < 1)'))throw Error('Review workbench startup scheduling for this version.');
   const contents=source.replace(marker,marker+`
      if (phase === LifecyclePhase.Eventually && (window.top as any)?.agentcodeTypingUntil > Date.now()) {
        setTimeout(() => runWhenGlobalIdle(instantiateSome, forcedTimeout), 250);
        return;
      }
      const sliceStart = performance.now();
   `).replace('if (idle.timeRemaining() < 1)','if (idle.timeRemaining() < 1 || performance.now()-sliceStart >= 6)');
   return {contents,loader:'ts',resolveDir:path.dirname(file)};
  });
  b.onLoad({filter:/xtermAddonImporter\.ts$/},({path:file})=>({
   contents:fs.readFileSync(file,'utf8').replace(/importAMDNodeModule<[^>]+>\('@xterm\/(addon-[\w-]+)', '[^']+'\)/g,
    (_,name)=>"import('/out/xterm/"+name+".mjs')"),loader:'ts',resolveDir:path.dirname(file)
  }));
  b.onResolve({filter:/^\/out\/xterm\//},args=>({path:args.path,external:true}));
  b.onResolve({filter:/^\.\.\/src\//},args=>args.importer===path.resolve('app.ts')
   ? {path:path.resolve(src,args.path.slice(7).replace(/\.js$/,'.ts'))}:undefined);
  b.onResolve({filter:/codicon\.ttf$/},()=>({path:path.resolve('node_modules/@vscode/codicons/dist/codicon.ttf')}));
  b.onLoad({filter:/katex\.css$/},({path:file})=>({
   contents:fs.readFileSync(file,'utf8').replace(/url\([^)]+\.woff2\) format\("woff2"\), /g,''),
   loader:'css',resolveDir:path.dirname(file)
  }));
 }}],
 logLevel:'warning',logLimit:10
});

