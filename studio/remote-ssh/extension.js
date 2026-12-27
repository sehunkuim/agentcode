const vscode = require('vscode');

// Keep the same QuickPick open across edits so the filter and focus survive.
async function chooseHost(run, action, title) {
	const restoring = action === 'restore';
	function options(targets) {
		const items = targets.filter(t => t.removed === restoring).map(t => ({
			label: '$(server) ' + t.host,
			description: t.active ? 'Connected' : '',
			detail: t.root || (restoring ? 'Restore to sidebar' : 'Open the home folder'),
			host: t.host
		}));
		if (action === 'connect') {
			if (targets.some(t => !t.removed)) items.unshift({ label:'$(key) 비밀번호 또는 키로 연결…', action:'login' });
			items.push({ label: '$(settings-gear) Open SSH Configuration File...', action: 'config' });
			if (targets.some(t => t.removed)) items.push({label: '$(history) Restore Host...', action: 'restore'});
		}
		return items;
	}
	const items = options(await run('list'));
	if (!items.length) {
		await vscode.window.showInformationMessage(restoring ? 'No removed SSH hosts.' : 'No SSH hosts. Use Remote-SSH: Open SSH Configuration File.');
		return;
	}
	const picker = vscode.window.createQuickPick();
	// A late terminal/workspace trust prompt can briefly take focus.
	picker.ignoreFocusOut = true;
	picker.title = title;
	picker.placeholder = 'Search SSH hosts and folders';
	picker.matchOnDetail = picker.matchOnDescription = true;
	picker.items = items;
	let closed = false, reading = false;
	const timer = setInterval(async () => {
		if (reading) return;
		reading = true;
		try {
			const next = options(await run('list'));
			if (closed || JSON.stringify(next) === JSON.stringify(picker.items)) return;
			const selected = picker.activeItems[0];
			const keep = selected && next.find(item => item.label === selected.label);
			picker.items = next;
			if (keep) picker.activeItems = [keep];
		} catch { /* Retry if the config is temporarily locked while saving. */ }
		finally { reading = false; }
	}, 1500);
	try {
		return await new Promise(resolve => {
			picker.onDidAccept(() => { if (picker.selectedItems.length) resolve(picker.selectedItems[0]); });
			picker.onDidHide(() => resolve(undefined));
			picker.show();
		});
	} finally {
		closed = true;
		clearInterval(timer);
		picker.dispose();
	}
}

