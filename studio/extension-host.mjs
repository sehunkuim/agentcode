import http from 'node:http';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import readline from 'node:readline';
const home=path.join(process.env.LOCALAPPDATA,'agentcode','host');
const runtime=path.join(process.env.LOCALAPPDATA,'Programs','agentcode','host');
const product=JSON.parse(fs.readFileSync(path.join(runtime,'product.json'),'utf8'));
// Match the packaged Node host's extension rules in the browser workbench.
// Keep runtime-only settings, paths and credentials out of the product payload.
const extensionProduct=Object.fromEntries([
 'extensionsGallery','extensionEnabledApiProposals','extensionsEnabledWithApiProposalVersion',
 'extensionPointExtensionKind','extensionVirtualWorkspacesSupport','extensionSyncedKeys',
 'extensionAllowedBadgeProviders','extensionAllowedBadgeProvidersRegex',
].filter(key=>Object.hasOwn(product,key)).map(key=>[key,product[key]]));
const tokenFile=path.join(home,'connection.token');
const pre=path.join(runtime,'out/vs/workbench/contrib/webview/browser/pre');
const port=4176;
const allowed=new Set(['http://127.0.0.1:4173','http://localhost:4173','http://127.0.0.1:4573']);
fs.mkdirSync(home,{recursive:true});
let child,ready=false;
const waiting=new Set();
const connectionToken=randomBytes(32).toString('hex');
const resourceKey=randomBytes(32).toString('hex');
function start(){
 fs.writeFileSync(tokenFile,connectionToken,{mode:0o600});
 child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'out','server-main.js'),
  '--host','127.0.0.1','--port','4175','--server-data-dir',home,'--extensions-dir',path.join(home,'extensions'),
  '--connection-token-file',tokenFile,'--telemetry-level','off','--disable-telemetry','--reconnection-grace-time','45'],
  {cwd:runtime,windowsHide:true,stdio:['ignore','pipe','pipe']});
 for(const pipe of [child.stdout,child.stderr])readline.createInterface({input:pipe}).on('line',line=>{
  if(!ready && /listening on .*4175\b/i.test(line)){
   ready=true;
   for(const respond of waiting)respond();
  }
  if(!line.includes(connectionToken))console.log(line);
 });
 child.on('error',error=>{console.error('Extension runtime failed to start',error.code);process.exit(1)});
 child.on('exit',code=>{console.error('Runtime closed',code);process.exit(1)});
}
http.createServer((req,res)=>{
 const host=req.headers.host;
 const url=new URL(req.url,'http://127.0.0.1');
 res.setHeader('X-Content-Type-Options','nosniff');
 if(/^([a-z0-9-]+)\.localhost:4176$/.test(host)){
  const file=url.pathname.slice(1);
  if(['index.html','service-worker.js','fake.html'].includes(file)){
   res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':'text/html');
   fs.createReadStream(path.join(pre,file)).on('error',()=>{
    if(res.headersSent)return res.destroy();
    res.writeHead(404);res.end();
   }).pipe(res);
   return;
  }
 }
 if(host==='127.0.0.1:4176'&&url.pathname==='/ready'){
  res.writeHead(ready?200:503);res.end('agentcode');return;
 }
 if(host==='127.0.0.1:4176'&&req.method==='GET'&&url.pathname==='/assets/'+resourceKey){
  if(req.headers.origin&&!allowed.has(req.headers.origin)){res.writeHead(403);res.end();return;}
  if(req.headers.origin)res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
  const source=new URL('http://127.0.0.1:4175/vscode-remote-resource');
  source.searchParams.set('path',url.searchParams.get('path')||'');
  source.searchParams.set('tkn',connectionToken);
  http.get(source,up=>{
   res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
   res.setHeader('Cache-Control','private, no-cache');
   res.setHeader('Content-Type',up.headers['content-type']||'application/octet-stream');
   res.writeHead(up.statusCode);up.pipe(res);
  }).on('error',()=>{res.writeHead(502);res.end()});
  return;
 }
 if(host==='127.0.0.1:4176'&&url.pathname==='/session'&&req.method==='POST'&&allowed.has(req.headers.origin)){
  res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json');
  // The launcher starts the workbench and Node host concurrently. Returning
  // 503 here during startup leaves the entire window in web-only mode.
  let timer;
  const cancel=()=>{clearTimeout(timer);waiting.delete(respond)};
  const respond=()=>{
   cancel();
   if(res.destroyed)return;
   if(!ready){res.writeHead(503);res.end('{}');return;}
   res.end(JSON.stringify({connectionToken,resourceKey,remoteAuthority:'127.0.0.1:4175',
    webviewEndpoint:'http://{{uuid}}.localhost:4176/',product:extensionProduct}));
  };
  if(ready)return respond();
  waiting.add(respond);
  res.once('close',cancel);
  timer=setTimeout(respond,3000);
  return;
 }
 res.writeHead(403);res.end();
}).listen(port,'127.0.0.1',start);

