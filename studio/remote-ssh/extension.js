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
		if(action==='terminal'||action==='output')continue;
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