exports.activate = function(context) {
	const run = (action, host) => vscode.commands.executeCommand('studio.ssh', action, host);
	sshNotebooks(context,run);
	if(vscode.workspace.workspaceFolders?.[0]?.uri.scheme==='studio'){
		const output=vscode.window.createOutputChannel('Remote - SSH');
		const problems=vscode.languages.createDiagnosticCollection('agentcode-python');
		context.subscriptions.push(output,problems);
		const log=text=>output.appendLine(new Date().toLocaleTimeString()+'  '+text);
		const ready=run('workspace');
		context.subscriptions.push(vscode.commands.registerCommand('agentcode.ssh.output',()=>output.show(true)));
		ready.then(w=>log('Connected · '+w.host+' / '+w.root),e=>log(e.message));
		const pending = new Map();
		function cancel(doc) {
			clearTimeout(pending.get(doc));
			pending.delete(doc);
		}
		function isPython(doc) {
			return doc.uri.scheme === 'studio' && /\.py[iw]?$/i.test(doc.uri.path);
		}
		async function check(doc){
			cancel(doc);
			if (doc.isClosed || !isPython(doc)) return;
			const source = doc.getText();
			if (source.length > 500000) return problems.delete(doc.uri);
			const version=doc.version;
			try{
				const issue=await run('syntax',source);
				if(doc.isClosed||doc.version!==version)return;
				if(!issue)return problems.delete(doc.uri);
				const line = Math.min(issue.line, doc.lineCount - 1);
				// Python reports Unicode code points, VS Code uses UTF-16 offsets.
				const column = Array.from(doc.lineAt(line).text).slice(0, issue.column).join('').length;
				const start=new vscode.Position(line,column);
				const d=new vscode.Diagnostic(new vscode.Range(start,start.translate(0,1)),issue.message,vscode.DiagnosticSeverity.Error);
				d.source='Python';
				problems.set(doc.uri,[d]);
			}catch(e){
				if (doc.isClosed || doc.version !== version) return;
				problems.delete(doc.uri);
				log('Python · '+e.message);
			}
		}
		context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(check),vscode.workspace.onDidSaveTextDocument(check),
			vscode.workspace.onDidChangeTextDocument(({document, contentChanges})=>{
				if (!contentChanges.length || !isPython(document)) return;
				cancel(document);
				pending.set(document, setTimeout(() => check(document), 650));
			}),
			vscode.workspace.onDidCloseTextDocument(doc=>{
				cancel(doc);
				problems.delete(doc.uri);
			}),
			{ dispose() { for (const doc of pending.keys()) cancel(doc); } });
		for(const doc of vscode.workspace.textDocuments)check(doc);
		const factory={
			async provideTerminalProfile(install){
				const w=await ready;
				const command=install==='codex'?'curl -fsSL https://chatgpt.com/codex/install.sh | sh':
					install==='claude'?'curl -fsSL https://claude.ai/install.sh | bash':
					install==='agy'?'curl -fsSL https://antigravity.google/cli/install.sh | bash':null;
				const write=new vscode.EventEmitter(),exit=new vscode.EventEmitter();
				let ws,id,closed=false,size,retry=false;
				const post=data=>{if(ws?.readyState===1)ws.send(JSON.stringify(data));};
				const detach=()=>{
					if(id){run('closeTerminal',id).catch(()=>{});id=null;}
					if(ws){ws.onclose=null;ws.close();ws=null;}
				};
				const close=()=>{closed=true;detach();};
				const failed=reason=>{
					if(closed)return;
					detach();
					log('SSH · '+reason);
					retry=true;
					write.fire('\r\n\x1b[33mSSH · '+w.host+' · '+String(reason).replace(/[\x00-\x1f]/g,' ')+'\x1b[0m\r\nEnter 키로 다시 연결 · Ctrl+C로 닫기\r\n');
				};
				const resize=dim=>{
					if(!dim)return;
					size={cols:dim.columns,rows:dim.rows};
					post(size);
				};
				const pty={
					onDidWrite:write.event,onDidClose:exit.event,
					async open(dim){
						try{
							retry=false;
							resize(dim);
							write.fire('SSH · '+w.host+'  '+w.root.replace(/[\x00-\x1f]/g,' ')+'\r\n');
							const launch=await run('terminal',size);
							id=launch.id;
							if(closed)return close();
							log('Terminal · '+w.host+' / '+w.root);
							ws=new WebSocket(launch.url);
							ws.onopen=()=>{
								post(size||{cols:100,rows:28});
								// No line terminator. The user reviews the command and presses Enter.
								if(command)post({input:command});
							};
							ws.onmessage=e=>write.fire(e.data);
							ws.onclose=e=>{
								if(closed)return;
								log('Terminal closed · '+(e.reason||e.code));
								if(e.reason==='Exit 0'){close();exit.fire(0);}
								else failed(e.reason||'Disconnected ('+e.code+')');
							};
							ws.onerror=()=>write.fire('\r\nTerminal connection failed.\r\n');
						}catch(e){
							failed(e.message);
						}
					},
					close,handleInput:input=>{
						if(!retry)return post({input});
						if(input==='\r')pty.open(size?{columns:size.cols,rows:size.rows}:undefined);
						if(input==='\x03'){close();exit.fire(0);}
					},setDimensions:resize
				};
				return new vscode.TerminalProfile({name:'SSH · '+w.host,pty});
			}
		};
		context.subscriptions.push(vscode.window.registerTerminalProfileProvider('agentcode.ssh.shell',factory));
		context.subscriptions.push(vscode.commands.registerCommand('agentcode.ssh.terminal',async install=>{
			const profile=await factory.provideTerminalProfile(install);
			const startup=install==='startup';
			const existing=startup&&vscode.window.terminals.find(t=>t.name===profile.options.name);
			(existing||vscode.window.createTerminal(profile.options)).show(startup);
		}));
	}else{
		context.subscriptions.push(vscode.commands.registerCommand('agentcode.ssh.terminal',()=>vscode.window.createTerminal().show()));
	}
	for (const {command, title, category} of context.extension.packageJSON.contributes.commands) {
		const action = command.split('.').pop();
		if(action==='terminal'||action==='output'||action==='installKernel')continue;
		context.subscriptions.push(vscode.commands.registerCommand(command, async () => {
			if (['config','disconnect','refresh'].includes(action)) return run(action);
			const pick = await chooseHost(run, action, category + ': ' + title);
			if (!pick) return;
			if(pick.action==='login'){
				const target=await chooseHost(run,'login','SSH 인증 · 서버 선택');
				if(target?.host)return run('login',target.host);
				return;
			}
			if (pick.action === 'restore') return vscode.commands.executeCommand('agentcode.ssh.restore');
			return run(pick.action || action, pick.host);
		}));
	}
};


function sshNotebooks(context,run){
 const live=new Map(),controllers=new Map(),enc=new TextEncoder();
 const subs=context.subscriptions;
 let loading;
 function close(doc){
  const session=live.get(doc);
  if(!session)return;
  live.delete(doc);
  session.ws.close();
 }
 function output(kind,b){
  const Item=vscode.NotebookCellOutputItem;
  if(kind==='stream')return b.name==='stderr'?Item.stderr(b.text):Item.stdout(b.text);
  if(kind==='error'){
   const e=new Error(b.evalue);
   e.name=b.ename;e.stack=b.traceback.join('\n');
   return Item.error(e);
  }
  const items=[];
  for(const [mime,value] of Object.entries(b.data||{})){
   const text=typeof value==='string'?value:JSON.stringify(value);
   const bytes=/^(image\/(png|jpeg|gif)|application\/pdf)$/.test(mime)?
    Uint8Array.from(atob(text),c=>c.charCodeAt(0)):enc.encode(text);
   items.push(new Item(bytes,mime));
  }
  return items;
 }
 function request(w,config){
  return new Promise((resolve,reject)=>{
   const ws=new WebSocket(w.url);
   const timer=setTimeout(()=>ws.close(),config.setup?180000:30000);
   ws.onopen=()=>ws.send(JSON.stringify({host:w.host,root:w.root,directory:'',...config}));
   ws.onmessage=e=>{
    const data=JSON.parse(e.data);
    if(data.error&&!data.setup)reject(Error(data.error));else resolve(data);
    ws.close();
   };
   ws.onclose=()=>{clearTimeout(timer);reject(Error('SSH Jupyter 연결 실패 · '+w.host))};
  });
 }
 function connect(w,doc,kernel){
  const relative=vscode.workspace.asRelativePath(doc.uri,false).replace(/\\/g,'/');
  const directory=relative.includes('/')?relative.slice(0,relative.lastIndexOf('/')):'';
  let resolve,reject,cell;
  const ws=new WebSocket(w.url);
  const ready=new Promise((ok,fail)=>{resolve=ok;reject=fail});
  const timer=setTimeout(()=>ws.close(),60000);
  ready.catch(()=>{});
  const session={kernel,ws,tail:Promise.resolve(),ready,execute(ex,code){
   return new Promise((ok,fail)=>{
    cell={ex,ok,fail};
    ws.send(JSON.stringify({code}));
   });
  }};
  live.set(doc,session);
  ws.onopen=()=>ws.send(JSON.stringify({host:w.host,root:w.root,directory,kernel}));
  const fail=error=>{
   clearTimeout(timer);
   if(live.get(doc)===session)live.delete(doc);
   reject(error);cell?.fail(error);cell=null;
  };
  ws.onclose=()=>fail(Error('SSH 커널 연결 종료 · '+w.host));
  ws.onmessage=e=>{
   try{
    const m=JSON.parse(e.data);
    if(m.error)throw Error(m.error);
    if(m.ready){clearTimeout(timer);resolve();return}
    if(!cell)return;
    const {ex}=cell;
    if(m.done!==undefined){cell.ok(m.done);cell=null;return}
    const b=m.body;
    if(m.kind==='execute_input'){ex.executionOrder=b.execution_count;return}
    if(m.kind==='clear_output'){ex.clearOutput();return}
    const items=output(m.kind,b);
    ex.appendOutput(new vscode.NotebookCellOutput(Array.isArray(items)?items:[items],b.metadata));
   }catch(err){fail(err);ws.close()}
  };
  return session;
 }
 function register(w,k){
  if(controllers.has(k.id))return;
  const ctl=vscode.notebooks.createNotebookController('ssh-'+encodeURIComponent(w.host)+'-'+encodeURIComponent(k.id),'jupyter-notebook','SSH · '+w.host+' · '+k.label);
  controllers.set(k.id,ctl);subs.push(ctl);
  ctl.description=k.python;
  ctl.detail=w.host+' · '+k.id+' · '+k.python;
  ctl.supportedLanguages=['python'];ctl.supportsExecutionOrder=true;
  ctl.interruptHandler=doc=>{
   const s=live.get(doc);
   if(s?.ws.readyState===1)s.ws.send(JSON.stringify({interrupt:true}));
  };
  subs.push(ctl.onDidChangeSelectedNotebooks(({notebook,selected})=>{
   if(!selected&&live.get(notebook)?.kernel===k.id)close(notebook);
  }));
  ctl.executeHandler=async(cells,doc)=>{
   if(!vscode.workspace.isTrusted){
    vscode.window.showWarningMessage('SSH에서 셀을 실행하려면 먼저 작업 폴더를 신뢰하세요.');
    return;
   }
   if(!vscode.workspace.getWorkspaceFolder(doc.uri))return vscode.window.showErrorMessage('SSH 작업 폴더 안의 노트북만 실행할 수 있습니다.');
   if(live.get(doc)?.kernel!==k.id)close(doc);
   const s=live.get(doc)||connect(w,doc,k.id);
   s.tail=s.tail.then(async()=>{
    for(const c of cells){
     if(doc.isClosed||c.kind!==vscode.NotebookCellKind.Code)continue;
     const ex=ctl.createNotebookCellExecution(c);
     ex.start(Date.now());
     let ok=false;
     try{
      await ex.clearOutput();
      await s.ready;
      ok=await s.execute(ex,c.document.getText());
     }catch(e){await ex.appendOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(e)]))}
     finally{ex.end(ok,Date.now())}
     if(!ok)break;
    }
   }).catch(e=>vscode.window.showErrorMessage(e.message));
   return s.tail;
  };
 }
 let installing;
 async function load(){
  const w=await run('notebook');
  if(!w)return;
  const result=await request(w,{});
  if(result.setup){
   if(!installing){
    const action='SSH에 설치';
    vscode.window.showWarningMessage(w.host+' · '+result.error,action).then(value=>{
     if(value===action)install();
    });
   }
   return;
  }
  for(const k of result.kernels)register(w,k);
 }
 async function setup(){
  const doc=vscode.window.activeNotebookEditor?.notebook;
  const w=await run('notebook');
  if(!w)return;
  if(!vscode.workspace.isTrusted){
   const trust='작업 폴더 신뢰 관리';
   if(await vscode.window.showWarningMessage('SSH 커널 설치에는 신뢰한 작업 폴더가 필요합니다.',trust)===trust)
    await vscode.commands.executeCommand('workbench.trust.manage');
   return;
  }
  if(!await run('installNotebook'))return;
  const kernels=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'SSH · '+w.host},async progress=>{
   progress.report({message:'Python 가상환경 준비 및 ipykernel 설치 중…'});
   const result=await request(w,{setup:true});
   if(!result.installed)throw Error('설치 결과를 확인하지 못했습니다.');
   progress.report({message:'설치된 커널 확인 중…'});
   const check=await request(w,{});
   if(!check.kernels?.length)throw Error(check.error||'설치 후 커널을 찾지 못했습니다.');
   return check.kernels;
  });
  for(const k of kernels)register(w,k);
  const item=kernels.find(k=>k.python.endsWith('/.agcode/jupyter/bin/python'))||kernels.find(k=>k.id==='python3')||kernels[0];
  const ctl=controllers.get(item.id);
  if(doc&&!doc.isClosed&&vscode.window.activeNotebookEditor?.notebook===doc){
   ctl.updateNotebookAffinity(doc,vscode.NotebookControllerAffinity.Preferred);
   const ok=await vscode.commands.executeCommand('_notebook.selectKernel',{id:ctl.id,extension:context.extension.id});
   if(ok===false)return vscode.window.showInformationMessage(w.host+' · 설치 완료. Select Kernel에서 SSH 커널을 선택하세요.');
  }
  vscode.window.showInformationMessage(w.host+' · SSH 커널 설치 완료 · '+item.python);
 }
 function install(){
  return installing??=setup().catch(e=>vscode.window.showErrorMessage('SSH 커널 설치 실패 · '+e.message)).finally(()=>{installing=null});
 }
 subs.push(vscode.commands.registerCommand('agentcode.ssh.installKernel',install));
 async function open(doc){
  if(doc.notebookType!=='jupyter-notebook')return;
  try{
   loading??=load().finally(()=>{loading=null});
   await loading;
   if(doc.isClosed)return;
   const meta=doc.metadata.metadata||doc.metadata;
   const preferred=controllers.get(meta.kernelspec?.name)||controllers.get('project-.venv')||controllers.get('project-venv')||controllers.get('agentcode-ssh')||controllers.get('python3')||controllers.values().next().value;
   preferred?.updateNotebookAffinity(doc,vscode.NotebookControllerAffinity.Preferred);
  }catch(err){vscode.window.showErrorMessage(err.message)}
 }
 subs.push(vscode.workspace.onDidOpenNotebookDocument(open),vscode.workspace.onDidCloseNotebookDocument(close),
  vscode.workspace.onDidGrantWorkspaceTrust(()=>vscode.workspace.notebookDocuments.forEach(open)),
  {dispose(){for(const doc of live.keys())close(doc)}});
 vscode.workspace.notebookDocuments.forEach(open);
}
