import '/out/browser-preview.js';
import {canSuggest,byToken,visibleCommands,createCommandMenu,skillManager,skillToken} from '/out/slash-menu.js';
import {addonManager,request as addonRequest} from '/out/addon-manager.js';
import {installSshOrder} from '/out/ssh-order.js';
import {workspaceWindow} from '/out/workspace-switch.js';
import {chatCode} from '/out/chat-code.js';
import {createBotShelf} from '/out/bots.js';
import {chatLayout} from '/out/chat-layout.js';
import {timeline,transcriptRows,previews,previewCard,deniedAction,expandActions,activityLocation} from '/out/activity.js';
const peer=window.frameElement?.chatPeer;
const paneKey=peer?'secondary:':'';
let chatSession=peer?{}:sessionStorage;
if(peer)document.body.classList.add('chatOnly');
const $ = (id) => document.getElementById(id);
// Apply one scale to the outer window, including resident SSH and split panes.
if(window===window.top){
	const levels=[50,60,70,80,90,100,110,120,130,140,150,175,200];
	const key='agentcode.windowZoom';
	let percent=Number(localStorage.getItem(key)),hide;
	if(!levels.includes(percent))percent=100;
	const badge=document.createElement('output');
	badge.id='windowZoom';badge.hidden=true;badge.setAttribute('aria-live','polite');
	document.body.append(badge);
	window.studioZoom=(delta,silent=false)=>{
		if(!silent)percent=delta===0?100:levels[Math.max(0,Math.min(levels.length-1,levels.indexOf(percent)+delta))];
		if(!silent)localStorage.setItem(key,String(percent));
		if(window.agentcodeNativeZoom&&window.chrome?.webview){
			window.chrome.webview.postMessage('agentcode.zoom:'+percent);
		}else{
			document.documentElement.style.zoom=percent===100?'':String(percent/100);
			window.dispatchEvent(new Event('resize'));
		}
		if(!silent){
			badge.textContent=percent+'%';badge.hidden=false;clearTimeout(hide);
			hide=setTimeout(()=>badge.hidden=true,1050);
		}
	};
	window.studioZoom(0,true);
}
// The desktop host disables native wheel zoom. Browser builds and older
// desktop windows need the same protection, including in both chat frames.
if(!window.top.agentcodeWheelLocked)window.addEventListener('wheel',event=>{
	if((event.ctrlKey||event.metaKey)&&event.cancelable)event.preventDefault();
},{capture:true,passive:false});
window.addEventListener('keydown',e=>{
	if(e.isComposing||e.altKey||!(e.ctrlKey||e.metaKey))return;
	const key=e.key;
	const delta=['Equal','NumpadAdd'].includes(e.code)||key==='+'||key==='='?1:
		['Minus','NumpadSubtract'].includes(e.code)||key==='-'?-1:
		!e.shiftKey&&(['Digit0','Numpad0'].includes(e.code)||key==='0')?0:null;
	if(delta===null||e.target.closest?.('.diagramPanel'))return;
	e.preventDefault();e.stopImmediatePropagation();
	window.top.studioZoom?.(delta);
},true);
const noticeBox=$('notice'), closeNotice=$('dismissNotice');
let noticeTimer,noticeSelected=false;
function hideNotice(){
	clearTimeout(noticeTimer);
	noticeBox.hidden=true;
	noticeSelected=false;
}
function armNotice(){
	clearTimeout(noticeTimer);
	if(!noticeBox.hidden&&!noticeSelected&&!noticeBox.matches(':hover,:focus-within'))
		noticeTimer=setTimeout(hideNotice,6500);
}
// Keep a selected message available for Ctrl+C after the pointer leaves it.
document.addEventListener('selectionchange',()=>{
	if(noticeBox.hidden)return;
	const selection=window.getSelection();
	const held=!!selection&&!selection.isCollapsed&&selection.containsNode($('noticeText'),true);
	if(held===noticeSelected)return;
	noticeSelected=held;
	armNotice();
});
function notice(message) {
	$('restoreHiddenHost')?.remove();
	const label=$('noticeText');
	if(label.textContent!==message){
		noticeSelected=false;
		label.textContent=message;
	}
	noticeBox.hidden=false;
	armNotice();
}
// Dismissing a status should leave the user's draft selection and IME intact.
closeNotice.onmousedown=e=>e.preventDefault();
closeNotice.onclick=()=>{
	const keyboard=document.activeElement===closeNotice;
	hideNotice();
	if(keyboard&&!$('agents').hidden)$('draft').focus({preventScroll:true});
};
noticeBox.onpointerenter=closeNotice.onfocus=()=>clearTimeout(noticeTimer);
noticeBox.onpointerleave=closeNotice.onblur=armNotice;
window.addEventListener('unhandledrejection', (e) => notice(e.reason.message || e.reason));
const sshService='http://'+location.hostname+':4187';
const sshLogins=window.top.agentcodeSshLogins??=new Set();
let hostUpgrade='', initialHosts;
const upgradedHost=host=>!!(host&&(sshLogins.has(host)||(hostUpgrade&&!initialHosts.has(host))));
const serviceFor=host=>sshLogins.has(host)?sshService:upgradedHost(host)?hostUpgrade:'';
async function api(op, params = {}, base = '', signal) {
	if(!base&&upgradedHost(params.host))base=serviceFor(params.host);
	const res = await fetch(base+'/api', {
		signal,
		redirect:'error',
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ op, ...params }),
	});
	const data = await res.json();
	if (data.error) {
		const err = new Error(data.error);
		err.name =
			({
				FileNotFoundError: 'EntryNotFound',
				NotADirectoryError: 'EntryNotADirectory',
				FileExistsError: 'EntryExists',
				PermissionError: 'NoPermissions',
			}[data.code] || 'Unknown') + ' (FileSystemError)';
		throw err;
	}
	return data;
}
const { root, hosts, extensions, profileChat, sshNotebook } = await api('init');
// Only very old, still-running servers have a frozen list and no profileChat.
// Preserve their existing terminal and chat IDs until a cold start.
if(location.port==='4173'&&(profileChat===undefined||window.top.agentcodeNativeZoom||sessionStorage.sshSession)){
	const url=sshService;
	try{
		const info=await (await fetch(url+'/hosts',{signal:AbortSignal.timeout(1800)})).json();
		if(info.upgrade&&Array.isArray(info.hosts)&&info.hosts.includes('Local')){
			for(const name of info.authenticated||[])sshLogins.add(name);
			if(profileChat===undefined){
				initialHosts=new Set(hosts);
				hostUpgrade=url;
				hosts.splice(0,hosts.length,...info.hosts);
			}
		}
	}catch{ /* Existing hosts remain usable while starting the companion. */ }
}
extensions.push({ extensionPath: '../out/remote-ssh', packageJSON: await fetch('/out/remote-ssh/package.json').then(r => r.json()) });
try{
	const manifest=await fetch('/out/document-preview/package.json');
	if(manifest.ok)extensions.push({extensionPath:'../out/document-preview',packageJSON:await manifest.json()});
}catch{ /* Older installations can still open the workbench during an upgrade. */ }
$('vscode-workbench-builtin-extensions').dataset.settings = JSON.stringify(extensions);
const local = { host: 'Local', root };
// Older versions saved the bot folder as the last SSH folder. Recover the
// most recent normal folder without removing the bot or its conversation.
function isBotHome(w){
	if(!w)return false;
	try{return JSON.parse(localStorage['agentcode.bots']||'[]').some(b=>b.home&&b.host===w.host&&b.root===w.root);}
	catch{return false;}
}
const lastActiveFolder='agentcode.lastWorkspace';
function rememberWorkspace(w){
	if(!isBotHome(w))localStorage.setItem(lastActiveFolder,JSON.stringify({host:w.host,root:w.root}));
}
function startupWorkspace(){
	let saved;
	try{saved=JSON.parse(sessionStorage.workspace||localStorage.getItem(lastActiveFolder)||'null');}
	catch{return local;}
	if(!saved)return local;
	if(typeof saved.root!=='string'||!saved.root||!hosts.includes(saved.host)){
		delete sessionStorage.chatId;
		return local;
	}
	if(saved.host!=='Local'&&JSON.parse(localStorage.removedSSHHosts||'[]').includes(saved.host)){
		delete sessionStorage.workspace;
		delete sessionStorage.chatId;
		return local;
	}
	const legacy='bot:'+JSON.stringify([saved.host,saved.root]);
	if(!localStorage[legacy]&&!isBotHome(saved))return saved;
	localStorage.removeItem(legacy);
	delete sessionStorage.chatId;
	const previous=JSON.parse(localStorage.folders||'[]').find(w=>w.host===saved.host&&!isBotHome(w));
	const next=previous||(saved.host==='Local'?local:{host:saved.host,root:'~'});
	sessionStorage.workspace=JSON.stringify(next);
	return next;
}
const slot = peer?.slot || workspaceWindow(window.frameElement?.agentcodeWorkspace?.workspace||startupWorkspace());
if(slot.botId)chatSession={};
const pool = slot.controller;
let active = slot.workspace;
let hidden = !peer && !!slot.frame;
const foreground = () => pool.isActive(slot);
function syncCaption(){
	if(!foreground()||!window.top.chrome?.webview)return;
	const bar=document.querySelector('#workbench .monaco-workbench .part.titlebar');
	if(!bar)return;
	const style=getComputedStyle(bar);
	const color=value=>{
		const rgb=value.match(/\d+/g);
		return rgb&&rgb.length>=3 ? +rgb[0]|(+rgb[1]<<8)|(+rgb[2]<<16) : null;
	};
	const bg=color(style.backgroundColor),fg=color(style.color);
	if(bg!==null&&fg!==null)window.top.chrome.webview.postMessage('agentcode.caption:'+bg+':'+fg);
}
window.addEventListener('studioTheme',event=>{
	if(!peer&&foreground()&&event.detail?.id&&!event.detail.folder)pool.themeId=event.detail.id;
	requestAnimationFrame(syncCaption);
});
window.addEventListener('focus',()=>requestAnimationFrame(syncCaption));
let shelf, syncComposer;
const call = async (op, args = {}) => {
	const response = await api(op, { ...active, ...args });
	pool.online(active.host);
	return response.value;
};
let recent = JSON.parse(localStorage.folders || '[]');
const removedHosts = new Set(JSON.parse(localStorage.removedSSHHosts || '[]'));
const folderKey = host => 'lastFolder:' + host;
const lastWorkspace = host => {
	const last=localStorage.getItem(folderKey(host));
	const path=(last&&!isBotHome({host,root:last})?last:null)||recent.find(w=>w.host===host&&!isBotHome(w))?.root;
	return path ? {host, root: path} : host === 'Local' ? local : null;
};
let switchId = 0, switchRequest;
let booting=!peer&&!slot.frame, bootChoice, restore;
function selectOnStartup(host){
	bootChoice=host;
	if(restore && host!==restore.workspace.host)restore.controller.abort();
	for(const row of $('hostList').querySelectorAll('[data-host]')){
		row.dataset.active=String(row.dataset.host===host);
	}
	const label=$('workspaceStartup');
	if(label)label.textContent=host+' · 작업공간을 여는 중…';
}
function el(tag, text, parent, fn) {
	const node = (parent.ownerDocument||document).createElement(tag);
	node.textContent = text;
	parent.append(node);
	if (fn) node.onclick = fn;
	return node;
}
const button = (p, label, fn, title = label) => {
	const b = el('button', label, p, fn);
	b.title = title;
	return b;
};
const icons = {
	rename: 'M15 5l4 4M4 20l4-1L21 6a2.83 2.83 0 0 0-4-4L4 15l-1 5z',
	shield:'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6zM9 12l2 2 4-4',
	eye:'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
	unlock:'M7 10V7a5 5 0 0 1 9.8-1.4M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2zM12 14v3',
	model:'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
	effort:'M4 18v-3M9 18v-7M14 18V7M19 18V3',
	tier:'M3 17a10 10 0 1 1 18 0M12 14l5-6M10 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
	account:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1',
	trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
	chevron: 'M6 9l6 6 6-6',
	check: 'M5 12l4.5 4.5L19 7',
	copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
	undo: 'M9 5l-5 5 5 5M4 10h10a6 6 0 0 1 0 12',
	reuse: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
	folder: 'M3 5h6l2 2h10v12H3zM3 10h18',
	folderAdd: 'M3 5h6l2 2h10v12H3zM12 10v6M9 13h6',
	chats: 'M3 4h14v10H8l-5 4zM9 18h7l5 3V9',
	inbox: 'M3 13l4-9h10l4 9v6H3zM3 13h5l2 3h4l2-3h5',
	file: 'M6 3h8l4 4v14H6zM14 3v5h4',
	home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
	go: 'M4 12h16m-6-6 6 6-6 6',
	up: 'M12 20V4m-6 6 6-6 6 6',
	search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
	closeChat: 'M6 6l12 12M18 6L6 18',
	latest: 'M12 4v16M5 13l7 7 7-7',
	collapse: 'M12 6l-6 6 6 6M19 6l-6 6 6 6',
	desktop: 'M3 4h18v13H3zM12 17v3M8 20h8',
	server: 'M3 4h18v6H3zM3 14h18v6H3zM6.5 7H7M6.5 17H7',
	plus: 'M12 5v14M5 12h14',
	history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l4 2',
	more: 'M4 12h.2M12 12h.2M20 12h.2',
	send: 'M12 20V4M5 11l7-7 7 7',
	stop: 'M6 6h12v12H6z',
	queue: 'M4 6h16M4 12h8M4 18h6M17 12v8m-4-4h8',
	attach: 'M20 11L11 20a6 6 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9',
	trees:
		'M6 3v12M18 9c0 6-12 1-12 7M6 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5M18 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6',
	refresh: 'M20 4v6h-6M4 20v-6h6M20 10a8 8 0 0 0-15-2M4 14a8 8 0 0 0 15 2',
	diff: 'M4 3h16v18H4zM12 3v18M6 10h4M8 8v4M14 10h4',
	code: 'M8 6l-6 6 6 6M16 6l6 6-6 6M14 3l-4 18',
};
function icon(node, name) {
	const ns = 'http://www.w3.org/2000/svg',
		svg = node.ownerDocument.createElementNS(ns, 'svg'),
		p = node.ownerDocument.createElementNS(ns, 'path');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', name === 'more' ? '3.5' : '1.7');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	p.setAttribute('d', icons[name]);
	svg.append(p);
	node.prepend(svg);
}
const basename = (s) => s.split(/[\\/]/).filter(Boolean).pop() || '/';
const key = (w) => JSON.stringify([w.host, w.root]);
function dialog(title, owner=document) {
	const popup=owner.getElementById('popup'),content=owner.getElementById('content');
	popup.releaseHistory?.();
	delete popup.historyPane;
	owner.getElementById('heading').textContent=title;
	content.replaceChildren();
	popup.showModal();
	content.scrollTop=0;
	return content;
}
// Both chat columns share the workspace's top layer. Keep data, actions and
// the eventual selection in the initiating pane, even for a nested workspace.
const sessionDocument=peer?parent.document:document;
const sessionPopup=sessionDocument.getElementById('popup');
function sessionDialog(title){
	if(peer&&$('popup').open)$('popup').close();
	const content=dialog(title,sessionDocument);
	sessionPopup.historyPane=paneKey;
	return content;
}
function sessionElement(id){
	if(sessionPopup.open&&sessionPopup.historyPane===paneKey)return sessionDocument.getElementById(id);
}
function closeSessionDialog(){
	if(sessionPopup.historyPane===paneKey&&sessionPopup.open)sessionPopup.close();
}
function sessionAsk(title,message,action,options){
	return ask(title,message,action,{...options,owner:sessionDocument});
}
$('dismiss').onclick = () => $('popup').close();
// Keep the existing folder picker / account form alive underneath the question.
// A separate modal also lets the browser manage tab order and restore focus.
function ask(title, message, action, {scope, input, initial='', multiline=false, resetLabel, limit = 255, warning = false, owner=document} = {}) {
	if (owner.getElementById('decision')) return Promise.resolve(null);
	const box = el('dialog', '', owner.body);
	box.id = 'decision';
	box.lang = 'ko';
	box.setAttribute('aria-labelledby', 'decisionTitle');
	box.setAttribute('aria-describedby', 'decisionText');
	if (warning) {
		box.setAttribute('role', 'alertdialog');
		const mark = el('span', '!', box);
		mark.setAttribute('aria-hidden', 'true');
	}
	el('h2', title, box).id = 'decisionTitle';
	if (scope) el('code', scope, box).dir = 'auto';
	el('p', message, box).id = 'decisionText';
	const field = input && el(multiline?'textarea':'input', '', box);
	if (field) {
		field.placeholder = input;
		field.setAttribute('aria-label', input);
		field.autocomplete = 'off';
		field.spellcheck = false;
		field.maxLength = limit;
		field.value = initial;
	}
	const footer = el('footer', '', box);
	if(field&&resetLabel)button(footer,resetLabel,()=>box.close('reset')).id='decisionReset';
	const cancel = button(footer, '취소', () => box.close());
	const accept = button(footer, action, () => box.close('accept'));
	accept.id = 'decisionAccept';
	if (field) {
		field.oninput = () => { accept.disabled = !field.value.trim() || field.value.length>limit; };
		field.oninput();
	}
	(field || cancel).autofocus = true;
	return new Promise(resolve => {
		box.onclose = () => {
			box.remove();
			resolve(box.returnValue === 'reset' ? '' : box.returnValue === 'accept' ? (field ? field.value.trim() : true) : null);
		};
		box.showModal();
		if(field&&initial)field.select();
	});
}
// Run before the workbench's window shortcuts, even for a nested dialog.
window.addEventListener('keydown', event => {
	const box = $('decision');
	if (!box?.open || event.isComposing) return;
	event.stopImmediatePropagation();
	if (event.key === 'Escape') {
		event.preventDefault();
		box.close();
	} else if (event.key === 'Enter' && (event.target.tagName === 'INPUT'||event.target.tagName==='TEXTAREA'&&(event.ctrlKey||event.metaKey))) {
		event.preventDefault();
		if (!event.repeat) $('decisionAccept').click();
	}
}, true);
function cancelSwitch() {
	switchId++;
	switchRequest?.abort();
	switchRequest=undefined;
	pool.cancel();
	$('targets').removeAttribute('aria-busy');
	$('switchStatus')?.remove();
}
// OpenSSH can report a failed jump as a disconnected anonymous peer.
const sshForwardFailure=/stdio forwarding failed|administratively prohibited|channel \d+: open failed/i;
const sshProxyFailure=/\bUNKNOWN port 65535\b|during banner exchange|proxyjump|proxy command failed/i;
function sshAuthFailure(error){
	if(sshForwardFailure.test(error.message)||/host identification has changed|could not resolve hostname/i.test(error.message))return false;
	return /permission denied \(|publickey|authentication failed|host key verification failed|no supported authentication/i.test(error.message)
		||sshProxyFailure.test(error.message);
}
// Record ordinary sidebar opens too, including failures before a login dialog.
// Only stage IDs and elapsed time are shared across these workspace frames.
const sshOpens=window.top.agentcodeSshOpens??=new Map();
async function openSshFolder(host,read){
	if(host==='Local'||sshLogins.has(host))return read();
	const started=Date.now();
	const attempt={started,method:'auto',state:'pending',route:[host],events:[{stage:'opening',ms:0}]};
	sshOpens.set(host,[attempt,...(sshOpens.get(host)||[]).slice(0,3)]);
	try{
		const result=await read();
		attempt.state='ok';
		return result;
	}catch(error){
		attempt.state=[
			[/host identification has changed/i,'changed'],[/host key verification failed/i,'hostkey'],
			[sshForwardFailure,'forward'],[/could not resolve/i,'dns'],
			[/permission denied \(publickey\)/i,'publickey'],[/permission denied \(|authentication failed/i,'auth'],
			[sshProxyFailure,'proxy'],[/timed out|timeout/i,'timeout'],[/connection refused/i,'refused'],
			[/not found|no such file|not a directory/i,'folder']
		].find(([pattern])=>pattern.test(error.message))?.[1]||'network';
		throw error;
	}finally{
		attempt.events.push({stage:'folder',ms:Date.now()-started,detail:attempt.state==='ok'?undefined:'failed'});
	}
}
async function authenticateSsh(host,showTrace=false){
	if(!host||host==='Local'||!hosts.includes(host))return false;
	try{
		const {sshLogin}=await import('/out/ssh-login.js');
		const ok=await sshLogin(host,{showTrace,async request(op,args,signal){
			const response=await api(op,{...args,host},sshService,signal);
			if(op!=='sshTrace')return response;
			const automatic=(sshOpens.get(host)||[]).filter(a=>Date.now()-a.started<3600000);
			return {attempts:[...(response.attempts||[]),...automatic].sort((a,b)=>b.started-a.started).slice(0,4)};
		}});
		if(!ok)return false;
		sshLogins.add(host);
		sessionStorage.sshSession='1';
		if(host===active.host)useSshLogin();
		return true;
	}catch{
		notice('SSH 인증 창을 열 수 없습니다. AgentCode를 다시 실행하세요.');
		return false;
	}
}
async function loginAndOpen(host,showTrace=false){
	if(await authenticateSsh(host,showTrace)){
		$('popup').close();
		if(active.host===host)return notice('인증됐습니다. 다음 연결부터 사용합니다.');
		return connectHost(host);
	}
}
async function open(w, id, afterCheck, botId, historyTarget, triedLogin=false, prepared) {
	cancelSwitch();
	const request = ++switchId;
	const controller=new AbortController();
	switchRequest=controller;
	const valid = () => request === switchId && foreground();
	botId=botId||historyTarget?.row?.bot||undefined;
	const previous = pool.find(w,botId);
	const indicator = setTimeout(() => {
		if (!valid()) return;
		$('targets').setAttribute('aria-busy','true');
		const status = el('div',w.host+'  /  '+basename(w.root),document.body);
		status.id = 'switchStatus';
		status.setAttribute('role','status');
		iconAction(status,'closeChat','전환 취소',cancelSwitch);
	},150);
	try {
		let entry = previous;
		const ready = prepared || ((entry||botId)?null:await Promise.resolve(pool.warming(w)).catch(()=>null));
		// An older top-level window returns a prepared frame until it reloads.
		if(ready?.workspace&&ready.api)entry=ready;
		if(!valid())return;
		const info = entry ? entry.workspace : ready || (await openSshFolder(w.host,()=>api('info',
			{...w,capabilities:true},'',AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])))).value;
		if (!valid()) return;
		w = {host:w.host,root:typeof info === 'string' ? info : info.root};
		$('popup').close();
		entry ||= await pool.prepare(w,info,id,valid,botId);
		if (!valid()) return;
		if (afterCheck && !(await pool.canForget(active.host))) throw Error('저장하지 않은 편집 내용이나 메시지가 있습니다.');
		if (!valid()) return;
		if(!botId){
			localStorage.setItem(folderKey(w.host), w.root);
			rememberWorkspace(w);
			recent = [w, ...JSON.parse(localStorage.folders||'[]').filter(r => key(r) !== key(w))].slice(0, 40);
			localStorage.folders = JSON.stringify(recent);
		}
		pool.show(entry,id,botId);
		if(historyTarget?.file)entry.api.openFile(historyTarget.file,historyTarget.line,historyTarget.column,historyTarget.end);
		else if(historyTarget)entry.api.openHistory(historyTarget);
		afterCheck?.();
	} catch (e) {
		if (!valid() || e.name === 'AbortError') return;
		pool.cancel();
		if(e.name==='TimeoutError')return notice(w.host+' · 폴더 연결 시간이 초과되었습니다. SSH 연결 상태를 확인하세요.');
		if(w.host!=='Local'&&sshForwardFailure.test(e.message)){
			return notice(w.host+' · 경유 서버에서 목적지로 연결하지 못했습니다. 목적지 SSH 포트와 경유 서버의 포트 전달 상태를 확인하세요.');
		}
		if(!triedLogin&&w.host!=='Local'&&sshAuthFailure(e)){
			clearTimeout(indicator);
			$('switchStatus')?.remove();
			if(await authenticateSsh(w.host,sshProxyFailure.test(e.message))&&valid())return open(w,id,afterCheck,botId,historyTarget,true);
			return;
		}
		if (!$('popup').open && (e.name.startsWith('EntryNotFound') || e.name.startsWith('EntryNotADirectory'))) {
			choose(w.host, '~');
			notice('기억한 폴더를 찾을 수 없습니다. 다른 폴더를 선택하세요.');
			return;
		}
		notice(e.message);
		if ($('folderStatus')) $('folderStatus').textContent = e.message;
		else if ($('popup').open) el('p', e.message, $('content'));
	} finally {
		clearTimeout(indicator);
		if (request === switchId) {
			switchRequest=undefined;
			$('targets').removeAttribute('aria-busy');
			$('switchStatus')?.remove();
		}
	}
}
function choose(host, initial, onPick) {
	cancelSwitch();
	const remote = host !== 'Local';
	const picker = el(
		'div',
		'',
		dialog(remote ? 'Open Folder   ·   SSH / ' + host : 'Open Folder   ·   Local'),
	);
	picker.id = 'folderPicker';
	const last = recent.filter((w) => w.host === host);
	const start = initial || (host === active.host ? active.root : lastWorkspace(host)?.root || '~');
	const toolbar = el('div', '', picker);
	toolbar.className = 'folderToolbar';
	const tool = (name, title, run) => {
		const b = button(toolbar, '', run, title);
		b.setAttribute('aria-label', title);
		icon(b, name);
		return b;
	};
	const up = tool('up', 'Parent folder', () => browse(parentPath()));
	tool('home', 'Home folder', () => browse('~'));
	const path = el('input', '', toolbar);
	path.id = 'folderPath';
	path.spellcheck = false;
	path.setAttribute('aria-label', 'Folder path');
	path.placeholder = remote ? '~/project' : 'C:\\Projects';
	tool('go', 'Go to folder', () => browse(path.value));
	tool('refresh', 'Refresh folder', () => browse(current || path.value));
	const crumbs = el('div', '', picker);
	crumbs.className = 'crumbs';
	const columns = el('div', '', picker);
	columns.className = 'folderColumns';
	const places = el('div', '', columns);
	places.className = 'places';
	el('strong', 'Recent', places);
	const locations = [...new Set([start, ...last.map((w) => w.root)])];
	for (const value of locations) {
		const b = button(places, value === '~' ? 'Home' : basename(value), () => browse(value), value);
		b.dataset.path = value;
		icon(b, 'folder');
	}
	const main = el('div', '', columns);
	main.className = 'folderMain';
	const filters = el('div', '', main);
	filters.className = 'folderFilter';
	const search = el('input', '', filters);
	search.type = 'search';
	search.placeholder = 'Filter by name';
	search.setAttribute('aria-label', 'Filter by name');
	const label = el('label', '', filters);
	const hidden = el('input', '', label);
	hidden.type = 'checkbox';
	label.append('Hidden');
	const list = el('div', '', main);
	list.id = 'folderEntries';
	const footer = el('div', '', picker);
	footer.className = 'folderFooter';
	const status = el('span', '', footer);
	status.id = 'folderStatus';
	status.setAttribute('role', 'status');
	if (onPick) button(footer, 'New Folder', async () => {
		if (!current) return;
		const name = await ask('새 폴더 만들기', '현재 경로에 폴더를 만듭니다.', '만들기', {scope: current, input: '폴더 이름'});
		if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..') return;
		try {
			const base = current;
			await api('mkdir',{host,root:base,path:'/'+name});
			await browse(join(base,name));
		} catch(e) {status.textContent=e.message;}
	});
	button(footer, 'Cancel', () => onPick ? onPick(null) : $('popup').close());
	const pick = button(footer, 'Open Folder', async () => {
		if (!current || pick.disabled) return;
		pick.disabled = true;
		if (onPick) onPick(current);
		else await open({ host, root: current });
		pick.disabled = false;
	});
	pick.id = 'openFolder';
	const separator = remote ? '/' : '\\';
	const join = (base, name) => base + (base.endsWith(separator) ? '' : separator) + name;
	const parentPath = () => current.slice(0, Math.max(remote ? 1 : 3, current.lastIndexOf(separator)));
	let current = '',
		entries = [],
		request = 0;
	function breadcrumbs() {
		crumbs.replaceChildren();
		const parts = current.split(separator);
		let value = parts.shift() + separator;
		for (const part of ['', ...parts.filter(Boolean)]) {
			if (part) {
				value = join(value, part);
				el('span', '›', crumbs);
			}
			const dest = value;
			const b = button(crumbs, part || dest, () => browse(dest), dest);
			b.disabled = dest === current;
		}
		crumbs.scrollLeft = crumbs.scrollWidth;
		for (const b of places.querySelectorAll('button')) b.dataset.current = b.dataset.path === current;
	}
	function render() {
		if (!current) return;
		const query = search.value.toLowerCase();
		const rows = entries.filter(
			([name]) => (hidden.checked || !name.startsWith('.')) && name.toLowerCase().includes(query),
		);
		const count = rows.filter(([, kind]) => kind === 2).length;
		status.textContent = count + ' folders · ' + (rows.length - count) + ' files';
		list.replaceChildren();
		list.scrollTop = 0;
		if (!rows.length) el('p', query ? 'No matches' : 'No visible items', list);
		let cursor = 0;
		function next() {
			const end = Math.min(cursor + 100, rows.length);
			for (; cursor < end; cursor++) {
				const [name, kind] = rows[cursor];
				const row =
					kind === 2 ? button(list, '', () => browse(join(current, name)), name) : el('div', '', list);
				row.className = kind === 2 ? 'folderRow' : 'fileRow';
				el('span', name, row);
				icon(row, kind === 2 ? 'folder' : 'file');
				if (kind === 2) el('i', '›', row);
			}
			if (cursor < rows.length) {
				const more = button(list, 'Show more (' + (rows.length - cursor) + ')', () => {
					more.remove();
					next();
				});
				more.className = 'moreEntries';
			}
		}
		next();
	}
	async function browse(value) {
		if (!value) return;
		const serial = ++request;
		const valid = () => serial === request && picker.isConnected && $('popup').open;
		current = '';
		entries = [];
		path.value = value;
		search.value = '';
		pick.disabled = up.disabled = search.disabled = true;
		status.textContent = remote ? 'Connecting to ' + host + '…' : 'Loading…';
		list.replaceChildren();
		crumbs.replaceChildren();
		list.setAttribute('aria-busy', 'true');
		try {
			const read=()=>api('list', { host, root: value, path: '/', preview: true });
			const result = (await (!current?openSshFolder(host,read):read())).value;
			if (!valid()) return;
			// Older running SSH workers return a plain list without the resolved path.
			const legacy = Array.isArray(result);
			const resolved = legacy ? (await api('info', { host, root: value })).value : result.root;
			const items = legacy ? result : result.entries;
			if (!valid()) return;
			const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
			entries = items.sort(([a, x], [b, y]) => y - x || collator.compare(a, b));
			current = path.value = resolved;
			up.disabled = parentPath() === current;
			search.disabled = pick.disabled = false;
			breadcrumbs();
			render();
		} catch (e) {
			if (!valid()) return;
			status.textContent = 'Cannot open folder';
			el('p', e.message, list).className = 'folderError';
			if(remote)button(list,'비밀번호 또는 키로 연결…',async()=>{
				if(await authenticateSsh(host)&&valid())browse(value);
			});
			button(list, 'Retry', () => browse(value));
			button(list, 'Open home directory', () => browse('~'));
		} finally {
			if (valid()) list.setAttribute('aria-busy', 'false');
		}
	}
	search.oninput = hidden.onchange = render;
	path.oninput = () => {
		request++;
		list.setAttribute('aria-busy', 'false');
		pick.disabled = !current || path.value !== current;
		if (!current) status.textContent = 'Press Enter to preview';
	};
	path.onkeydown = (e) => {
		if (!e.isComposing && e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
			e.preventDefault();
			browse(path.value);
		}
	};
	picker.onkeydown = (e) => {
		if (e.altKey && e.key === 'ArrowUp' && !up.disabled) {
			e.preventDefault();
			up.click();
		}
		if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
			e.preventDefault();
			pick.click();
		}
		if (!['ArrowUp', 'ArrowDown'].includes(e.key) || e.altKey || e.target === path) return;
		const buttons = [...list.querySelectorAll('button')];
		const index = buttons.indexOf(document.activeElement);
		if (index < 0 && e.target !== search) return;
		e.preventDefault();
		buttons[Math.max(0, Math.min(buttons.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
	};
	browse(start);
	path.focus();
	path.select();
}
function setTargetsCollapsed(collapsed) {
	$('targets').classList.toggle('compact', collapsed);
	const toggle = $('toggleTargets');
	toggle.title = collapsed ? 'SSH 서버 이름 표시' : 'SSH 서버 이름 숨기기';
	toggle.setAttribute('aria-label', toggle.title);
	toggle.setAttribute('aria-expanded', String(!collapsed));
}
setTargetsCollapsed(localStorage.compactTargets === 'true');
$('toggleTargets').onclick = () => {
	const compact = !$('targets').classList.contains('compact');
	localStorage.compactTargets = String(compact);
	setTargetsCollapsed(compact);
	window.dispatchEvent(new Event('resize'));
};
function syncRemovedHosts(){
	removedHosts.clear();
	for(const name of JSON.parse(localStorage.removedSSHHosts||'[]'))if(name!=='Local')removedHosts.add(name);
}
function setHostHidden(host,hidden){
	syncRemovedHosts();
	if(hidden)removedHosts.add(host);else removedHosts.delete(host);
	localStorage.removedSSHHosts=JSON.stringify([...removedHosts]);
	renderTargets();
	shelf?.render();
}
function restoreHost(host){
	setHostHidden(host,false);
	notice(host+' 서버를 복원했습니다.');
}
function showHiddenHost(host){
	notice(host+' · 사이드바에서 숨겼습니다.');
	const undo=button(noticeBox,'실행 취소',()=>restoreHost(host));
	undo.id='restoreHiddenHost';
	closeNotice.before(undo);
}
function sidebarHosts(){
	// A workspace may outlive a rename or deletion in ~/.ssh/config.
	const open=pool.openHosts?.()||recent.filter(w=>pool.workspaces(w.host).some(e=>e.slept)).map(w=>w.host);
	return [...new Set([...hosts,active.host,...open])];
}
window.addEventListener('storage',event=>{
	if(event.key!=='removedSSHHosts'&&event.key!==null)return;
	syncRemovedHosts();
	renderTargets();
	shelf?.render();
});
function connectHost(host) {
	cancelSwitch();
	const reply=pool.unread(host).find(r=>!r.entry.botId);
	if(reply){
		if(reply.entry!==slot)awaitReply();
		else reply.reveal();
		async function awaitReply(){
			await open(reply.entry.workspace);
			if(pool.isActive(reply.entry))reply.reveal();
		}
		return;
	}
	const last = lastWorkspace(host) || pool.workspaces(host).find(w=>!w.botId)?.workspace || {host, root:'~'};
	if (!slot.botId && key(last) === key(active)) {
		$('popup').close();
		if (!pool.resident(host)) {
			return call('stat', {path:'/'}).then(() => notice(host + '  ·  ' + active.root), e => notice(e.message));
		}
		notice(host + '  ·  ' + active.root);
		return;
	}
	return open(last);
}
async function removeHost(host) {
	if (!host || host === 'Local') return;
	cancelSwitch();
	$('popup').close();
	// Hiding an icon is reversible even with a dirty editor or busy terminal.
	// Closing a workspace still has a separate, guarded action.
	setHostHidden(host,true);
	if (host===active.host&&!slot.botId) await open(lastWorkspace('Local'));
	if(removedHosts.has(host)){
		if(pool.isActive(slot))showHiddenHost(host);
		else pool.showHiddenHost?.(host);
	}
}
const sshExtensionsKey = host => 'agentcode.sshExtensions:'+host;
async function requestSshRuntime(host, timeout) {
	const response = await fetch('http://127.0.0.1:'+(upgradedHost(host)?4188:4182)+'/session', {method:'POST', body:host, signal:AbortSignal.timeout(timeout)});
	const data = await response.json();
	if (!response.ok || !/^127\.0\.0\.1:\d+$/.test(data.remoteAuthority) || !data.connectionToken || !data.resourceKey)
		throw Error(data.error || 'SSH 확장 호스트에 연결하지 못했습니다.');
	return {remoteAuthority:data.remoteAuthority,connectionToken:data.connectionToken,resourceKey:data.resourceKey,sshHost:host,generation:data.generation||0,reused:data.reused};
}
async function toggleSshExtensions(host) {
	const key = sshExtensionsKey(host);
	if(localStorage.getItem(key)==='1'){
		localStorage.removeItem(key);
		$('popup').close();
	}else{
		if(!await ask('SSH 확장을 사용할까요?', 'Linux x64 또는 ARM64 서버의 ~/.agentcode/extension-host에 VSCodium을 설치합니다. 이 서버에서 데스크톱 확장과 터미널을 실행합니다.', '설치 및 연결', {scope:host}))return;
		notice(host+' · SSH 확장 호스트 준비 중입니다. 처음에는 몇 분 걸릴 수 있습니다.');
		try {await requestSshRuntime(host,245000);}
		catch(error){return notice(host+' · '+(error instanceof TypeError?'AgentCode를 다시 시작한 후 SSH 연결을 확인하세요.':error.message));}
		localStorage.setItem(key,'1');
	}
	notice(host+' · 설정을 저장했습니다. 열려 있는 작업 폴더는 저장 후 닫았다가 다시 여세요.');
}
function hostMenu(host) {
	cancelSwitch();
	const menu = el('div', '', dialog(host === 'Local' ? 'Local folders' : 'SSH  ·  ' + host));
	menu.id = 'hostMenu';
	const last = lastWorkspace(host);
	if (last) {
		el('small', last.root, menu);
		if (active.host !== host) icon(button(menu, 'Connect to Last Folder', () => connectHost(host)), 'go');
	}
	icon(button(menu, 'Open Folder...', () => choose(host)), 'folder');
	for(const entry of pool.workspaces(host)){
		const row=el('div','',menu);
		row.className='residentWorkspace';
		const title=entry.workspace.root;
		button(row,(entry===slot?'✓  ':'')+(entry.botId?'Bot · ':'')+title,()=>open(entry.workspace,null,null,entry.botId),title);
		if(entry.frame)button(row,'×',async()=>{
			if(await entry.api.protectedState())return notice('저장하지 않은 파일 또는 채팅이 있습니다.');
			if (!await ask('작업공간을 닫을까요?', '이 작업공간에서 실행 중인 터미널도 종료됩니다.', '작업공간 닫기', {scope: title, warning: true})) return;
			if (await entry.api?.protectedState()) return notice('저장하지 않은 파일 또는 채팅이 있습니다.');
			if(entry===slot)await open(host === 'Local' ? pool.homeWorkspace() : lastWorkspace('Local'),null,()=>pool.close(entry));
			else {pool.close(entry);$('popup').close();renderTargets();}
		},'Close workspace');
	}
	if (host === 'Local') return;
	button(menu, '비밀번호 또는 키로 연결…',()=>loginAndOpen(host));
	button(menu,'SSH 연결 기록…',()=>loginAndOpen(host,true));
	if(sshLogins.has(host))button(menu,'저장된 SSH 인증 해제',async()=>{
		await api('sshForget',{host},sshService);
		sshLogins.delete(host);
		$('popup').close();
		notice('메모리에서 인증 정보를 지웠습니다. 이미 연결된 작업은 유지됩니다.');
	});
	button(menu, localStorage.getItem(sshExtensionsKey(host))==='1'?'SSH 확장 사용 중 · 끄기':'SSH 확장 사용…',()=>toggleSshExtensions(host));
	if (host === active.host) icon(button(menu, 'Return to Local', () => connectHost('Local')), 'desktop');
	const remove = button(menu, 'Remove Host from Sidebar', () => removeHost(host));
	remove.id = 'removeHost';
	icon(remove, 'trash');
	menu.querySelector('button').focus();
}
const terminals=new Map();
// Keep older, still-running terminals on their original service until the next clean start.
const shellBridge=()=>upgradedHost(active.host)?serviceFor(active.host):profileChat===undefined && location.port==='4173' ? 'http://'+location.hostname+':4178' : '';
function closeTerminal(id){
	const owner=terminals.get(id);
	if(terminals.delete(id))return api('close',{id},owner);
}
// Only the visible workbench polls. Reuse the init operation so older running
// servers can serve the same request until their next restart.
let readingHosts;
function syncSshHosts() {
	if (!readingHosts) readingHosts = api('init', { hostsOnly:true }, hostUpgrade, AbortSignal.timeout(5000)).then(next => {
		if (hosts.length === next.hosts.length && hosts.every((h,i) => h === next.hosts[i])) return;
		hosts.splice(0, hosts.length, ...next.hosts);
		renderTargets();
	}).finally(() => { readingHosts = undefined; });
	return readingHosts;
}
async function sshAction(action, host) {
	if(action==='workspace')return {...active};
	if(action==='installNotebook'){
		if(active.host==='Local')return false;
		return !!await ask('SSH Python 커널 설치', '서버의 ~/.agcode/jupyter 전용 환경에 ipykernel을 설치합니다. 기존 프로젝트 환경은 변경하지 않습니다.', '설치', {scope:active.host+' · '+active.root});
	}
	if(action==='notebook'){
		if(active.host==='Local')return;
		const endpoint=sshNotebook?(upgradedHost(active.host)?serviceFor(active.host):location.origin):'http://127.0.0.1:4192';
		return {...active,url:endpoint.replace(/^http/,'ws')+'/notebook'};
	}
	if(action==='foreground')return foreground();
	if(action==='syntax')return (await api('syntax',{...active,text:host},shellBridge())).value;
	if(action==='terminal'){
		const owner=shellBridge();
		const meta=await api('launch',{...active,agent:'shell',cols:host?.cols||100,rows:host?.rows||28},owner);
		terminals.set(meta.id,owner);
		return {id:meta.id,url:(owner||location.origin).replace(/^http/,'ws')+'/pty/'+meta.id};
	}
	if(action==='closeTerminal')return closeTerminal(host);
	if (action === 'list') {
		await syncSshHosts();
		return sidebarHosts().filter(h => h !== 'Local').map(h => ({
			host: h, active: active.host === h, removed: removedHosts.has(h), root: lastWorkspace(h)?.root
		}));
	}
	if (action === 'disconnect') return connectHost('Local');
	if (action === 'refresh') {
		await syncSshHosts();
		notice('SSH  ·  ' + (hosts.length - 1) + ' hosts');
		return;
	}
	if (action === 'config') {
		try {
			const info = await call('info', {root:'~'});
			const home = typeof info === 'string' ? info : info.root;
			if (!home) throw Error('홈 디렉터리를 확인할 수 없습니다.');
			const config = URI.file(home.replace(/[\\/]+$/, '') + '/.ssh/config')
				.with({scheme:native ? 'vscode-remote' : 'ssh-config', authority:auth});
			if (!native) sshConfigResource = config;
			return await execute('studio.openConfig', config);
		} catch (error) { notice(active.host + ' · SSH 설정을 열 수 없습니다. ' + error.message); }
	}
	if (!host || host==='Local') return;
	if (action==='remove') return removeHost(host);
	if (action==='restore'&&removedHosts.has(host)) return restoreHost(host);
	if (!hosts.includes(host)&&!pool.workspaces(host).length) return;
	if (action === 'login') return loginAndOpen(host);
	if (action === 'connect') return connectHost(host);
	if (action === 'folder') return choose(host);
}
function syncResident() {
	for(const bot of $('botList')?.querySelectorAll('[data-bot]')||[]){
		bot.dataset.unread=String(hosts.some(h=>pool.unread(h).some(r=>r.entry.botId===bot.dataset.bot)));
	}
	for (const button of $('hostList').querySelectorAll('[data-host]')) {
		button.dataset.resident = String(pool.resident(button.dataset.host));
		// A newly opened frame can have a parent from before the desktop update.
		const running=pool.runningAgents?.(button.dataset.host)||[];
		button.dataset.running=String(running.length>0);
		const progress=running.length ? ['작업 중 '+running.length+'개 · '+[...new Set(running)].join(', ')] : [];
		const replies=pool.unread(button.dataset.host).filter(r=>!r.entry.botId);
		button.dataset.unread=String(replies.length>0);
		button.title=[button.dataset.baseTitle,...progress,...replies.slice(0,4).map(r=>
			'새 답변 · '+r.provider+' · '+r.entry.workspace.root+' · '+new Date(r.time).toLocaleTimeString())].join('\n');
		button.setAttribute('aria-label',button.title);
	}
}
function renderTargets() {
	const list = $('hostList');
	list.replaceChildren();
	const plus = button(list, '', () => execute('agentcode.ssh.connect'), 'Remote-SSH: Connect to Host...');
	plus.disabled=booting;
	plus.setAttribute('aria-label', plus.title);
	icon(plus, 'plus');
	for (const host of sidebarHosts()) {
		if (removedHosts.has(host)) continue;
		const title = host === 'Local' ? 'Local folders' : 'SSH  ·  ' + host + '\n' + (lastWorkspace(host)?.root || 'Open Folder...') +
			(hosts.includes(host) ? '\nRight-click for options' : '\nSSH 설정에서 제거됨 · 열린 작업공간');
		const b = button(list, '', e => {
			if(booting)return selectOnStartup(host);
			if (e.shiftKey || (host === 'Local' && active.host === host && !slot.botId)) choose(host);
			else connectHost(host);
		}, title);
		b.dataset.host = host;
		b.dataset.baseTitle=title;
		b.dataset.active = !slot.botId && host === active.host;
		b.dataset.resident = String(pool.resident(host));
		b.dataset.kind = host === 'Local' ? 'desktop' : 'server';
		icon(b, b.dataset.kind);
		el('span', host, b);
		b.setAttribute('aria-label', title);
		if (!slot.botId && host === active.host) b.setAttribute('aria-current', 'location');
		b.oncontextmenu = e => {
			e.preventDefault();
			if(!booting)hostMenu(host);
		};
	}
	syncResident();
}
$('place').textContent = active.host + '  /  ' + basename(active.root);
$('place').title = active.root;
let reviewWrite=false;
const restoringSSH=booting&&active.host!=='Local';
installSshOrder($('hostList'));
if(booting){
	// The rail only needs the host list, not a running extension host or SSH worker.
	icon($('toggleTargets'),'collapse');
	renderTargets();
}
if(restoringSSH){
	const workspace=active,controller=new AbortController();
	const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]);
	const panel=el('div',workspace.host+' · SSH 연결 중…',$('editorColumn'));
	panel.id='workspaceStartup';
	panel.setAttribute('role','status');
	// Don't let an unbound composer collect a draft for the wrong workspace.
	$('agents').inert=true;
	const chatId=!chatSession.scopedChats?chatSession.chatId:undefined;
	const result=openSshFolder(workspace.host,()=>api('info',{...workspace,capabilities:true},'',signal))
		.then(({value})=>({info:value}),error=>({error}));
	restore={workspace,controller,result,chatId};
	// Fast hosts can use the main window directly. A slow connection continues
	// independently while the local editor starts. A native SSH extension host
	// can also stall, so restore it in its own workspace frame.
	let timer;
	const fast=localStorage.getItem(sshExtensionsKey(workspace.host))!=='1'&&await Promise.race([
		result,new Promise(resolve=>{timer=setTimeout(resolve,350);})
	]);
	clearTimeout(timer);
	if(fast?.info&&!controller.signal.aborted){
		slot.info=fast.info;
		restore=undefined;
	}else{
		if(!isBotHome(workspace))localStorage.setItem(folderKey(workspace.host),workspace.root);
		active=slot.workspace=local;
		delete sessionStorage.workspace;
		delete chatSession.chatId;
		$('place').textContent=local.host+'  /  '+basename(local.root);
		$('place').title=local.root;
		panel.textContent=(bootChoice||'Local')+' · 작업공간을 여는 중…';
		renderTargets();
	}
}
try {
	const info = peer ? {reviewWrite:peer.reviewWrite} : slot.info ||
		(await api('info',{...active,capabilities:true},'',AbortSignal.timeout(3000))).value;
	reviewWrite = !!info.reviewWrite;
	if (!peer && !slot.frame && !removedHosts.has(active.host)) {
		if(active.root==='~'&&info.root){
			active=slot.workspace={host:active.host,root:info.root};
			sessionStorage.workspace=JSON.stringify(active);
			$('place').textContent=active.host+'  /  '+basename(active.root);
			$('place').title=active.root;
		}
		if(!restore){
			localStorage.setItem(folderKey(active.host),active.root);
			if(!slot.botId)rememberWorkspace(active);
		}
	}
} catch (e) {
	if(slot.frame){slot.fail(e.message);throw e;}
	notice(e.message);
	if(active.host!=='Local'||active.root!==local.root){
		active=slot.workspace=local;
		delete sessionStorage.workspace;
		delete chatSession.chatId;
		$('place').textContent=local.host+'  /  '+basename(local.root);
		$('place').title=local.root;
		reviewWrite=!!(await api('info',{...local,capabilities:true},'',AbortSignal.timeout(2500)).catch(()=>null))?.value?.reviewWrite;
	}
}
let runtime = peer?.runtime || {};
if(!peer)try {
	const res = await fetch('http://127.0.0.1:4176/session', { method: 'POST', signal: AbortSignal.timeout(5500) });
	if (!res.ok) throw Error('Extension host unavailable');
	runtime = await res.json();
} catch {
	notice('Extension host unavailable. Restart agentcode to enable desktop extensions and Jupyter.');
}
const sshNativeRequested = active.host!=='Local' && localStorage.getItem(sshExtensionsKey(active.host))==='1';
if(!peer && sshNativeRequested){
	try{
		runtime={...runtime,...await requestSshRuntime(active.host,30000)};

	}catch(error){notice('기본 SSH 모드로 연결합니다. '+error.message);}
}
const native = Boolean(runtime.remoteAuthority) && (runtime.sshHost ? runtime.sshHost===active.host : active.host==='Local');
if(active.host!=='Local'){
	const ssh=extensions.find(e=>e.packageJSON.name==='remote-ssh')?.packageJSON;
	if(ssh){
		ssh.enabledApiProposals=['notebookKernelSource'];
		const command='agentcode.ssh.installKernel';
		ssh.contributes.commands.push({command,title:'Install Python Kernel on SSH…',category:'Remote-SSH'});
		ssh.contributes.menus={...ssh.contributes.menus,
			'notebook/kernelSource':[{command,when:'notebookType == jupyter-notebook'}],
			'notebook/toolbar':[{command,group:'kernel',when:'notebookType == jupyter-notebook && notebookKernelCount == 0'}]};
	}
}
if(native){
	const ssh=extensions.find(e=>e.packageJSON.name==='remote-ssh')?.packageJSON;
	if(ssh){
		delete ssh.contributes.terminal;
		ssh.activationEvents=runtime.sshHost?['onNotebook:jupyter-notebook']:[];
		ssh.contributes.commands=ssh.contributes.commands.filter(c=>c.command!=='agentcode.ssh.terminal');
		$('vscode-workbench-builtin-extensions').dataset.settings=JSON.stringify(extensions);
	}
}
// Keep the native VS Code reconnection token and let its existing protocol
// resume both management and extension sockets as soon as forwarding returns.
function watchSshRuntime(){
	const strip=el('div','',$('agents'));
	strip.className='connectionHint';
	strip.hidden=true;
	$('agents').querySelector('header').after(strip);
	const status=el('span','',strip);
	status.setAttribute('role','status');
	let ended=false,stopped=false,checking=false,lost=false,hidden=false,timer,generation=runtime.generation;
	const retry=button(strip,'지금 재시도',()=>check(true));
	const dismiss=button(strip,'×',()=>{hidden=true;strip.hidden=true;},'연결 안내 닫기');
	dismiss.setAttribute('aria-label',dismiss.title);
	function render(){
		strip.hidden=hidden||(!lost&&!ended);
		retry.hidden=ended;
		retry.disabled=checking;
		status.textContent=ended?'SSH 세션이 만료되었습니다. 작업을 저장하고 폴더를 다시 여세요.':
			active.host+' · SSH 재연결 중';
	}
	function finish(){
		if(ended)return;
		ended=true;
		hidden=false;
		clearTimeout(timer);
		render();
	}
	function schedule(ms){
		clearTimeout(timer);
		if(!ended&&!stopped)timer=setTimeout(check,ms);
	}
	async function check(force=false){
		if(checking||ended||stopped)return;
		checking=true;render();
		try{
			const fresh=await requestSshRuntime(active.host,18000);
			if(stopped||ended)return;
			if(fresh.connectionToken!==runtime.connectionToken||fresh.remoteAuthority!==runtime.remoteAuthority||
				(fresh.generation!==generation&&fresh.reused===false))return finish();
			if(force||generation!==fresh.generation){
				generation=fresh.generation;
				window.dispatchEvent(new Event('agentcodeTunnelReady'));
			}
		}catch{ /* An offline interval does not invalidate the editor or discard drafts. */ }
		finally{checking=false;render();schedule(lost?3000:25000);}
	}
	// PersistentConnectionEventType in the bundled VS Code version.
	window.agentcodeSshConnectionState=e=>{
		if(e.type===3)finish();
		else if(e.type===4){lost=false;hidden=false;schedule(25000);}
		else if(!lost){lost=true;hidden=false;schedule(400);}
		render();
		return true;
	};
	const online=()=>check(true);
	window.addEventListener('online',online);
	schedule(25000);
	return ()=>{
		stopped=true;
		clearTimeout(timer);
		window.removeEventListener('online',online);
		delete window.agentcodeSshConnectionState;
	};
}
const releaseTunnel=!peer&&native&&runtime.sshHost?watchSshRuntime():undefined;
if(releaseTunnel)window.addEventListener('pagehide',releaseTunnel,{once:true});
if (!native) {
	const notebooks = await fetch('/out/notebook/extensions.json').then(r => r.json());
	$('vscode-workbench-builtin-extensions').dataset.settings = JSON.stringify([...extensions, ...notebooks]);
}
if(!peer){
	try {
		await import('/out/app.js');
	} catch(error) {
		// A failed module fetch stays cached for the lifetime of this frame.
		if(!(error instanceof TypeError) || !/fetch dynamically imported module/i.test(error.message))throw error;
		await import('/out/app.js?retry='+Date.now());
	}
}else Object.assign(window,{formatReply:parent.formatReply,agentIcons:parent.agentIcons});
// Keep the SSH filesystem and PTY on the selected machine. A desktop host
// can still install extensions for this device and serve virtual-aware ones.
// Gate on the bundle's shell isolation to handle older cached workbenches.
if(restoringSSH)$('workspaceStartup')?.remove();
const virtualDesktop = !native && active.host!=='Local' && !runtime.sshHost &&
	Boolean(runtime.remoteAuthority && window.agentcodeSupportsVirtualSshHost);
window.agentcodeVirtualSsh=virtualDesktop;
const desktopExtensions=native||virtualDesktop;
const {create,URI,commands}=peer?parent:window;
const folder = native ? URI.file(active.root).path.replace(/\/$/, '') : '/' + basename(active.root).replace(/[:]/g, '_');
const auth = native ? runtime.remoteAuthority :
	active.host.toLowerCase() +
	'-' +
	[...new TextEncoder().encode(key(active))]
		.reduce((h, c) => Math.imul(h ^ c, 16777619) >>> 0, 2166136261)
		.toString(36);
const uri = (path = '', scheme = 'studio') =>
	URI.from({ scheme: native && scheme === 'studio' ? 'vscode-remote' : scheme, authority: auth, path: folder + (path ? '/' + path : '') });
const rel = (u) => {
	if (u.authority !== auth || !(u.path === folder || u.path.startsWith(folder + '/')))
		throw Error('Outside workspace');
	return u.path.slice(folder.length);
};
const none = () => ({ dispose() {} });
const listeners = new Set();
// Virtual workspaces have no file watcher. Remember listed directories so a
// new entry can be reported without refreshing and revealing the active editor.
const listedChildren = peer?.listedChildren || new Map();
function agentFileChanged({file, deleted}) {
	const resource = uri(file);
	if (!native && !deleted) {
		let path = folder;
		for (const name of file.split('/')) {
			const children = listedChildren.get(path);
			path += '/' + name;
			if (children && !children.has(name)) {
				fire(uri(path.slice(folder.length + 1)), 1);
				if (path === resource.path) return;
				break;
			}
		}
	}
	fire(resource, deleted ? 2 : 0);
}
function fire(resource, type = 0) {
 if(peer)return peer.fire(resource,type);
	for (const l of listeners) l([{ resource, type }]);
}
function provider(base) {
	function writable(u){
		if(base||u.scheme!=='studio')throw Error('Read only');
		const path=rel(u);
		if(!path||path==='/')throw Error('작업 폴더 자체는 변경할 수 없습니다.');
		return path;
	}
	function changed(resource,type){
		files=null;
		fire(resource,type);
		scheduleReview();
	}
	return {
		capabilities: 2 + (active.host === 'Local' ? 0 : 1024) + (base ? 2048 : 4096), // readonly revision / writable with trash
		onDidChangeCapabilities: none,
		watch: none,
		onDidChangeFile: (fn) => {
			listeners.add(fn);
			return { dispose: () => listeners.delete(fn) };
		},
		stat: (u) =>
			base ? Promise.resolve({ type: 1, size: 0, mtime: 1, ctime: 1 }) : call('stat', { path: rel(u) }),
		readdir: async (u) => {
			const entries = await call('list', { path: rel(u) });
			if (!native && !base) {
				listedChildren.delete(u.path);
				if(listedChildren.size>=512)listedChildren.delete(listedChildren.keys().next().value);
				listedChildren.set(u.path, new Set(entries.map(([name]) => name)));
			}
			return entries;
		},
		readFile: async (u) => Uint8Array.fromBase64(await call(base ? 'base' : 'read', { path: rel(u) })),
		writeFile: async (u, data, opts) => {
			if (base) throw Error('Read only');
			// Long-lived SSH workers can still be running the previous file protocol.
			let previous;
			const saveOwner=reviewGeneration;
			if (reviewReady && !reviewWrite && data.length <= 120000 && !data.includes(0)) {
				const path = rel(u);
				try {
					const old = await call('stat', { path });
					if (old.size + data.length <= 240000) {
						const raw = Uint8Array.fromBase64(await call('read', { path }));
						if (!raw.includes(0))
							previous = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
					}
				} catch (e) {
					if (opts.create && e.name.startsWith('EntryNotFound')) previous = '';
				}
			}
			const result = await call('write', {
				review: reviewReady,
				path: rel(u),
				data: data.toBase64(),
				create: opts.create,
				overwrite: opts.overwrite,
			});
			fire(u);
			scheduleReview();
			if (result !== true) previous = result?.previous;
			if (reviewReady && saveOwner===reviewGeneration && typeof previous === 'string') {
				try {
					const after = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
					const pair = [previous, after];
					if (pair[0] !== after && new TextEncoder().encode(JSON.stringify(pair)).length < 580000)
						send({ op: 'saved', file: rel(u).slice(1), pair });
				} catch {
					/* A binary file or disconnected review service must never prevent saving. */
				}
			}
		},
		mkdir: async (u) => {
			await call('mkdir', { path: writable(u) });
			changed(u, 1);
		},
		rename: async (u, v) => {
			await call('rename', { path: writable(u), to: writable(v) });
			fire(u, 2);
			changed(v, 1);
		},
		delete: async (u, opts) => {
			// Keep even a direct delete reversible on virtual filesystems.
			const path=writable(u);
			const {receipt,location}=await call('trash',{path,recursive:!!opts?.recursive});
			changed(u, 2);
			notice(basename(path)+'을(를) 휴지통으로 옮겼습니다. ');
			const restore=button($('noticeText'),'복원',async()=>{
				restore.disabled=true;
				try{
					await call('restore',{path,receipt});
					changed(u, 1);
					notice(basename(path)+' 복원 완료');
					// Deleting the last child can collapse its parent in Explorer.
					execute('workbench.files.action.refreshFilesExplorer').then(()=>execute('revealInExplorer',u)).catch(()=>{});
				}catch(error){
					notice('복원 실패 · '+error.message+'\n보관 위치 '+location);
				}
			},'원래 위치로 복원 · '+location);
		},
	};
}
// Virtual workspaces expose only their own root. Keep this one home file
// separate so it never becomes a workspace edit or a chat review attachment.
let sshConfigResource;
function sshConfigProvider() {
	const target = {root:'~', path:'/.ssh/config'};
	const missing = error => error.name.startsWith('EntryNotFound');
	let original;
	function check(u) {
		if (!sshConfigResource || u.toString() !== sshConfigResource.toString()) throw Error('Outside SSH config');
	}
	async function read() {
		try { await call('stat', target); }
		catch (error) { if (!missing(error)) throw error; return null; }
		return call('read', target);
	}
	return {
		capabilities: 2 + 1024,
		onDidChangeCapabilities:none, watch:none, onDidChangeFile:none,
		async stat(u) {
			check(u);
			try { return await call('stat', target); }
			catch (error) {
				if (!missing(error)) throw error;
				// An empty virtual file keeps Save on this host even when a desktop
				// extension host is also connected. Opening alone creates nothing.
				return {type:1, size:0, mtime:0, ctime:0};
			}
		},
		async readFile(u) {
			check(u);
			original = await read();
			return Uint8Array.fromBase64(original ?? '');
		},
		async writeFile(u, bytes) {
			check(u);
			if (original === undefined || original !== await read())
				throw Error('SSH 설정이 외부에서 변경되었습니다. 파일을 다시 열고 변경 내용을 확인하세요.');
			if (original === null) {
				try { await call('mkdir', {root:'~', path:'/.ssh', sshConfig:true}); }
				catch (error) { if (!error.name.startsWith('EntryExists')) throw error; }
			}
			const data = bytes.toBase64();
			await call('write', {...target, data, create:original === null, overwrite:original !== null, sshConfig:true});
			original = data;
		},
	};
}
const snapshots = peer?.snapshots || new Map();
let reviewGeneration=0, legacyReviews, reviewReady = false,
	pendingReviews = [],
	autoCount;
if (native) window.addEventListener('studioSaved', ({detail: {resource, pair}}) => {
	if (!reviewReady || resource.authority !== auth || !resource.path.startsWith(folder + '/')) return;
	scheduleReview();
	if (new TextEncoder().encode(JSON.stringify(pair)).length < 580000)
		send({ op: 'saved', file: rel(resource).slice(1), pair });
});
// One loopback listener per SSH alias/port in this window, even when two
// folders on the same machine each have their own VS Code Ports view.
function portConnections(){
	const live=new Map(),valid=n=>Number.isInteger(n)&&n>0&&n<=65535;
	const storage=host=>'agentcode.forwardedPorts.v1:'+host;
	function saved(host){
		if(!host||host==='Local')return [];
		try{
			const rows=JSON.parse(localStorage.getItem(storage(host))||'[]');
			return Array.isArray(rows)?rows.filter(r=>valid(r?.port)&&valid(r.localPort)&&
				(r.protocol==='http'||r.protocol==='https')).slice(0,32):[];
		}catch{return [];}
	}
	function remember(host,port,entry){
		const rows=saved(host).filter(r=>r.port!==port);
		if(entry)rows.unshift(entry);
		try{
			if(rows.length)localStorage.setItem(storage(host),JSON.stringify(rows.slice(0,32)));
			else localStorage.removeItem(storage(host));
		}catch{ /* A full profile must not interrupt an open tunnel. */ }
	}
	function acquire(base,host,port,protocol,localPort,restoring,onClose){
		const key=JSON.stringify([host,port]);
		let link=live.get(key);
		if(!link){
			const id=crypto.randomUUID(),clients=new Set();
			const ws=new WebSocket(new URL('/ports',base.replace(/^http/,'ws')));
			let ready=false,ended=false,resolve,reject;
			const result=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
			const timer=setTimeout(()=>close('SSH 포트 전달 시간이 초과되었습니다.'),35000);
			function close(reason,forget=false){
				if(ended)return;
				ended=true;
				clearTimeout(timer);
				live.delete(key);
				if(forget&&ready)remember(host,port);
				if(ws.readyState===1)ws.send(JSON.stringify({op:'close',id}));
				ws.close();
				if(!ready)reject(Error(reason||'포트 전달이 취소되었습니다.'));
				for(const fn of clients)fn(reason);
				clients.clear();
			}
			const send=()=>ws.send(JSON.stringify({op:'forward',id,host,port,localPort,browser:protocol==='http'}));
			ws.onopen=send;
			ws.onclose=()=>close('포트 전달 연결이 종료되었습니다. Ports에서 다시 시도하세요.');
			ws.onmessage=e=>{
				const reply=JSON.parse(e.data);
				if(reply.id!==id||ended)return;
				// A cached custom port is a preference. On collision let the
				// server reserve the default or a free loopback port instead.
				if(restoring&&!ready&&localPort&&/^로컬 포트를 사용할 수 없습니다/.test(reply.error)){
					localPort=undefined;
					return send();
				}
				if(reply.error||reply.closed)return close(reply.error||'포트 전달이 종료되었습니다.');
				if(!valid(reply.localPort))return close('로컬 포트를 확인할 수 없습니다.');
				if(ready)return;
				clearTimeout(timer);
				ready=true;
				remember(host,port,{port,protocol,localPort:reply.localPort});
				resolve({localPort:reply.localPort,webPort:valid(reply.webPort)?reply.webPort:undefined});
			};
			link={clients,result,close,protocol};
			live.set(key,link);
		}
		link.clients.add(onClose);
		return {result:link.result,protocol:link.protocol,release(manual){
			link.clients.delete(onClose);
			if(manual||!link.clients.size)link.close(undefined,manual);
		}};
	}
	return {acquire,saved};
}
const sharedPorts=window.top.agentcodePortConnections??=portConnections();
function createPortProvider(){
	const tunnels=new Map(),pendingForwards=new Map(),webPorts=new Map(),restoreTargets=new Map();
	const server=active.host;
	let unloading=false,restoring=false;
	function browserUrl(url){
		if(url.protocol==='http:'&&isLoopback(url.hostname)){
			const mapped=webPorts.get(Number(url.port||80));
			if(mapped){url.hostname='127.0.0.1';url.port=String(mapped);}
		}
		return url;
	}
	function disposeAll(){
		unloading=true;
		for(const tunnel of tunnels.values())tunnel.dispose();
	}
	async function tunnelFactory({remoteAddress,localAddressPort,protocol='http'}){
		const {host,port}=remoteAddress;
		if(!isLoopback(host)||!Number.isInteger(port)||port<1||port>65535)
			throw Error('localhost와 1~65535 사이의 포트만 지원합니다.');
		if(unloading||tunnels.has(port))throw Error('이미 전달 중인 포트입니다.');
		let lease,closed=false;
		const target=restoreTargets.get(port),listeners=new Set();
		protocol=target?.protocol||(protocol==='https'?'https':'http');
		const tunnel={
			remoteAddress,protocol,privacy:'private',localAddress:'',
			onDidDispose(fn){listeners.add(fn);return {dispose:()=>listeners.delete(fn)};},
			dispose(){finish(!unloading);}
		};
		function finish(manual){
			if(closed)return;
			closed=true;
			tunnels.delete(port);
			if(tunnel.webPort)webPorts.delete(tunnel.rawPort);
			lease?.release(manual);
			for(const fn of listeners)fn();
			listeners.clear();
		}
		tunnels.set(port,tunnel);
		if(server==='Local'){
			tunnel.localAddress='127.0.0.1:'+port;
			return tunnel;
		}
		const base=profileChat===undefined&&location.port==='4173'?'http://'+location.hostname+':4193':sshLogins.has(server)?sshService:location.origin;
		const local=target?.localPort||localAddressPort;
		try{
			lease=sharedPorts.acquire(base,server,port,protocol,local&&local!==port?local:undefined,!!target,reason=>{
				finish(false);
				if(tunnel.localAddress){
					execute('studio.closedPort',host,port).catch(()=>{});
					if(reason&&foreground())notice(reason);
				}
			});
			const result=await lease.result;
			if(closed)throw Error('포트 전달이 종료되었습니다.');
			tunnel.protocol=lease.protocol;
			tunnel.rawPort=result.localPort;
			tunnel.webPort=result.webPort;
			if(result.webPort)webPorts.set(result.localPort,result.webPort);
			tunnel.localAddress='127.0.0.1:'+result.localPort;
			return tunnel;
		}catch(e){finish(false);throw e;}
	}
	function forward(port,protocol){
		const live=tunnels.get(port);
		if(live?.localAddress)return Promise.resolve(live.localAddress);
		if(!pendingForwards.has(port))pendingForwards.set(port,
			execute('studio.forwardPort',port,protocol).then(()=>{
				const address=tunnels.get(port)?.localAddress;
				if(!address)throw Error('Ports에서 포트 전달을 확인하세요.');
				return address;
			}).finally(()=>pendingForwards.delete(port)));
		return pendingForwards.get(port);
	}
	async function restore(){
		if(unloading||restoring||server==='Local'||!foreground())return;
		const queue=sharedPorts.saved(server).filter(r=>!tunnels.has(r.port)&&!pendingForwards.has(r.port));
		if(!queue.length)return;
		restoring=true;
		const failed=[];
		async function next(){
			while(queue.length&&!unloading&&foreground()){
				const {port}=queue.shift();
				const row=sharedPorts.saved(server).find(r=>r.port===port);
				if(!row||tunnels.has(port)||pendingForwards.has(port))continue;
				restoreTargets.set(port,row);
				try{await forward(port,row.protocol);}
				catch{failed.push(port);}
				finally{restoreTargets.delete(port);}
			}
		}
		try{await Promise.all([next(),next()]);}finally{restoring=false;}
		if(failed.length&&!unloading&&foreground())notice(server+' · 포트 복원 실패 '+failed.join(', ')+' · Ports에서 다시 시도하세요.');
	}
	window.addEventListener('pagehide',disposeAll,{capture:true});
	window.addEventListener('online',restore);
	return {tunnelFactory,forward,disposeAll,browserUrl,restore};
}
function isLoopback(host){
	return ['localhost','127.0.0.1','0.0.0.0','[::1]','::1','[::]','::'].includes(host.toLowerCase());
}
const studioPorts=peer?parent.studioPorts:(window.studioPorts=createPortProvider());
if(!peer)create($('workbench'), {
	resolveExternalUri:async resource=>{
		if(resource.scheme!=='http')return resource;
		const url=webUrl(resource.toString());
		if(!url)return resource;
		const before=url.href;
		studioPorts.browserUrl(url);
		return url.href===before?resource:URI.parse(url.href);
	},
	tunnelProvider:{tunnelFactory:studioPorts.tunnelFactory,features:{public:false,elevation:false,protocol:true,privacyOptions:[]}},
	webviewEndpoint: runtime.webviewEndpoint,
	...(desktopExtensions ? {
		enableWorkspaceTrust: true,
		remoteAuthority: runtime.remoteAuthority,
		connectionToken: runtime.connectionToken,
		resourceUriProvider: u => URI.parse('http://127.0.0.1:'+(runtime.sshHost?(upgradedHost(runtime.sshHost)?4188:4182):4176)+'/assets/' + runtime.resourceKey).with({query: 'path=' + u.path}),
	} : {}),
	workspaceFileSystems: new Map([
		['studio', provider(false)],
		...(!native ? [['ssh-config', sshConfigProvider()]] : []),
		['revision', provider(true)],
		[
			'snapshot',
			{
				...provider(true),
				readFile: async (u) => {
					const text = snapshots.get(u.toString());
					if (text === undefined) throw Error('Reopen the comparison from chat.');
					return new TextEncoder().encode(text);
				},
			},
		],
	]),
	workspaceProvider: {
		workspace: { folderUri: uri() },
		trusted: false,
		open: async () => {
			choose(active.host);
			return false;
		},
	},
	configurationDefaults: {
		...(!native?{'workbench.editorAssociations':{'*.ipynb':'jupyter-notebook'},
			'terminal.integrated.defaultProfile.windows':'SSH Shell',
			'terminal.integrated.enablePersistentSessions':false,
			'terminal.integrated.defaultProfile.linux':'SSH Shell',
			'terminal.integrated.defaultProfile.osx':'SSH Shell'}:{}),
		'security.workspace.trust.startupPrompt': 'once',
		'remote.autoForwardPorts':false,
		// Native restore keys include a transient remote authority and folder. Restore once per SSH alias above.
		'remote.restoreForwardedPorts':false,
		'workbench.colorTheme': 'Dark 2026',
		'workbench.iconTheme': extensions.some((e) => e.extensionPath === 'theme-symbols')
			? 'symbols'
			: 'vs-seti',
		'workbench.startupEditor': 'none',
		'workbench.secondarySideBar.defaultVisibility': 'hidden',
		'workbench.layoutControl.enabled': true,
		'chat.disableAIFeatures': true,
		'telemetry.telemetryLevel': 'off',
		'editor.minimap.enabled': false,
		// Monaco owns caret, line-number and selection geometry. Relative line
		// height tracks the user's font size and editor zoom.
		'editor.lineHeight': 1.5,
		'editor.padding.top': 6,
		'editor.padding.bottom': 6,
		'window.menuBarVisibility': 'visible',
		'workbench.tips.enabled': false,
	},
	productConfiguration: {
		builtInExtensionsEnabledWithAutoUpdates: [],
		...runtime.product,
		...(virtualDesktop?{extensionVirtualWorkspacesSupport:{
			...runtime.product?.extensionVirtualWorkspacesSupport,
			'ms-toolsai.jupyter':{override:false},
			'ms-python.python':{override:false},
			'ms-python.vscode-python-envs':{override:false}
		}}:{}), version: '1.143.1', nameShort: 'agentcode', nameLong: 'agentcode', applicationName: 'agentcode',
		// Codex bundles a desktop-only audio helper. Run its Node entry point
		// on the Windows extension host, never in the browser worker.
		...(desktopExtensions ? {extensionKind:{
			...runtime.product?.extensionKind,
			'openai.codex-audio':['workspace']
		}} : {})
	},
});
const execute = (...args) => commands.executeCommand(...args);
// The embedded workbench resolves its own bindings while it has focus.
// Route common actions there from the surrounding chat and server panels.
const shellShortcuts={
	KeyP:'workbench.action.quickOpen', 'shift.KeyP':'workbench.action.showCommands',
	KeyB:'workbench.action.toggleSidebarVisibility',KeyJ:'workbench.action.togglePanel',
	Backquote:'workbench.action.terminal.toggleTerminal','shift.Backquote':'workbench.action.terminal.new',
	'shift.KeyE':'workbench.view.explorer','shift.KeyF':'workbench.action.findInFiles',
	'shift.KeyX':'workbench.view.extensions',KeyS:'workbench.action.files.save',
	Comma:'workbench.action.openSettings',KeyN:'workbench.action.files.newUntitledFile'
};
window.addEventListener('keydown',e=>{
	if(e.isComposing||e.altKey||e.defaultPrevented||e.target.closest?.('#workbench,dialog,[popover]:popover-open'))return;
	const command=e.code==='F1'&&!e.shiftKey?'workbench.action.showCommands':
		(e.ctrlKey||e.metaKey)&&shellShortcuts[(e.shiftKey?'shift.':'')+e.code];
	if(!command)return;
	e.preventDefault();e.stopImmediatePropagation();
	if(!e.repeat)execute(command).catch(err=>notice(err.message));
},true);
if (!peer && !localStorage[key(active)]) {
	await execute('workbench.view.explorer');
	if (
		active.root === root &&
		(await call('stat', { path: '/studio/files.py' }).catch(() => null))?.type === 1
	)
		await execute('studio.openSource', uri('studio/files.py'));
	localStorage[key(active)] = 'seen';
}
let refreshTimer;
function scheduleReview(force=true) {
	clearTimeout(refreshTimer);
	if(hidden)return;
	refreshTimer = setTimeout(() => git(force), 650);
}
window.addEventListener('focus', () => {
	if (!document.hidden) scheduleReview(false);
});
let checkpoints=false;
function reviewMode(local){
	checkpoints=local;
	if(!local)lastCheckpoints=undefined;
	$('branches').hidden=$('trees').hidden=local;
	$('review').title=local?'현재 작업공간의 검토 대기 중인 변경':'Git working tree changes';
}
let lastCheckpoints;
function drawCheckpoints(){
	const list=$('changes');
	const signature=JSON.stringify(pendingReviews.map(c=>c.reviewId));
	if(lastCheckpoints===signature&&list.childElementCount&&!$('reviewPanel').classList.contains('collapsed'))return;
	lastCheckpoints=signature;
	$('review').textContent='Checkpoint';
	icon($('review'),'chevron');
	el('span',String(pendingReviews.length),$('review'));
	list.replaceChildren();
	if($('reviewPanel').classList.contains('collapsed'))return;
	if(!pendingReviews.length)el('div','현재 검토할 변경이 없습니다. 작업을 시작할 때 저장한 내용과 비교합니다.',list).className='checkpointHint';
	for(const c of pendingReviews){
		const row=el('div','',list);row.className='change-row';
		const compare=()=>send({op:'reviewPair',reviewId:c.reviewId});
		const link=button(row,c.file,()=>c.deleted?compare():openSource(c.file));
		link.disabled=c.deleted&&!c.canCompare;
		lineStats(el('span','',row),[c]);
		if(c.canCompare)iconAction(row,'diff','작업 전후 비교',compare);
		if(c.patch){
			const patch=el('pre','',list);patch.hidden=true;
			button(row,'±',()=>{
				patch.hidden=!patch.hidden;
				if(patch.hidden)patch.replaceChildren();
				else diffRows(patch,c.file,c.patch.split('\n'),c.deleted);
			},'변경 내용 펼치기');
		}
	}
}
let gitBusy = false,
	lastStatus = '';
async function git(force = false) {
	if (gitBusy) return;
	gitBusy = true;
	try {
		const data = await call('git');
		reviewMode(data.repository===false);
		if(checkpoints){lastStatus='';drawCheckpoints();return;}
		if (!force && JSON.stringify(data) === lastStatus) return;
		lastStatus = JSON.stringify(data);
		$('branches').replaceChildren();
		for (const branch of data.branches)
			$('branches').add(new Option(branch, branch, false, branch === data.branch));
		$('review').textContent = 'Git';
		icon($('review'), 'chevron');
		el('span', String(data.files.length), $('review'));
		$('changes').replaceChildren();
		if ($('reviewPanel').classList.contains('collapsed')) return;
		for (const [status, file] of data.files) {
			const u = uri(file),
				base = uri(file, 'revision');
			const line = el('div', '', $('changes'));
			line.className = 'change-row';
			button(line, status + '   ' + file, () =>
				file.endsWith('/')
					? execute('revealInExplorer', u)
					: status.includes('D')
						? execute('vscode.open', base)
						: openSource(file),
			);
			if (!/[?AD]/.test(status) && !file.endsWith('/'))
				button(
					line,
					'↔',
					() => execute('vscode.diff', base, u, file + ' · HEAD ↔ Working Tree'),
					'Compare with HEAD',
				);
			if (!file.endsWith('/')) {
				const patch = el('pre', '', $('changes'));
				patch.hidden = true;
				button(
					line,
					'±',
					async () => {
						patch.hidden = !patch.hidden;
						if (patch.hidden) return patch.replaceChildren();
						if (patch.childNodes.length) return;
						let text, lines;
						if (/[?A]/.test(status)) {
							const info = await call('stat', { path: '/' + file });
							if (info.size > 524288) {
								patch.textContent = 'Large file · open in editor';
								return;
							}
							const bytes = Uint8Array.fromBase64(await call('read', { path: '/' + file }));
							if (bytes.includes(0)) {
								patch.textContent = 'Binary file';
								return;
							}
							text = new TextDecoder().decode(bytes);
							lines = text
								.slice(0, 32000)
								.split(/\r?\n/)
								.map((row) => '+' + row);
						} else {
							text = await call('patch', { path: '/' + file });
							lines = text.split('\n').slice(4);
						}
						if (!patch.isConnected || patch.hidden || patch.childNodes.length) return;
						diffRows(patch, file, lines);
						if (!patch.childNodes.length) patch.textContent = text || 'No text changes';
					},
					'Preview changes inline',
				);
			}
			fire(u);
		}
	} catch (e) {
		lastStatus='';
		// Existing SSH workers may still report Git's exit message.
		if(/not a git repository|not a git work tree|no such file or directory.*['"]git['"]/i.test(e.message)){
			reviewMode(true);drawCheckpoints();return;
		}
		$('changes').textContent = e.message;
		$('branches').replaceChildren();
	} finally {
		gitBusy = false;
	}
}
$('trees').onclick = async () => {
	const trees = await call('trees');
	const panel = dialog('Git worktrees  /  ' + active.host);
	button(panel, '＋ New branch in a separate worktree', async () => {
		const branch = await ask('새 워크트리 만들기', '현재 커밋에서 새 브랜치를 만듭니다. 커밋하지 않은 변경 사항은 현재 폴더에 남습니다.', '만들기', {input: '브랜치 이름'});
		if (!branch) return;
		$('popup').close();
		notice('Creating worktree …');
		const root = await call('addTree', { branch });
		open({ host: active.host, root });
	});
	for (const root of trees) button(panel, root, () => open({ host: active.host, root }));
};
$('branches').onchange = async () => {
	const branch = $('branches').value;
	try {
		if (await ask('브랜치를 전환할까요?', '선택한 브랜치의 파일로 작업 폴더를 업데이트합니다.', '전환', {scope: active.host + '  /  ' + branch})) {
			await call('switch', { branch });
			await execute('workbench.files.action.refreshFilesExplorer');
		}
	} finally {
		git(true);
	}
};
$('refresh').onclick = () => {
	git(true);
	execute('workbench.files.action.refreshFilesExplorer');
};
git();
for (const id of ['history', 'more', 'attach', 'refresh', 'trees', 'closeChat', 'latest']) icon($(id), id);
icon(closeNotice,'closeChat');
icon($('toggleTargets'), 'collapse');
renderTargets();
icon($('start'), 'plus');
icon($('pendingToggle'), 'chevron');
icon($('acceptAll'), 'check');
icon($('place'), active.host === 'Local' ? 'desktop' : 'server');
icon($('contextbar'), 'file');
const agents = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };
const stream = $('messages'),
	viewport = $('stream'),
	draft = $('draft'),
	agent = $('agent');
// Reader input owns follow mode. A resize or streaming DOM replacement can
// clamp scrollTop and fire scroll events even while reading earlier answers.
let following=true, scrollFrame=0, lastScroll=0, pointerHeld=false, direction=0;
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
function follow(on){
	following=on;
	$('latest').hidden=on;
	if(scrollFrame)cancelAnimationFrame(scrollFrame);
	scrollFrame=0;
	if(on)direction=0;
}
function scrollEnd(immediate=false){
	if(!following||pointerHeld||$('agents').hidden)return;
	if(immediate||reducedMotion.matches){
		if(scrollFrame)cancelAnimationFrame(scrollFrame);
		scrollFrame=0;
		viewport.scrollTop=viewport.scrollHeight;
		lastScroll=viewport.scrollTop;
		return;
	}
	if(scrollFrame)return;
	let previous=performance.now()-12;
	function step(now){
		scrollFrame=0;
		if(!following||pointerHeld||!viewport.clientHeight)return;
		const end=viewport.scrollHeight-viewport.clientHeight;
		const y=viewport.scrollTop, gap=end-y;
		if(gap<=1)return;
		// Ease towards the live edge, not a stale target from an earlier token.
		const dt=Math.max(1,Math.min(50,now-previous));
		const move=Math.max(1,gap*(1-Math.exp(-dt/55)));
		viewport.scrollTop=gap<3?end:y+move;
		lastScroll=viewport.scrollTop;
		previous=now;
		if(end-lastScroll>1)scrollFrame=requestAnimationFrame(step);
	}
	scrollFrame=requestAnimationFrame(step);
}
function gesture(event,delta){
	if(!delta||event.defaultPrevented||viewport.scrollHeight<=viewport.clientHeight)return;
	for(let node=event.target;node&&node!==viewport;node=node.parentElement){
		if(node.scrollHeight<=node.clientHeight)continue;
		const css=getComputedStyle(node);
		if(!['auto','scroll'].includes(css.overflowY))continue;
		if(css.overscrollBehaviorY!=='auto'||(delta<0?node.scrollTop>0:node.scrollTop+node.clientHeight<node.scrollHeight-1))return;
	}
	direction=Math.sign(delta);
	if(delta<0)follow(false);
	else if(viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<=2)follow(true);
}
viewport.addEventListener('wheel',e=>{if(!e.ctrlKey)gesture(e,e.deltaY);},{passive:true});
viewport.addEventListener('keydown',e=>{
	if(e.target.closest('input,textarea,select,[contenteditable=true]')||e.isComposing)return;
	if(['ArrowUp','PageUp','Home'].includes(e.key)||e.key===' '&&e.shiftKey)gesture(e,-1);
	else if(['ArrowDown','PageDown','End',' '].includes(e.key))gesture(e,1);
});
let touchY;
viewport.addEventListener('touchstart',e=>touchY=e.touches[0].clientY,{passive:true});
viewport.addEventListener('touchmove',e=>{
	const y=e.touches[0].clientY;
	gesture(e,touchY-y);touchY=y;
},{passive:true});
viewport.addEventListener('pointerdown',()=>{pointerHeld=true;direction=0;});
function releaseReader(){
	if(!pointerHeld)return;
	pointerHeld=false;
	if(viewport.scrollTop<lastScroll-1)follow(false);
	scrollEnd();
}
for(const event of ['pointerup','pointercancel','blur'])window.addEventListener(event,releaseReader);
viewport.addEventListener('scroll',()=>{
	const y=viewport.scrollTop;
	const gap=viewport.scrollHeight-viewport.clientHeight-y;
	const up=y<lastScroll-0.5;
	if(up&&(pointerHeld||gap>2))follow(false);
	else if(!following&&gap<=2&&y>lastScroll&&(direction>=0||pointerHeld))follow(true);
	if(y<100&&up&&!following&&$('olderTurns'))$('olderTurns').click();
	else lastScroll=y;
},{passive:true});
const observer=new ResizeObserver(()=>scrollEnd());
observer.observe(stream);
observer.observe(viewport);
$('latest').onclick=()=>{
	follow(true);
	scrollEnd();
};
// Pin the visible block within the last turn when final Markdown or collapsed
// tool rows change the height above it. Ignore all turns below the viewport.
function readingAnchor(id){
	if(following)return;
	const turn=$('turn-'+id);
	if(!turn)return;
	const top=viewport.getBoundingClientRect().top;
	const bounds=turn.getBoundingClientRect();
	if(bounds.top>top)return;
	if(bounds.bottom<=top){
		// Accepting a file higher in the history must not move the visible answer.
		const y=viewport.scrollTop;
		return ()=>{
			viewport.scrollTop=y+turn.getBoundingClientRect().height-bounds.height;
			lastScroll=viewport.scrollTop;
		};
	}
	const selector='.body :is(p,li,h1,h2,h3,h4,h5,h6,pre,tr), .question, .events, .answerHeading';
	const blocks=[...turn.querySelectorAll(selector)];
	const index=blocks.findIndex(n=>n.getBoundingClientRect().bottom>top+1);
	if(index<0)return;
	const block=blocks[index],offset=block.getBoundingClientRect().top;
	const signature=n=>n.tagName+':'+n.textContent.slice(0,96);
	const key=signature(block);
	return ()=>{
		const next=[...($('turn-'+id)?.querySelectorAll(selector)||[])];
		const n=block.isConnected?block:next[index]&&signature(next[index])===key?next[index]:next.find(n=>signature(n)===key);
		if(!n)return;
		const dy=n.getBoundingClientRect().top-offset;
		if(Math.abs(dy)>.5){
			viewport.scrollTop+=dy;
			lastScroll=viewport.scrollTop;
		}
	};
}
// The two chat documents share metadata only. Conversations, searches and
// sockets stay pane-local, including while the other pane is hidden.
const paneHistory=peer?.paneHistory||{};
const layout=chatLayout({$,peer,slot,paneHistory,runtime,fire,listedChildren,snapshots,open,agent,active,reviewWrite,hide:()=>setChat(false),closeProjects:()=>$('projectPane')&&openRail(false,false),reveal:()=>setChat(true,false)});
function viewingChat(){
	return foreground()&&!document.hidden&&document.hasFocus()&&!$('agents').hidden&&(peer||!layout.solo())&&
		(!peer||(!window.frameElement.hidden&&!parent.document.getElementById('chatDock').hidden));
}
function acknowledge(){
	if(viewingChat()&&selected)pool.seen(selected);
}
function revealReply(id){
	if(peer)peer.reveal();else {layout.revealPrimary();setChat(true,false);}
	if(selected!==id){
		if(!shelf.canSwitchChat('chat'))return;
		reset();select(id);
	}
	scrollEnd(true);draft.focus({preventScroll:true});acknowledge();
}
const paneSetting=name=>'agentcode.'+JSON.stringify([name,active.host,active.root,slot.botId||'',paneKey]);
const chatVisible=()=> (localStorage.getItem(paneSetting('chatClosed'))??localStorage.chatClosed)!=='true';
const rememberProvider=()=>{if(!slot.botId&&agents[agent.value])localStorage[paneSetting('agent')]=agent.value;};
function setChat(open = $('agents').hidden, focus = true) {
	if(peer){if(!open)peer.collapse();else if(focus)draft.focus();return;}
 layout.dock.hidden=!open;
 $('agents').hidden = $('split').hidden = !open;
	// Reserve a row above the review bar. Use an editor toast only with chat closed.
	if(open&&noticeBox.parentElement!==$('agents'))$('pendingPanel').before(noticeBox);
	if(!open&&noticeBox.parentElement!==document.body)document.body.append(noticeBox);
	localStorage[paneSetting('chatClosed')] = String(!open);
	window.dispatchEvent(new Event('resize'));
	if (open) {
		requestAnimationFrame(acknowledge);
		if (focus) layout.solo()?layout.focusSecondary():draft.focus({ preventScroll: true });
		scrollEnd(true);
	} else if (focus) execute('workbench.action.focusActiveEditorGroup');
}
$('closeChat').onclick = () => {if(peer||!layout.closePrimary())setChat(false);};
const bound = !peer && window.bindStudioChat(setChat, () => choose(active.host), sshAction,!native);
window.addEventListener(
	'keydown',
	(e) => {
		if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && ['KeyI', 'KeyB'].includes(e.code)) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (!e.repeat) setChat();
		}
	},
	true,
);
setChat(chatVisible(), false);
const preferred=localStorage[paneSetting('agent')]||localStorage[paneKey+'agent'];
if(agents[preferred])agent.value=preferred;
else if(peer)agent.value=peer.agent.value==='claude'?'codex':'claude';
rememberProvider();
let loadingChat=null,restoreJob=null;
let chat,
	connected = false,
	busy = false,
	pending = false,
	store = [],
	selected = peer ? null : slot.frame ? slot.chatId : chatSession.chatId,
	conversation = [],
	uploads = [],
	ref;
function send(o){
	if(['accept','saved','reviewPair','watchReviews'].includes(o.op))o={...o,reviewSession:selected||null};
	const payload=JSON.stringify({...active,agent:agent.value,...o,...shelf.scope()});
	if(!o.historyRequest||!chat.url.endsWith(':4177/'))return chat.send(payload);
	// Older live hosts do not echo request IDs. Isolate each history reply
	// until the app starts the upgraded chat service.
	const owner=chat,ws=new WebSocket(o.op==='threads'&&hostUpgrade?hostUpgrade.replace(/^http/,'ws'):owner.url);
	const timer=setTimeout(()=>ws.close(),65000);
	let done=false;
	function finish(msg){
		if(done)return;
		done=true;
		clearTimeout(timer);
		ws.close();
		if(owner===chat&&connected)owner.onmessage({data:JSON.stringify({...msg,historyRequest:o.historyRequest})});
	}
	ws.onopen=()=>ws.send(payload);
	ws.onmessage=e=>{
		const msg=JSON.parse(e.data);
		if(msg.threads||msg.selected||msg.warning||msg.error)finish(msg);
	};
	ws.onclose=()=>finish({warning:'History disconnected'});
}
// Keep missing binaries separate from expired logins and temporary SSH errors.
const cliBanner = document.createElement('div');
cliBanner.id = 'cliInstall';
cliBanner.setAttribute('role','status');
cliBanner.hidden = true;
$('compose').before(cliBanner);
let cliStatus = {}, cliProbe;
const sshCli = () => active.host !== 'Local' && ['codex','claude','agy'].includes(agent.value);
function agyUsesSnap(){
	return cliStatus.agySnap??catalog.agySnap;
}
function agyRuntimeLabel(){
	const path=cliStatus.agyPath;
	if(cliStatus.agy===false)return 'Antigravity CLI를 찾을 수 없습니다.';
	const kind=agyUsesSnap()?'Snap':path?.endsWith('/.local/bin/agy')?'사용자 설치본':'Antigravity CLI';
	return path?kind+' · '+path:kind;
}
function agyRuntimeMenu(panel){
	const box=el('div','',panel);
	box.id='agyRuntime';
	const info=el('div','',box);
	const status=el('strong',agyRuntimeLabel(),info);
	const note=el('small','',info);
	const install=button(box,'일반 CLI 터미널에서 설치',()=>{
		$('popup').close();
		installInTerminal('agy');
	});
	const refresh=button(box,'다시 확인',()=>probe(true));
	async function probe(reload){
		refresh.disabled=true;
		const result=await checkCli();
		if(!box.isConnected||agent.value!=='agy')return;
		refresh.disabled=false;
		status.textContent=agyRuntimeLabel();
		install.hidden=cliStatus.agy===true&&cliStatus.agySnap===false;
		note.textContent=agyUsesSnap()?'~/.local/bin/agy를 우선 사용합니다. Snap은 유지되며 다시 로그인해야 할 수 있습니다.':
			cliStatus.agy===false?'설치 후 다시 확인을 누르세요.':result?.agyPath?'새로 시작하는 CLI에서 이 경로를 사용합니다.':'실행 경로를 확인하지 못했습니다.';
		if(reload&&result?.agy){
			loadCatalog(true);
			notice(agyRuntimeLabel()+' · 실행 중인 작업은 계속 유지됩니다.');
		}
	}
	probe(false);
}
async function installInTerminal(provider) {
	if (!sshCli() || agent.value !== provider) return;
	try {
		if(native){
			const text=provider==='codex'?'npm install -g @openai/codex':provider==='agy'?'curl -fsSL https://antigravity.google/cli/install.sh | bash':'curl -fsSL https://claude.ai/install.sh | bash';
			await execute('workbench.action.terminal.new');
			await execute('workbench.action.terminal.sendSequence',{text});
		}else await execute('agentcode.ssh.terminal', provider);
		notice(provider==='agy'?'SSH 터미널에서 설치 명령을 확인하고 Enter를 누르세요. 설치 후 채팅 메뉴에서 다시 확인하세요.':'SSH 터미널에서 명령을 확인하고 Enter를 누르세요. 설치가 끝나면 ‘다시 확인’을 누르세요.');
	} catch (e) { notice(e.message); }
}
function drawCliStatus() {
	const provider = agent.value;
	cliBanner.replaceChildren();
	cliBanner.hidden = !sshCli() || cliStatus[provider] !== false;
	if (cliBanner.hidden) return;
	el('span', active.host+'에서 '+agents[provider]+' CLI를 찾을 수 없습니다.', cliBanner);
	button(cliBanner, '터미널에서 설치', () => installInTerminal(provider), agents[provider]+' 설치 명령을 SSH 터미널에 입력').className='primary';
	button(cliBanner, '다시 확인', async () => {
		const result = await checkCli();
		if (provider !== agent.value) return;
		if (result?.[provider] === true) {
			loadCatalog(true);
			notice(agents[provider]+' CLI를 찾았습니다. /login으로 로그인할 수 있습니다.');
		} else notice(result?.[provider] === false ? '설치가 끝나면 다시 확인하세요.' : 'SSH 연결과 실행 경로를 확인하세요.');
	});
}
function checkCli() {
	if (!sshCli()) return;
	if (!cliProbe) {
		cliProbe = api('cliStatus', active, shellBridge()).then(({value}) => {
			if (typeof value?.codex === 'boolean' && typeof value?.claude === 'boolean') cliStatus = value;
			if(agent.value==='agy')refreshModeTitle();
			drawCliStatus();
			return value;
		}).catch(() => undefined).finally(() => { cliProbe = null; });
	}
	return cliProbe;
}
const suffix=()=> {
	const {account,bot}=shelf?.scope()||{};
	return account||bot ? ':'+(account||'')+':'+(bot||'') : '';
};
const legacyChatKey=()=>paneKey+'chat:'+key(active);
const chatKey=()=>legacyChatKey()+(suffix()||':default:'+agent.value);
let reconnect, refreshAccount=false, loginPending=false;
const agentRecovery=el('div','',$('agents'));
agentRecovery.className='connectionHint';
agentRecovery.setAttribute('role','status');
agentRecovery.hidden=true;
$('transcript').before(agentRecovery);
function showRecovery(session){
	agentRecovery.hidden=!session?.recovering;
	if(!agentRecovery.hidden){
		const text=session.host+' · 에이전트 재연결 중';
		if(agentRecovery.textContent!==text)agentRecovery.textContent=text;
	}
}
// A single status row follows the transcript while thinking and docks by the
// input for commands and approvals. Its clock never repaints a turn.
const runStatus=el('div','',$('agents'));
runStatus.className='runStatus working';
runStatus.hidden=true;
$('queuedMessages').before(runStatus);
const runLabel=el('span','',runStatus);
runLabel.setAttribute('role','status');
const runClock=el('time','',runStatus);
runClock.title='이번 요청의 전체 경과 시간';
const runQuiet=el('small','',runStatus);
const runInspect=button(runStatus,'상세 보기',()=>{
	const current=$('turn-'+runTurn);
	if(!current)return;
	const matches=[...current.querySelectorAll('details[data-action]')].filter(n=>n.dataset.action===runAction||n.dataset.action.startsWith(runAction+':'));
	const row=matches.at(-1);
	if(!row)return;
	follow(false);
	for(let n=row;n&&n!==current;n=n.parentElement)if(n.tagName==='DETAILS')n.open=true;
	row.querySelector('details.originalCommand')?.setAttribute('open','');
	row.scrollIntoView({block:'center',behavior:'instant'});
},'실행 중인 명령과 출력 보기');
let runTimer,runTurn,runAction,runStart,lastProgress,runSignal,runSession,runWake;
function liveActivity(t,rows=Object.values(t?.activities||{})){
	return rows.findLast(a=>['started','inProgress','in_progress','running','pending'].includes(a.status)&&a.type!=='subagent');
}
let runCheck,runIcon;
function showRunCheck(verified,title=''){
	runStatus.classList.toggle('verified',verified);
	if(runLabel.title!==title)runLabel.title=title;
	if(runIcon&&(!verified||!runIcon.isConnected||runIcon.closest('[data-action]')?.dataset.action!==runAction)){
		runIcon.classList.remove('verified');
		runIcon.removeAttribute('title');
		runIcon=null;
	}
	if(!verified||runIcon)return;
	runIcon=$('turn-'+runTurn)?.querySelector('[data-action="'+CSS.escape(runAction)+'"] .eventLive');
	if(runIcon){runIcon.classList.add('verified');runIcon.title=title;}
}
function tickRunStatus(){
	if(runStatus.hidden||document.hidden||$('agents').hidden||!foreground())return;
	const now=Date.now(),seconds=Math.max(0,Math.floor((now-runStart)/1000));
	const mmss=n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
	const elapsed=mmss(seconds);
	if(runClock.textContent!==elapsed)runClock.textContent=elapsed;
	const idle=Math.max(0,Math.floor((now-lastProgress)/1000));
	const remaining=runWake?Math.ceil((runWake-now)/1000):0;
	const job=runCheck?.job;
	const age=job?Math.max(0,Math.floor((now-job.checked)/1000)):Infinity;
	const verified=!!job?.pid&&age<30;
	if(runCheck){
		const state=verified?'서버 실행 중':job||idle>=30?'실행 미확인':'실행 확인 중';
		const label=(runCheck.answered?'답변 도착 · ':'')+state;
		if(runLabel.textContent!==label)runLabel.textContent=label;
		showRunCheck(verified,verified?'서버 프로세스 확인 · PID '+job.pid:'CLI가 실행을 보고했지만 서버 프로세스는 확인되지 않았습니다.');
	}
	const log=age<30&&Number.isFinite(job.logAge);
	const hint=log?'로그 '+mmss(job.logAge+age)+' 전':verified?'PID '+job.pid:runWake?(remaining>0?'약 '+mmss(remaining)+' 남음':'재개 응답 대기'):
		idle>=30&&!runStatus.classList.contains('needsInput')?'새 활동 없음 '+mmss(idle):'';
	const title=log?'서버에서 이 작업의 로그가 마지막으로 변경된 시간입니다.':verified?'서버에서 확인한 프로세스 번호입니다.':runWake?'CLI가 요청한 예약 시간 기준입니다. 실제 재개 시간은 달라질 수 있습니다.':'CLI에서 새 활동이 도착하지 않은 시간입니다. 명령은 계속 실행 중일 수 있습니다.';
	if(runQuiet.title!==title)runQuiet.title=title;
	if(runQuiet.textContent!==hint)runQuiet.textContent=hint;
}
function syncRunStatus(){
	const t=conversation.at(-1);
	if(!busy||!t||t.login||loadingChat||t.finishedAt){
		clearInterval(runTimer);
		runTimer=runSession=runTurn=runSignal=undefined;
		runCheck=null;showRunCheck(false);
		runStatus.hidden=true;
		if(runStatus.parentNode!==$('agents'))$('queuedMessages').before(runStatus);
		return;
	}
	const rows=Object.values(t.activities||{});
	const live=liveActivity(t,rows);
	const command=live?.command||'';
	const now=Date.now(),tail=rows.at(-1);
	// Older chat services lack progressAt. Ignore duplicate snapshots on reconnect.
	const signal=t.progressAt||[t.answer?.length,t.partial?.length,rows.length,tail?.id,tail?.status,live?.output?.length,t.phase].join('/');
	if(runSession!==selected||runTurn!==t.id){
		runSession=selected;runTurn=t.id;
		runStart=Math.min(now,t.time||now);
		lastProgress=t.progressAt||runStart;
	}else if(signal!==runSignal)lastProgress=t.progressAt||now;
	runSignal=signal;
	const approval=Object.keys(t.approvals||{}).length>0;
	const recovering=!connected||!agentRecovery.hidden;
	const sleep=command.length<256&&command.trim().match(/^(?:(?:\S*\/)?(?:bash|sh|zsh|dash)\s+-[a-z]*c\s+['"])?(?:\/(?:usr\/)?bin\/)?sleep\s+(\d+(?:\.\d+)?[smhd]?)(?:['"])?\s*$/i);
	const wait=/^(?:command_status|wait|wait_for_completion|wait_agent|sleep)$/i.test(live?.label||'');
	const scheduled=live?.type==='schedule'||live?.label==='schedule';
	runWake=scheduled&&!approval&&!recovering&&live.durationSeconds&&live.startedAt?live.startedAt+live.durationSeconds*1000:0;
	const label=recovering?'재연결 중':Object.values(t.approvals||{}).some(a=>a.questions?.length)?'답변 선택 대기 중':
		approval?'승인 대기 중':scheduled?'예약 대기 중':t.fromTranscript&&live?'답변 도착 · 작업 진행 중':t.phase==='thinking'&&!live?'생각 중':
		t.phase==='answering'||!t.phase&&t.partial?'답변 작성 중':
		sleep?'대기 중 · sleep '+sleep[1]:wait||t.phase==='terminalWait'?'실행 결과 대기 중':
		command||live?.type==='commandExecution'?'명령 실행 중':live?'도구 실행 중':
		rows.some(a=>a.type==='subagent'&&a.status==='inProgress')?'하위 에이전트 작업 중':'생각 중';
	runAction=live&&String(live.id);
	const step=live?.type==='commandExecution'&&previewSession?.agent==='agy'&&previewSession.id===selected?agyStep(live):undefined;
	if(step!=null&&!approval&&!recovering&&!sleep&&!wait){
		const job=previewSession.job;
		runCheck={job:job?.turn===t.id&&job.step===step?job:null,answered:!!visibleAnswer(t).trim()};
	}else{
		runCheck=null;
		showRunCheck(false);
		if(runLabel.textContent!==label)runLabel.textContent=label;
	}
	const hideDetails=!live||recovering||approval;
	if(runInspect.hidden!==hideDetails)runInspect.hidden=hideDetails;
	runStatus.classList.toggle('needsInput',!!(approval||recovering));
	const inline=label==='생각 중'&&!runCheck&&!live;
	const host=inline?stream:$('agents');
	const moved=runStatus.parentNode!==host||inline&&stream.lastElementChild!==runStatus;
	if(moved){
		if(inline)stream.append(runStatus);
		else $('queuedMessages').before(runStatus);
	}
	if(runStatus.hidden)runStatus.hidden=false;
	if(moved&&inline)scrollEnd();
	tickRunStatus();
	runTimer??=setInterval(tickRunStatus,1000);
}
const quota=el('div','',$('preferences'));
$('meter').before(quota);
quota.id='quota';quota.hidden=true;
function drawQuota(){
	const rows=new Map();
	for(const t of [catalog,...conversation])for(const item of t.quota||[]){
		if(!Number.isFinite(item.used)||item.reset&&item.reset*1000<=Date.now())continue;
		const m=item.minutes;
		const label=(item.group?item.group+' ':'')+(m===10080?'7d':m&&m%60===0?m/60+'h':m?m+'m':'');
		if((rows.get(label)?.at||0)>(item.at||0))continue;
		rows.set(label,{at:item.at,text:(label?label+' ':'')+Math.max(0,Math.min(100,Math.round(100-item.used)))+'%',reset:item.reset});
	}
	quota.hidden=!rows.size;
	quota.textContent=[...rows.values()].map(i=>i.text).join(' · ');
	quota.title=agents[agent.value]+' 잔여 한도\n'+[...rows].map(([label,i])=>i.text+' '+(i.reset?new Date(i.reset*1000).toLocaleString()+' 갱신':'')).join('\n');
}
let catalog = { models: [] },
	files,
	context = null,
	loadFiles = false,
	settings;
const prefsKey = () => paneKey+JSON.stringify(['preferences', active.host, active.root, agent.value])+suffix();
const optionState = () => ({
	model: $('model').value,
	effort: $('effort').value,
	tier: $('tier').value,
	mode: $('mode').value,
});
function savedPrefs() {
	try{return JSON.parse(localStorage.getItem(prefsKey()))||{};}
	catch{return {};}
}
function savePrefs() {
	const next=optionState();
	if(!catalog.models.length){
		const prior=savedPrefs();
		settings={...settings,mode:next.mode};
		try{localStorage.setItem(prefsKey(),JSON.stringify({...prior,mode:next.mode}));}catch{notice('이 창에서만 적용됩니다.');}
		return;
	}
	settings={...next,autoModel:!next.model&&!!settings?.autoModel};
	const variant=modelInfo()?.variants?.[next.effort];
	if(variant)settings.wireModel=variant;
	try{localStorage.setItem(prefsKey(),JSON.stringify(settings));}
	catch{notice('설정 저장에 실패했습니다. 이 창에서만 적용됩니다.');}
}
// A locally saved choice always wins, including a deliberate downgrade.
// Imported transcripts are display data and cannot change the current mode.
function restoreMode(preferences=savedPrefs()) {
	const saved=preferences.mode;
	setMode(['read','edit','full'].includes(saved)?saved:'full');
}
const modelInfo = () => catalog.models.find((m) => m.id === $('model').value);
function fillEfforts(previous = {}) {
	const m = modelInfo(),
		effort = $('effort'),
		tier = $('tier');
	const levels = m?.efforts || [];
	effort.replaceChildren(new Option('Auto effort', ''));
	for (const v of levels)
		effort.add(
			new Option(
				{ xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' }[v] || v[0].toUpperCase() + v.slice(1),
				v,
			),
		);
	const defaultLevel = previous.effort ?? (m?.id === catalog.model ? catalog.effort : null) ?? m?.default;
	effort.value = levels.includes(defaultLevel) ? defaultLevel : m?.variants ? m.default : '';
	if (m?.variants) effort.options[0].disabled = true;
	tier.replaceChildren(new Option('Standard', 'default'));
	for (const item of m?.tiers || []) tier.add(new Option(item.name, item.id));
	tier.hidden = tier.options.length === 1;
	tier.disabled = tier.hidden;
	if (previous.tier && Array.from(tier.options).some((o) => o.value === previous.tier))
		tier.value = previous.tier;
	$('model').title = m?.desc || 'Model';
	effort.title = 'Reasoning effort';
	tier.title = m?.tiers?.find((t) => t.id === tier.value)?.description || 'Speed';
}
// A catalog is scoped like a CLI invocation. Never persist account names, quota,
// plugin configuration, prompts or session state alongside model metadata.
const modelCacheKey='agentcode.models.v1';
const modelScope=(provider=agent.value,account=shelf?.scope().account,bot=shelf?.scope().bot)=>
	JSON.stringify([active.host,active.root,provider,account||'',bot||'']);
function cachedModels(){
	try{
		const rows=JSON.parse(localStorage.getItem(modelCacheKey)||'[]');
		return rows.filter(r=>r?.at>Date.now()-7*86400000&&Array.isArray(r.models)&&r.models.length);
	}catch{return [];}
}
function modelRows(rows){
	const seen=new Set(),out=[];
	for(const m of Array.isArray(rows)?rows:[]){
		if(typeof m?.id!=='string'||!/^(?:[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,120})?$/.test(m.id)||seen.has(m.id))continue;
		const efforts=Array.isArray(m.efforts)?m.efforts.filter(v=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,24}$/.test(v)):[];
		const tiers=Array.isArray(m.tiers)?m.tiers.filter(t=>t?.id&&t.name).map(({id,name})=>({id,name})):[];
		const row={id:m.id,label:String(m.label||m.id||'CLI 자동').slice(0,140),default:m.default,selected:!!m.selected,efforts,tiers};
		if(m.variants){
			const levels=efforts.filter(k=>typeof m.variants[k]==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,120}$/.test(m.variants[k]));
			if(!levels.length)continue;
			row.efforts=levels;
			row.variants=Object.fromEntries(levels.map(k=>[k,m.variants[k]]));
			if(!levels.includes(row.default))row.default=levels[0];
		}
		out.push(row);seen.add(m.id);
		if(out.length>=160)break;
	}
	return out;
}
function rememberModels(scope,c){
	const models=modelRows(c.models);
	if(!models.length||c.fallback)return;
	const row={scope,at:Date.now(),models,model:c.model,effort:c.effort};
	try{
		const rows=cachedModels().filter(r=>r.scope!==scope);
		localStorage.setItem(modelCacheKey,JSON.stringify([row,...rows.slice(0,23)]));
	}catch{ /* Storage can be full. The live picker still works. */ }
}
let catalogScope, catalogRequest, catalogTimeout, catalogRetry, catalogAttempt=0, catalogTime=0;
function clearCatalogRequest(){
	clearTimeout(catalogTimeout);clearTimeout(catalogRetry);catalogRequest=null;
}
function modelStatus(state){
	const picker=$('model');
	picker.dataset.catalog=state;
	if(!catalog.models.length){
		const name=state==='loading'?'모델 조회 중…':'모델 다시 조회';
		picker.replaceChildren(new Option(name,''));
		fillEfforts();
	}
	syncComposer?.();
}
function catalogFailure(){
	clearCatalogRequest();
	modelStatus('stale');
	// A down gateway must not start an endless chain of new SSH connections.
	const delay=[4000,18000][catalogAttempt++];
	if(!delay)return;
	catalogRetry=setTimeout(()=>{
		if(connected&&!document.hidden&&foreground()&&!$('agents').hidden)requestModels(true);
	},delay);
}
function requestModels(reload){
	if(!connected||catalogRequest||catalogScope!==modelScope())return;
	clearTimeout(catalogRetry);
	catalogRequest=crypto.randomUUID();
	send({op:'catalog',catalogRequest,agent:agent.value,...active,reload});
	catalogTimeout=setTimeout(catalogFailure,28000);
	modelStatus('loading');
}
function refreshModels(){
	if(catalogRequest||!connected||document.hidden||!foreground()||$('agents').hidden)return;
	if(Date.now()-catalogTime>120000||$('model').dataset.catalog==='stale'){
		catalogAttempt=0;
		requestModels(true);
	}
}
window.addEventListener('online',refreshModels);
window.addEventListener('focus',refreshModels);
document.addEventListener('visibilitychange',refreshModels);
function loadCatalog(reload = false, options) {
	drawCliStatus();
	const scope=modelScope(),preferences=savedPrefs();
	settings=options?.model?{...options}:{...preferences};
	if(options?.effort&&!options.model&&!preferences.model)settings.effort=options.effort;
	restoreMode(preferences);
	if(scope!==catalogScope){
		clearCatalogRequest();
		catalogScope=scope;catalogAttempt=0;catalogTime=0;
		const cached=cachedModels().find(row=>row.scope===scope);
		catalog=cached?{models:cached.models,model:cached.model,effort:cached.effort}:{models:[]};
	}
	if(catalog.models.length)paintModels();
	else if(settings.model){
		// An imported session may have a known CLI identifier before its first
		// successful catalog fetch. Preserve the exact wire ID while offline.
		const variants=settings.wireModel&&settings.effort?{[settings.effort]:settings.wireModel}:undefined;
		const rows=modelRows([{id:settings.model,label:settings.model,variants,efforts:settings.effort?[settings.effort]:[]}]);
		if(rows.length){catalog={models:rows};paintModels();}
	}
	if(!catalog.models.length)modelStatus('loading');
	if(connected){
		if(reload||refreshAccount)catalogAttempt=0;
		requestModels(reload||refreshAccount);
		refreshAccount=false;
		if(loginPending&&!loadingChat){
			loginPending=false;
			submit('login');
		}
	}
}
function renderCatalog(c) {
	clearCatalogRequest();
	const models=modelRows(c?.models);
	const stale=!models.length||!!c.fallback;
	shelf?.report(agent.value,shelf.scope().account,c);
	if(stale&&(!models.length||catalog.models.length)){
		if(c.quota)catalog.quota=c.quota;
		drawQuota();
		return catalogFailure();
	}
	const details=new Map(c.models.map(m=>[m?.id,m]));
	for(const m of models){
		m.desc=details.get(m.id)?.desc;
		if(m.tiers.length)m.tiers=details.get(m.id).tiers;
	}
	catalog={...c,models};
	if(agent.value==='agy')refreshModeTitle();
	drawQuota();
	commandMenu.refresh();
	paintModels();
	if(stale)return catalogFailure();
	catalogAttempt=0;catalogTime=Date.now();
	rememberModels(catalogScope,catalog);
	modelStatus('ready');
}
function paintModels(){
	const c=catalog,picker=$('model');
	picker.replaceChildren();
	if(!c.models.some(m=>m.id===''))picker.add(new Option('CLI 자동',''));
	for(const m of c.models){
		const label=m.id===''&&m.label.startsWith('Default · ')?m.label.slice(10)+' · 기본':m.label;
		const opt=new Option(label||m.id,m.id);
		opt.title=m.desc||m.id;
		picker.add(opt);
	}
	const find=id=>id&&c.models.find(m=>m.id===id||Object.values(m.variants||{}).includes(id));
	const preferred=settings.model||c.model;
	let model=find(preferred);
	if(!model&&agent.value==='claude'&&preferred){
		const family=/^(?:claude-)?(opus|sonnet|fable|haiku)(?:-|:|$)/i.exec(preferred)?.[1];
		if(family)model=c.models.find(m=>m.id&&m.id.split(':')[0].replace(/^claude-/,'').split('-')[0]===family);
	}
	// Some CLIs provide a preferred model, some only an ordered list.
	// An empty model from an old loading placeholder is not a saved choice.
	model=settings.autoModel?c.models.find(m=>m.id===''):
		model||find(c.model)||c.models.find(m=>m.selected)||c.models[0];
	picker.value=model?.id||'';
	const variant=Object.entries(model?.variants||{}).find(([,id])=>id===preferred)?.[0];
	const matched=!settings.model||find(settings.model)===model;
	fillEfforts(variant?{...settings,effort:variant}:matched?settings:{});
	syncComposer?.();
}
$('model').onchange = () => {
	settings={autoModel:!$('model').value};
	fillEfforts();
	savePrefs();
};
for (const name of ['tier', 'effort']) $(name).onchange = savePrefs;
const mode=$('mode');
mode.add(new Option('Full Permissions','full'));
function setMode(value){
	mode.value=value;
	mode.dataset.level=value;
	refreshModeTitle();
}
function fullPermissionHint(){
	if(agent.value!=='agy')return '추가 승인 없이 명령 실행과 파일 변경을 허용합니다.';
	return agyUsesSnap()?'CLI 도구 자동 승인 · Snap과 관리자 제한은 유지됩니다.':'CLI 도구 자동 승인 · 운영체제와 관리자 제한은 유지됩니다.';
}
function refreshModeTitle(){
	const detail=mode.value==='full'&&agent.value==='agy'
		?'\n--dangerously-skip-permissions\n'+fullPermissionHint():'';
	mode.title=mode.selectedOptions[0].text+' · '+active.host+' / '+basename(active.root)+' · 새 대화와 재시작 후에도 유지'+detail;
}
mode.onchange=async()=>{
	const value=mode.value;
	if (value === 'full') {
		// The picker must never expose an unapproved value to an outgoing request.
		setMode(mode.dataset.level || 'edit');
		const id = selected, provider = agent.value, scope = chatKey();
		const limits=provider==='agy'?' '+(agyUsesSnap()?'Snap 격리와 ':'운영체제 권한과 ')+'관리자 정책은 계속 적용됩니다.':'';
		if (!await ask('전체 권한을 허용할까요?', agents[provider] + ' CLI가 추가 승인 없이 명령을 실행하고 작업 폴더 밖의 파일을 읽거나 변경할 수 있습니다.'+limits+' 이 채팅 열에서 같은 폴더·에이전트·계정·봇을 사용할 때 새 대화와 앱 재시작 후에도 유지됩니다. 권한 메뉴에서 언제든 변경할 수 있습니다.', '허용하고 저장', {scope: active.host + '  ·  ' + active.root, warning: true})) return;
		if (id !== selected || provider !== agent.value || scope !== chatKey() || !foreground()) return;
	}
	setMode(value);
	savePrefs();
	if(busy)notice('다음 요청부터 적용합니다.');
};
// Keep the selects as form state. All input paths share their change handlers,
// including confirmation before saving full permissions.
const pickerActions=new Map();
function openComposerMenu(id){pickerActions.get(id)?.();}
function setupComposer(){
	const form=$('compose'), entries=[];
	const descriptions={
		agent:'에이전트',mode:'권한',model:'모델',effort:'추론 강도',tier:'응답 속도',
		read:'파일을 읽고 분석만 합니다.',edit:'작업 폴더의 파일을 수정할 수 있습니다.',
		get full(){return fullPermissionHint();}
	};
	const list=el('div','',form);
	list.id='composerMenu';list.popover='auto';list.setAttribute('role','listbox');list.tabIndex=-1;
	let owner,index,choices=[],typed='',lastKey=0;
	function close(focus=false){
		const trigger=owner?.trigger;
		trigger?.setAttribute('aria-expanded','false');
		owner=null;
		if(list.matches(':popover-open'))list.hidePopover();
		if(focus)trigger?.focus({preventScroll:true});
	}
	list.addEventListener('beforetoggle',e=>{
		if(e.newState==='closed'){owner?.trigger.setAttribute('aria-expanded','false');owner=null;}
	});
	function highlight(i,scroll=true){
		if(!choices[i]||choices[i].getAttribute('aria-disabled')==='true')return;
		choices[index]?.classList.remove('active');
		index=i;const row=choices[i];row.classList.add('active');
		list.setAttribute('aria-activedescendant',row.id);
		if(scroll)row.scrollIntoView({block:'nearest'});
	}
	function decorate(node,id,value){
		if(id==='agent'){
			agentMark(node,value);
			node.dataset.provider=value;
		}else icon(node,id==='mode'?({edit:'shield',read:'eye',full:'unlock'}[value]||'shield'):id);
	}
	function open(entry,redraw=false){
		const {trigger,select,id}=entry;
		if(trigger.disabled||trigger.hidden)return;
		if(!redraw&&owner===entry)return close(true);
		if(!redraw)close();
		if(id==='model'&&!redraw)refreshModels();
		owner=entry;typed='';index=-1;
		trigger.setAttribute('aria-expanded','true');
		list.replaceChildren();list.dataset.kind=id;
		list.setAttribute('aria-label',descriptions[id]);
		const heading=el('div',descriptions[id],list);
		heading.className='pickerHeading';
		if(id==='model'){
			const state=select.dataset.catalog;
			const count=catalog.models.filter(m=>m.id).length;
			const status=state==='loading'?'조회 중…':state==='stale'?(count?'이전 목록':'조회 실패'):'CLI 연동 · '+count+'개';
			el('span',status,heading).className='catalogLabel';
			const retry=button(heading,'',()=>{catalogAttempt=0;requestModels(true);},'모델 다시 불러오기');
			retry.type='button';retry.disabled=!!catalogRequest;
			retry.setAttribute('aria-label','모델 다시 불러오기');
			retry.setAttribute('aria-keyshortcuts','Alt+R');
			retry.title+=' (Alt+R)';
			icon(retry,'refresh');
		}
		choices=Array.from(select.options,(o,i)=>{
			const row=el('div','',list);row.id='choice-'+id+'-'+i;
			row.className='pickerRow';row.dataset.value=o.value;
			row.setAttribute('role','option');row.setAttribute('aria-selected',String(o.selected));
			row.setAttribute('aria-disabled',String(o.disabled||id==='model'&&!catalog.models.length&&!!catalogRequest));
			const art=el('span','',row);art.className='pickerArt';decorate(art,id,o.value);
			const body=el('span','',row);body.className='pickerName';
			el('span',o.text,body);
			const hint=id==='mode'?descriptions[o.value]:id==='agent'?({codex:'OpenAI',claude:'Anthropic',agy:'Google'})[o.value]:o.title;
			if(hint&&hint!==o.text)el('small',hint,body);
			if(o.selected)icon(el('span','',row),'check');
			row.onpointermove=()=>highlight(i,false);
			row.onclick=()=>{
				if(o.disabled||o.parentElement!==select||owner!==entry)return;
				if(id==='model'&&!catalog.models.length){catalogAttempt=0;requestModels(true);return;}
				close(true);
				if(select.selectedIndex!==i){
					select.selectedIndex=i;
					select.dispatchEvent(new Event('change',{bubbles:true}));
					sync();
				}
			};
			return row;
		});
		const scale=Number(document.documentElement.style.zoom)||1;
		const rect=node=>{const b=node.getBoundingClientRect();return {left:b.left/scale,right:b.right/scale,width:b.width/scale,top:b.top/scale,bottom:b.bottom/scale};};
		const b=rect(trigger),panel=rect($('agents')),height=innerHeight/scale;
		const w=Math.min(id==='mode'||id==='model'?304:228,panel.width-16);
		list.style.width=w+'px';list.style.left=Math.max(panel.left+8,Math.min(b.left,panel.right-w-8))+'px';
		const up=b.top>height-b.bottom;
		const top=rect(form).top;
		const anchor=top>=260?top:b.top;
		list.style.maxHeight=Math.min(id==='model'?540:390,(up?anchor:height-b.bottom)-14)+'px';
		list.style.top=up?'auto':b.bottom+6+'px';list.style.bottom=up?height-anchor+7+'px':'auto';
		if(!list.matches(':popover-open'))list.showPopover();
		list.focus({preventScroll:true});
		highlight(select.selectedOptions[0]?.disabled?Array.from(select.options).findIndex(o=>!o.disabled):select.selectedIndex);
	}
	list.onkeydown=e=>{
		if(!owner)return;
		const {options}=owner.select;
		const k=e.key;
		if(k==='Tab'){close(true);return;}
		if(owner.id==='model'&&e.altKey&&k.toLowerCase()==='r'){
			e.stopPropagation();e.preventDefault();catalogAttempt=0;requestModels(true);return;
		}
		e.stopPropagation();e.preventDefault();
		if(k==='Escape')return close(true);
		if(k==='Enter'||k===' ')return choices[index]?.click();
		const dir=k==='ArrowUp'||k==='End'?-1:1;
		let i=k==='Home'?-1:k==='End'?0:index;
		if(k.length===1){
			typed=(Date.now()-lastKey<700?typed:'')+k.toLowerCase();lastKey=Date.now();
		}else if(!['ArrowDown','ArrowUp','Home','End'].includes(k))return;
		for(let n=0;n<options.length;n++){
			i=(i+dir+options.length)%options.length;
			if(!options[i].disabled&&(k.length!==1||options[i].text.toLowerCase().startsWith(typed)))return highlight(i);
		}
	};
	for(const id of ['agent','mode','model','effort','tier']){
		const select=$(id),trigger=el('button','',select.parentElement);
		trigger.id=id+'Picker';trigger.className='composerPicker';trigger.type='button';
		trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');
		trigger.setAttribute('aria-controls',list.id);
		select.after(trigger);
		select.classList.add('pickerSource');select.tabIndex=-1;select.setAttribute('aria-hidden','true');
		const entry={select,trigger,id};entries.push(entry);
		trigger.onclick=()=>open(entry);pickerActions.set(id,trigger.onclick);
		trigger.onkeydown=e=>{if(['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();open(entry);}};
		new MutationObserver(()=>{
			sync();
			if(owner===entry){
				if(id==='model'&&!select.disabled&&!select.hidden)open(entry,true);
				else close();
			}
		}).observe(select,{childList:true,attributes:true,attributeFilter:['hidden','disabled','data-level','data-catalog','title']});
		select.addEventListener('change',sync);
	}
	function sync(){
		for(const item of entries){
			const {trigger,select,id}=item;
			const label=select.selectedOptions[0]?.text||descriptions[id];
			trigger.hidden=select.hidden;trigger.disabled=select.disabled;
			const name=descriptions[id]+' · '+label;
			trigger.title=id==='mode'&&select.title?select.title:name;
			if((id==='model'||id==='tier')&&select.title&&!['Model','Speed',label].includes(select.title))trigger.title+='\n'+select.title;
			if(id==='model'){
				trigger.dataset.catalog=select.dataset.catalog||'loading';
				if(select.dataset.catalog==='stale')trigger.title+='\nCLI 조회 실패 · 클릭하여 다시 불러오기';
			}
			trigger.setAttribute('aria-label',name);
			if(item.last===select.value&&item.label===label)continue;
			item.last=select.value;item.label=label;trigger.dataset.value=select.value;
			trigger.replaceChildren();decorate(trigger,id,select.value);
			if(id==='model'||id==='effort'){
				el('span',label,trigger).className='pickerText';
				icon(el('span','',trigger),'chevron');
			}
		}
	}
	new ResizeObserver(()=>{if(owner)close();}).observe(form);
	window.addEventListener('blur',()=>close());
	sync();return sync;
}
function setContext(value) {
	context = value;
	$('contextLabel').textContent = value
		? value.path + (value.selection ? '  L' + value.start + '–' + value.end : '')
		: '';
	$('contextLabel').title = value?.selection || value?.path || '';
	$('clearContext').hidden = !value;
}
$('clearContext').onclick = () => setContext(null);
$('context').onclick = async () => {
	const selectedFile = await execute('studio.activeContext');
	if (selectedFile?.path.startsWith(folder + '/')) {
		setContext({ ...selectedFile, path: selectedFile.path.slice(folder.length + 1) });
		draft.focus();
	} else {
		draft.value += '@';
		input();
		draft.focus();
	}
};
function renderEvents(t, wrap, old, working, expanded) {
	let visible=t;
	// Some providers only send a final patch. Keep those source files in the
	// activity list too, without attributing background data or log updates.
	if(!Object.keys(t.activities||{}).length&&t.changes?.length){
		const files=t.changes.filter(c=>c.patch&&/\.(pyi?|[cm]?[jt]sx?|sh|bash|rs|go|java|c|cpp|h|cu|rb|cs|swift)$/i.test(c.file));
		if(files.length)visible={...t,activities:files.map(c=>({id:'checkpoint:'+c.file,type:'fileChange',status:'completed',files:[c.file]}))};
	}
	timeline(visible,wrap,old,working,{el,icon,openSource,openActivityPath,root:active.root,diffRows,lineStats,recoverEdits,expanded});
}
// Print-mode questions are ordinary follow-up messages, never tool approvals.
function textChoices(answer){
	const source=answer.trimEnd();
	if(!source||/(?:^|\n) {0,3}(?:~{3,}|\x60{3,})[^\n]*$/.test(source))return;
	// Skip fenced examples and incomplete code blocks, including their prompts.
	let fence='',offset=0;
	for(const match of source.matchAll(/^ {0,3}(~{3,}|\x60{3,})[^\n]*/gm)){
		if(!fence)fence=match[1];
		else if(match[1].startsWith(fence)){
			fence='';
			offset=match.index+match[0].length;
		}
	}
	if(fence)return;
	const lines=source.slice(Math.max(offset,source.length-3600)).split('\n')
		.map(s=>s.trim().replace(/\*\*|__|\x60/g,'')).filter(Boolean).slice(-12);
	const last=lines.at(-1);
	if(!last||/^(?:>|#|~{3}|(?:예시|예를 들어|예제|example)\s*[:：])/i.test(last))return;
	const choice=/^(?:[-*+•]\s+|(?:\d{1,2}|[A-Ha-h])[.)：:]\s*|[①-⑧]\s*)(.{1,160})$/u;
	const pick=/(?:어느|어떤|무엇|뭐로|선택|골라|다음 중|둘 중|고르|\b(?:which|choose|pick|select)\b)/i;
	const ask=/(?:까요|겠어요|겠습니까|할래요|원하시나요|되나요|맞나요|하실래요)\s*[?？]$|(?:^|[.!]\s+)(?:would you (?:like|prefer)|do you want|should (?:i|we)|shall (?:i|we)|can i|continue|proceed|is (?:it|that) ok)\b.*\?$/i;
	const binary=/(?:예\s*[/·]\s*아니[오요]|\b(?:y\/n|yes\/no)\b)\s*[\])?？.]*$/i;
	const end=choice.test(last)?lines.length:lines.length-1;
	let start=end;
	while(start>0&&choice.test(lines[start-1]))start--;
	const count=end-start;
	if(count>=2&&count<=8){
		const before=lines[start-1]||'',after=end<lines.length?last:'';
		const cue=after||before;
		const selecting=pick.test(cue)&&/[?:？：]|주세요|주십시오|choose|select|pick/i.test(cue);
		if(!cue.startsWith('>')&&(selecting||ask.test(before)&&(!after||/기다리고 있|waiting/i.test(after)))){
			const labels=lines.slice(start,end).map(s=>s.match(choice)[1].trim());
			if(labels.every(Boolean)&&new Set(labels).size===count)return labels;
		}
	}
	if(last.length>360)return;
	if(pick.test(last)&&/[?？]|주세요/.test(last)){
		const list=last.match(/[:：(?？]\s*([^:：()?？]+)[)?？.]*$/)?.[1];
		const labels=list?.split(/\s+[\/|]\s+|,\s+|\s+또는\s+/).map(s=>s.trim());
		if(labels?.length>=2&&labels.length<=8&&labels.every(s=>s&&s.length<=40))return labels;
	}
	if(binary.test(last))return /[가-힣]/.test(last)?['예','아니요']:['Yes','No'];
	if(!ask.test(last)||/(?:어떤|어느|무엇|뭘|어떻게|뭐|어디|누구|몇 |얼마|언제|아니면|또는|\bor\b)/i.test(last))return;
	return /[가-힣]/.test(last)?['예','아니요']:['Yes','No'];
}

function replyChoices(wrap,old,questions,respond,requestId){
	const native=requestId!==undefined;
	const key=JSON.stringify([selected,requestId,questions]);
	const prior=old&&Array.from(old.querySelectorAll(':scope > .replyChoices')).find(node=>node.replyKey===key);
	if(prior)return retain(wrap,prior);
	const box=el('div','',wrap);
	box.replyKey=key;
	box.className='replyChoices '+(native?'cliReply':'textReply');
	box.setAttribute('role','group');
	box.setAttribute('aria-label',native?'에이전트 질문':'빠른 답변');
	const instant=questions.length===1&&!questions[0].multiSelect;
	const rows=[];
	const sendAnswer=()=>{
		if(rows.some(row=>!row.value()))return;
		const answers=Object.fromEntries(rows.map(row=>[row.id,row.value()]));
		if(respond(answers)===true){
			for(const control of box.querySelectorAll('input,button'))control.disabled=true;
			box.setAttribute('aria-busy','true');
		}
	};
	function update(){
		submitAnswer.hidden=instant&&!rows[0].writing();
		submitAnswer.disabled=rows.some(row=>!row.value());
	}
	for(const q of questions){
		const group=el('div','',box);
		group.className='replyGroup';
		if(native){
			if(q.header)el('small',q.header,group);
			el('div',q.question,group).className='replyPrompt';
		}
		const options=(q.options||[]).filter(o=>!/^(?:기타|직접 입력|other)$/i.test(o.label));
		const list=el('div','',group);
		list.className='replyOptions';
		if(options.some(o=>o.description||o.label.length>24))list.classList.add('described');
		if(q.multiSelect)el('small','여러 개 선택 가능',group);
		const chosen=new Set();
		const field=el('input','',group);
		field.hidden=options.length>0;
		field.type=q.isSecret?'password':'text';
		field.maxLength=4000;
		field.placeholder='직접 입력';
		field.autocomplete='off';
		field.setAttribute('aria-label',(q.header||q.question||'기타')+' 답변');
		const buttons=[];
		function resetChoice(){
			chosen.clear();
			for(const btn of buttons)btn.setAttribute('aria-pressed','false');
		}
		for(const o of options){
			const btn=button(list,o.label,()=>{
				if(!q.multiSelect){
					resetChoice();
					field.hidden=true;
					other?.setAttribute('aria-expanded','false');
				}
				if(chosen.has(o.label))chosen.delete(o.label);else chosen.add(o.label);
				btn.setAttribute('aria-pressed',String(chosen.has(o.label)));
				update();
				if(instant)sendAnswer();
			},o.description||o.label);
			btn.setAttribute('aria-pressed','false');
			if(o.description)el('small',o.description,btn);
			buttons.push(btn);
		}
		const other=options.length?button(list,'기타',()=>{
			if(!q.multiSelect)resetChoice();
			field.hidden=!field.hidden;
			other.setAttribute('aria-expanded',String(!field.hidden));
			update();
			if(!field.hidden)field.focus();
		},'다른 답변 직접 입력'):null;
		other?.setAttribute('aria-expanded','false');
		field.oninput=update;
		field.onkeydown=e=>{
			if(e.isComposing||e.keyCode===229)return;
			if(e.key==='Enter'){e.preventDefault();e.stopPropagation();sendAnswer();}
			if(e.key==='Escape'&&other){e.stopPropagation();other.click();other.focus();}
		};
		rows.push({id:q.id,writing:()=>!field.hidden,value(){
			const extra=field.hidden?'':field.value.trim();
			if(!field.hidden&&!extra)return '';
			return [...chosen,extra].filter(Boolean).join(', ');
		}});
	}
	const submitAnswer=button(box,'답변 보내기',sendAnswer);
	submitAnswer.className='sendReply';
	update();
}

function renderApprovals(t,wrap,old,working){
	for (const approval of Object.values(t.approvals || {})) {
		if(!working)continue;
		const session=selected;
		const respond = decision => {
			const current=conversation.at(-1);
			if(!connected||session!==selected||!busy||current?.id!==t.id||
				!current.approvals?.[approval.id])return;
			send({op:'decision',id:session,requestId:approval.id,decision});
			if(box)for(const control of box.querySelectorAll('button'))control.disabled=true;
			return true;
		};
		let box;
		if(approval.questions?.length){
			replyChoices(wrap,old,approval.questions,respond,approval.id);
			continue;
		}
		box=el('div','',wrap);
		box.className='approval';
		if(approval.once){
			box.classList.add('singleApproval');
			box.setAttribute('role','group');
			const title=approval.reason==='run_command'?'명령 실행을 허용할까요?':'이 작업을 허용할까요?';
			box.setAttribute('aria-label',title);
			const header=el('div','',box);
			agentMark(header,agent.value);
			el('strong',title,header);
			el('small',active.host+' · '+(approval.cwd||active.root),box);
			el('pre',approval.command,box);
			const actions=el('div','',box);
			button(actions,'거부',()=>respond('decline'));
			button(actions,'이번만 허용',()=>respond('accept')).className='allowOnce';
		} else {
			el('strong', approval.command ? '명령 실행 승인' : '파일 변경 승인', box);
			if (approval.reason) el('p', approval.reason, box);
			if (approval.command) el('pre', approval.command, box);
			if (approval.cwd) el('small', approval.cwd, box);
			button(box, 'Allow once', () => respond('accept'));
			if(t.options?.mode==='edit')button(box,'Allow this turn',()=>respond('allowTurn'),'이번 요청의 남은 명령 실행 및 파일 변경도 허용');
			button(box, 'Decline', () => respond('decline'));
		}
	}
}
function requestThreads() {historyPanel();}
function browseCodex() {
	const p = sessionDialog('Codex  /  ' + basename(active.root));
	const top = el('div', '', p);
	top.className = 'historyFooter';
	button(top, '‹ All conversations', showHistory);
	hostLabel(top, active.host);
	const list = el('div', '불러오는 중…', p);
	list.id = 'threads';
	send({ op: 'threads', agent: 'codex', ...active });
}
function renderThreads(threads) {
	if (!sessionElement('threads')) return;
	const p = sessionElement('threads');
	p.replaceChildren();
	if (!threads.length) el('p', '이 폴더에 이전 대화가 없습니다.', p);
	const data=readProjects();
	p.refreshNames=()=>renderThreads(threads);
	for (const t of threads) {
		const s={...active,...shelf.scope(),agent:'codex',ref:t.id,title:t.title,time:t.time*1000};
		if(isHiddenSession(data,s))continue;
		s.title=displayTitle(data,s);
		const line=el('div','',p);
		line.className='projectChat';
		historyRow(line, s, () => {
			closeSessionDialog();
			reset();
			send({ op: 'read', ref: t.id, ...active, agent: 'codex' });
		});
	}
}
function remaining() {
	const usage = conversation.findLast(
		(t) => t.usage?.last?.totalTokens > 0 && t.usage.modelContextWindow > 0,
	)?.usage;
	if (!usage) return null;
	return Math.max(
		0,
		Math.min(100, Math.round(100 * (1 - usage.last.totalTokens / usage.modelContextWindow))),
	);
}
function updateMeter() {
	const amount = remaining();
	const meter = $('meter');
	$('arc').setAttribute('stroke-dasharray', (amount ?? 0) + ' 100');
	meter.dataset.level =
		amount === null ? 'unknown' : amount <= 10 ? 'critical' : amount <= 25 ? 'low' : 'normal';
	meter.title = amount === null ? '아직 컨텍스트 사용량을 받지 못했습니다' : '남은 컨텍스트';
	if(amount!==null)meter.title+=' '+Math.round(amount)+'%';
	if($('state').textContent)meter.title+='\n'+$('state').textContent;
	if(quota.textContent)meter.title+='\n'+quota.title;
	meter.setAttribute('aria-label', meter.title);
}
function showStatus() {
	const panel = dialog('Session status');
	for (const [key, value] of [
		['Workspace', active.host + ' / ' + basename(active.root)],
		['Agent', agents[agent.value]],
		['Model', modelInfo()?.label || 'Default'],
		['Effort', $('effort').selectedOptions[0]?.text],
		['Permissions', $('mode').selectedOptions[0]?.text],
		['Status', $('state').textContent || 'Ready'],
		['남은 컨텍스트', remaining()===null?'정보 없음':remaining()+'%'],
		...(quota.textContent?[['잔여 한도',quota.textContent]]:[]),
	]) {
		const row = el('div', '', panel);
		row.className = 'statusRow';
		el('span', key, row);
		el('strong', value, row);
	}
}
$('meter').onclick = showStatus;
// A queue belongs to a single chat session, including its provider, profile and host.
// An older desktop service may still own running conversations during an upgrade.
const queuePanel=$('queuedMessages'),stopAgent=$('stopAgent');
const pendingQueue=new Map(),localQueues=new Map();
let serverQueue=false,queueOwner,queued=[],queuePaused=false;
const credentialLike=text=>/(?:^|\s)[A-Za-z0-9_-]{32,}#[A-Za-z0-9_-]{24,}(?:$|\s)/.test(text);
icon(stopAgent,'stop');
stopAgent.onclick=()=>{
	if(!busy||!connected||!selected)return;
	const local=localQueues.get(selected);
	if(local){local.interrupt=null;local.paused=true;}
	send({op:'stop',id:selected});
};
function clearQueueView(){
	queueOwner=null;queued=[];queuePaused=false;
	queuePanel.hidden=true;queuePanel.replaceChildren();
}
function canSteer(row){
	const options=conversation.at(-1)?.options;
	return serverQueue&&agent.value==='codex'&&!row.images&&options&&
		['mode','model','effort','tier'].every(k=>(row[k]||'')===(options[k]||''));
}
function immediateAction(row){
	if(!busy)return undefined;
	return canSteer(row)?'steer':'interrupt';
}
function drawQueue(rows,paused){
	queueOwner=selected;queued=rows;queuePaused=!!paused;
	queuePanel.hidden=!rows.length;
	queuePanel.replaceChildren();
	if(!rows.length)return;
	const id=selected;
	const head=el('div','',queuePanel);
	head.className='queueHeading';
	el('span',(queuePaused?'대기열 일시 정지':'전송 대기')+' · '+rows.length,head);
	if(queuePaused)button(head,'계속 보내기',()=>queueAction('queueResume'));
	else el('small','응답 후 순서대로 전송',head);
	rows.forEach((item,index)=>{
		const line=el('div','',queuePanel);line.className='queueRow';
		el('small',String(index+1),line);
		const label=el('span',item.text,line);
		label.title=[item.text,item.extra,agents[agent.value],item.model,item.mode].filter(Boolean).join('\n');
		if(item.images)el('small','첨부 '+item.images,line);
		if(item.steering||item.interrupting){el('small','전달 중…',line);return;}
		const interrupt=immediateAction(item)==='interrupt';
		const now=button(line,interrupt?'중단 후 보내기':'지금 보내기',()=>{
			if(selected===id)queueAction('queueNow',item.key,{immediate:immediateAction(item)});
		},!busy?'먼저 보내기':canSteer(item)?'현재 응답에 추가로 전달':'현재 응답을 중단하고 먼저 보내기 · 실행 중인 명령도 중단될 수 있습니다');
		now.className='queueNow';
		iconAction(line,'rename','대기 메시지 수정',async()=>{
			const text=await ask('대기 메시지 수정','저장할 때까지 원래 전송 순서는 유지됩니다.','저장',{
				input:'대기 메시지',initial:item.text,multiline:true,limit:120000
			});
			if(!text||id!==selected)return;
			if(!queued.some(v=>v.key===item.key))return notice('이미 대기열을 떠난 메시지입니다.');
			if(credentialLike(text))return notice('인증 코드는 로그인 창에 입력하세요.');
			queueAction('queueEdit',item.key,{text});
		});
		iconAction(line,'closeChat','대기열에서 삭제',()=>queueAction('queueRemove',item.key));
	});
}
function localQueueState(s){
	drawQueue(s.items.map(row=>({...row,images:row.images.length,interrupting:s.interrupt===row.key})),s.paused);
}
function drainLocal(completed){
	if(serverQueue||!selected)return;
	const s=localQueues.get(selected);
	if(!s)return;
	if(completed&&!s.interrupt&&(completed.stopped||completed.error||completed.outcome==='denied'))s.paused=true;
	if(!s.paused&&!busy&&!pending&&connected&&!loadingChat&&s.items.length){
		const row=s.items[0];
		if(row.agent!==agent.value||row.owner!==chatKey())s.paused=true;
		else{
			pending=true;s.interrupt=null;
			send({...row,op:'send',text:row.text+row.extra});
			s.items.shift();
			updateControls();
		}
	}
	localQueueState(s);
	if(!s.items.length)localQueues.delete(selected);
}
function queueAction(op,key,fields={}){
	if(!selected||!connected||loadingChat)return;
	const packet={...fields,op,id:selected,key};
	if(serverQueue){
		if(op==='enqueue'){
			if(pendingQueue.size>=16)pendingQueue.delete(pendingQueue.keys().next().value);
			pendingQueue.set(key,{id:selected,text:packet.text});
		}
		send(packet);
		return;
	}
	let state=localQueues.get(selected);
	if(!state){state={items:[],paused:false};localQueues.set(selected,state);}
	const rows=state.items;
	let row=rows.find(r=>r.key===key);
	if(op==='enqueue'){
		row={...packet,owner:chatKey()};
		rows.push(row);
	}else if(op==='queueResume')state.paused=false;
	else if(!row)return;
	else if(op==='queueEdit')row.text=fields.text;
	else if(op==='queueRemove')rows.splice(rows.indexOf(row),1);
	if(op==='queueNow'||fields.immediate){
		rows.splice(rows.indexOf(row),1);rows.unshift(row);state.paused=false;
		if(busy){
			state.interrupt=key;
			send({op:'stop',id:selected,reason:'queue'});
		}
	}
	drainLocal();
}
function receiveQueue(msg){
	if(msg.queueError){
		const unsent=pendingQueue.get(msg.key);
		pendingQueue.delete(msg.key);
		if(unsent?.id===selected&&!draft.value){draft.value=unsent.text;input();}
		notice(msg.error);return;
	}
	if(msg.queueSession!==selected)return;
	if(msg.queueNotice)notice(msg.queueNotice);
	for(const row of msg.queue||[])pendingQueue.delete(row.key);
	if(!msg.queue?.length&&!busy)for(const [key,row] of pendingQueue)if(row.id===selected)pendingQueue.delete(key);
	drawQueue(msg.queue||[],msg.queuePaused);
	updateControls();
}

function updateControls() {
	syncRunStatus();
	pool.agentActivity?.(slot,paneKey,connected&&busy?selected:null,agents[agent.value]);
	syncComposer?.();
	drawQuota();
	if(queueOwner&&queueOwner!==selected)clearQueueView();
	stopAgent.hidden=!busy;
	stopAgent.disabled=!connected||!!loadingChat;
	$('compose').classList.toggle('responding',busy);
	const waiting=busy||queued.length>0;
	$('send').replaceChildren();
	icon($('send'),waiting?'queue':'send');
	const immediate=immediateAction({...optionState(),images:uploads.length});
	$('send').title = waiting?'대기열에 추가 (Enter) · '+(immediate==='interrupt'?'중단 후 보내기':'지금 보내기')+' (Ctrl+Enter)':'Send';
	draft.placeholder=waiting?'메시지 추가 · Enter로 대기열에 넣기':'코드에 대해 질문하거나 수정을 요청하세요';
	$('send').setAttribute('aria-label', $('send').title);
	updateSendState();
	$('state').textContent = !connected
		? 'Connecting…'
		: loadingChat ? 'Loading…' : pending
			? 'Starting…'
			: busy
				? 'Working…'
				: ref
					? 'Resuming'
					: '';
	$('state').classList.toggle('resumed',Boolean(connected&&!loadingChat&&!pending&&!busy&&ref));
	updateMeter();
}
// Resolve incomplete CLI paths only when the user clicks a file. An
// external absolute path never silently falls back to a local namesake.
async function openActivityPath({file,start:line,column,outside,end}){
	if(outside){
		const index=file.lastIndexOf('/');
		const root=file.slice(0,index)||'/';
		if(index<=0||/^[A-Za-z]:$/.test(root)||file.startsWith('//')||
			(active.host!=='Local'&&!file.startsWith('/')))return notice('현재 작업 폴더에서 열 수 없는 경로입니다 · '+file);
		if(!await ask('다른 폴더의 파일 열기',file+'\n\n같은 호스트에서 이 파일의 상위 폴더를 작업공간으로 엽니다. 현재 대화는 기존 폴더에 남습니다.',
			'폴더에서 열기',{scope:active.host+' · '+root})||!foreground())return;
		return (peer?.open||open)({host:active.host,root},null,null,undefined,{file:file.slice(index+1),line,column,end});
	}
	const paths=new Set();
	const add=path=>{
		if(typeof path!=='string'||path.startsWith('/')||path.includes('\\')||path.includes(':')||path.split('/').includes('..'))return;
		if(path===file||path.endsWith('/'+file))paths.add(path);
	};
	for(const path of files||[])add(path);
	for(const row of pendingReviews)if(!row.deleted)add(row.file);
	try{
		const found=await call('findSource',{name:file,environment:true});
		if(Array.isArray(found))found.forEach(add);
	}catch{/* Older hosts may only have a file index. */}
	if(!foreground())return;
	if(paths.size===1)return openSource([...paths][0],line,column,[],true,end);
	if(paths.size>1)return chooseSource(file,[...paths],line,column,end);
	return notice('작업 폴더에서 파일을 찾을 수 없습니다 · '+file);
}
let pendingSource;
async function openSource(file, line=0, column=1, hints=[], exact=false, end=0) {
	if(!file||file.includes('\0')||file.split('/').includes('..'))return;
	let info;
	try{
		info=await call('stat',{path:'/'+file});
	}catch(error){
		if(!/EntryNotFound|EntryNotADirectory/.test(error.name)&&!/no such file|not found/i.test(error.message))
			return notice(error.message);
		const deleted=pendingReviews.find(c=>c.file===file&&c.deleted&&c.canCompare);
		if(deleted)return send({op:'reviewPair',reviewId:deleted.reviewId});
		if(exact)return notice('현재 작업 폴더에 파일이 없습니다 · '+file);
		if(hints.length){
			const found=[];
			for(const folder of hints.slice(0,6)){
				const candidate=folder+'/'+file;
				try{await call('stat',{path:'/'+candidate});found.push(candidate);}catch{}
			}
			if(found.length===1)return openSource(found[0],line,column,[],true,end);
			if(found.length)return chooseSource(file,found,line,column,end);
		}
		if(!files&&connected){
			pendingSource={file,line,column,end};
			if(!loadFiles){
				loadFiles=true;
				send({op:'files',agent:agent.value,...active});
			}
			return;
		}
		const candidates=new Set([...(files||[]),...pendingReviews.filter(c=>!c.deleted).map(c=>c.file),
			...conversation.flatMap(t=>(t.changes||[]).filter(c=>!c.deleted).map(c=>c.file))]);
		const paths=[...candidates].filter(p=>p.endsWith('/'+file));
		if(!paths.length){
			// Git ignores and checkpoint scan limits do not determine file visibility.
			try{
				const found=await call('findSource',{name:file});
				if(Array.isArray(found))paths.push(...found);
			}catch{/* Older workers support the file list only. */}
		}
		if(paths.length===1)return openSource(paths[0],line,column,[],true,end);
		if(paths.length)return chooseSource(file,paths,line,column,end);
		return notice('작업 폴더에서 파일을 찾을 수 없습니다 · '+file);
	}
	try {
		if(info.type===2)await execute('revealInExplorer',uri(file));
		else await execute('studio.openSource',uri(file),line,column,end);
	}catch(error){notice('파일 열기 실패 · '+error.message);}
}
function chooseSource(file,paths,line,column,end){
	const panel=dialog('파일 선택 · '+basename(file));
	const input=el('input','',panel);
	input.id='sourceFilter';input.placeholder='폴더 또는 파일 경로 검색';
	const results=el('div','',panel);results.id='sourceChoices';
	input.oninput=()=>{
		results.replaceChildren();
		const q=input.value.toLowerCase();
		for(const path of paths.filter(p=>p.toLowerCase().includes(q)).slice(0,100))
			button(results,path,()=>{$('popup').close();openSource(path,line,column,[],true,end);});
	};
	input.oninput();input.focus();
}
function sourceReference(href) {
	let path=href.replace(/^file:\/\//i,'');
	try{path=decodeURIComponent(path);}catch{}
	path=path.replaceAll('\\','/').replace(/\/{2,}/g,'/');
	const match=path.match(/(?:#L|:)(\d+)(?::(\d+)|-L?\d+)?$/i);
	if(match)path=path.slice(0,-match[0].length);
	const root=active.root.replaceAll('\\','/').replace(/^\/+|\/+$/g,'');
	const absolute=path.startsWith('/')||/^[A-Za-z]:\//.test(path);
	path=path.replace(/^\/+|^\.\//,'');
	const prefix=root+'/';
	if((active.host==='Local'?path.toLowerCase().startsWith(prefix.toLowerCase()):path.startsWith(prefix)))
		path=path.slice(prefix.length);
	else if(path.startsWith(basename(root)+'/'))path=path.slice(basename(root).length+1);
	else if(absolute&&root)return;
	if(!path||path.includes(':')||path.includes('\0')||path.split('/').includes('..'))return;
	return {path:path.replace(/\/+$/,''),line:Number(match?.[1])||0,column:Number(match?.[2])||1};
}
function openReference(href,dirs=[]){
	const ref=sourceReference(href);
	if(!ref)return notice('현재 작업 폴더에서 열 수 없는 경로입니다 · '+href);
	return openSource(ref.path,ref.line,ref.column,ref.path.includes('/')?[]:dirs);
}
// Open the mapped *local* address, never forward the Ports table address a second time.
if(!peer)$('workbench').addEventListener('click',event=>{
	if(event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
	const cell=event.target.closest?.('.part.panel .ports-view-actionbar-cell-localaddress');
	if(!cell)return;
	const url=webUrl(cell.getAttribute('aria-label')||cell.textContent.trim());
	if(!url||!isLoopback(url.hostname))return;
	event.preventDefault();event.stopPropagation();
	if(event.detail<2)window.open(studioPorts.browserUrl(url).href,'_blank','noopener,noreferrer');
},true);
function webUrl(value){
	if(/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(value))value='http://'+value;
	if(!/^https?:\/\/[^\s\\]/i.test(value))return;
	try{
		const url=new URL(value);
		if(!url.username&&!url.password)return url;
	}catch{}
}
function chooseWebLink(value){
	const url=webUrl(value);
	if(!url)return notice('유효한 HTTP 또는 HTTPS 주소를 확인하세요.');
	const remote=active.host!=='Local'&&isLoopback(url.hostname);
	const port=Number(url.port||(url.protocol==='https:'?443:80));
	const box=dialog('웹 링크 열기');
	const card=el('section','',box);card.className='webLinkOptions';
	const address=el('code',url.href,card);
	const state=el('div',remote?'SSH · '+active.host+'의 '+port+'번 포트를 이 컴퓨터로 전달합니다.':'',card);
	state.setAttribute('role','status');
	const choices=el('div','',card);
	const inside=button(choices,'IDE에서 열기',()=>openLink(true));
	const outside=button(choices,'외부 브라우저에서 열기',()=>openLink(false));
	inside.id='openInIDE';outside.id='openExternal';
	icon(inside,'desktop');icon(outside,'go');
	const copy=button(choices,'주소 복사',async()=>{
		try{await navigator.clipboard.writeText(address.textContent);copy.textContent='복사됨';}
		catch{state.textContent='위 주소를 선택해 복사하세요.';}
	});
	let forwarded=false;
	async function openLink(inIDE){
		inside.disabled=outside.disabled=true;
		let tab;
		try{
			if(remote&&!forwarded){
				// Reserve a browser tab during the gesture. WebView2 hands real URLs to
				// the Windows shell and cannot navigate a reserved about:blank window.
				if(!inIDE&&!window.top.agentcodeNativeZoom){
					tab=window.open('about:blank','_blank');
					if(tab){
						tab.opener=null;
						tab.document.title='SSH · '+active.host;
						tab.document.body.textContent='SSH 포트 연결 중…';
					}
				}
				state.textContent=active.host+' · 포트 전달 연결 중…';
				const local=await studioPorts.forward(port,url.protocol.slice(0,-1));
				if(!card.isConnected||!$('popup').open)return;
				url.hostname='127.0.0.1';
				url.port=local.split(':').at(-1);
				studioPorts.browserUrl(url);
				address.textContent=url.href;
				forwarded=true;
				if(!inIDE&&!tab&&!window.top.agentcodeNativeZoom){
					state.textContent='새 창이 차단되었습니다. 외부 브라우저에서 열기를 다시 눌러 주세요.';
					return;
				}
			}
			if(inIDE)await execute('simpleBrowser.show',url.href);
			else if(tab){
				if(tab.closed)throw Error('브라우저 탭이 닫혔습니다. 다시 열어 주세요.');
				tab.location.replace(url.href);tab=null;
			}
			else window.open(url.href,'_blank','noopener,noreferrer');
			if(card.isConnected)$('popup').close();
		}catch(error){
			state.textContent=inIDE&&(!remote||address.textContent!==value)&&/simpleBrowser|command/i.test(error.message)
				?'Simple Browser를 사용할 수 없습니다. 외부 브라우저에서 열어 주세요.':error.message;
		}finally{tab?.close();inside.disabled=outside.disabled=false;}
	}
}
function webAnchor(a,url){
	a.href=url.href;
	a.classList.add('webLink');
	a.title=url.href+' · IDE 또는 외부 브라우저에서 열기';
	a.rel='noopener noreferrer';
}
// Intercept before the workbench Markdown handler, including reused streaming blocks.
document.addEventListener('click',event=>{
	const a=event.target.closest?.('a.webLink');
	if(!a)return;
	event.preventDefault();event.stopPropagation();
	chooseWebLink(a.href);
},true);
function linkWebText(root){
	const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
	const nodes=[];
	while(walker.nextNode()){
		const node=walker.currentNode;
		if(/https?:\/\/|(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d/i.test(node.data)&&!node.parentElement.closest('a,pre,button,div[data-code]'))nodes.push(node);
	}
	for(const node of nodes){
		const part=document.createDocumentFragment();
		let at=0;
		for(const match of node.data.matchAll(/(?:\bhttps?:\/\/|\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(?=\d)|\[::1\]:(?=\d))[^\s<>"'\x60\\]+/gi)){
			let value=match[0].replace(/[.,;:!?。，、。！？…]+$/u,'');
			for(const [left,right] of [['(',')'],['[',']'],['{','}']]){
				if(value.endsWith(right)&&value.split(right).length>value.split(left).length)value=value.slice(0,-1);
			}
			const url=webUrl(value);
			if(!url)continue;
			part.append(node.data.slice(at,match.index));
			webAnchor(el('a',value,part),url);
			at=match.index+value.length;
		}
		if(at){part.append(node.data.slice(at));node.replaceWith(part);}
	}
}
function restoreSourceLinks(parent){
	const folders=new Set();
	for(const a of parent.querySelectorAll('a[data-href]')){
		let href=a.dataset.href;
		// Older clipboard HTML points back at the iframe. Its title contains
		// the path, often rendered with Windows separators even for Linux.
		if(/^https?:\/\/(?:127\.0\.0\.1|localhost):(?:4173|4573)\/\?(?:workspace-frame|chat-pane)#?$/i.test(href)){
			href=(a.title||a.textContent).replace(/^Open\s+/i,'').trim();
			if(!/^(?:[\\/]|[a-z]:[\\/])|[\\/]|[.]\w+(?:$|[:#])/i.test(href))href=a.textContent.trim();
			if(/^[a-z]+:\/\//i.test(href)&&!/^file:/i.test(href))continue;
			a.dataset.href=href;
		}
		const link=webUrl(href);
		if(link){webAnchor(a,link);continue;}
		if(/^https?:/i.test(href))continue;
		const ref=sourceReference(href);
		if(!ref)continue;
		const {path}=ref;
		if(path.includes('/')){
			const dir=/\.[a-z0-9_+-]+$/i.test(basename(path))?path.slice(0,path.lastIndexOf('/')):path;
			folders.add(dir);
		}
		a.title=active.host+' · '+path;
		a.classList.add('sourceLink');
		if(/\.py$/i.test(path))a.classList.add('pythonFile');
		// Keep data-href for the renderer, plus a portable path for copying.
		a.setAttribute('href',sourceUrl(ref));
	}
	return [...folders];
}
function sourceUrl({path,line,column}){
	if(!path.includes('/'))return 'file://./'+encodeURIComponent(path)+(line?'#L'+line+':'+column:'');
	const absolute=active.root.replaceAll('\\','/').replace(/^\/+|\/+$/g,'')+'/'+path;
	return 'file:///'+absolute.split('/').map(encodeURIComponent).join('/')+(line?'#L'+line+':'+column:'');
}
function linkFiles(parent,dirs) {
	const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
	const texts = [];
	while (walker.nextNode())
		if (!walker.currentNode.parentElement.closest('a,pre,button')) texts.push(walker.currentNode);
	const pattern =
		/(?:[A-Za-z]:[\\/]|\.?\.?[\\/])?(?:[\w가-힣.-]+[\\/])*[\w가-힣.-]+\.(?:pyi?|ipynb|[cm]?[jt]sx?|java|rs|go|c|cpp|h|hpp|cs|md|jsonc?|ya?ml|toml|ini|sh|ps1|html?|css|scss|vue|sql|csv|txt|xml|tsx|kt|swift|dart|ruby|rb|php|lua|r|jsx|svelte|mjs|bat|log)(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)?(?!\w)/gi;
	for (const node of texts) {
		const text = node.data,
			frag = document.createDocumentFragment();
		let at = 0;
		for (const match of text.matchAll(pattern)) {
			if ((!match.index && /^https?:/.test(text)) || text.slice(0, match.index).endsWith('://')) continue;
			frag.append(text.slice(at, match.index));
			const a = el('a', match[0], frag, (e) => {
				e.preventDefault();
				openReference(match[0],dirs);
			});
			const ref=sourceReference(match[0]);
			a.href=ref?sourceUrl(ref):'#';
			a.className = 'sourceLink';
			if(/\.py(?:$|:|#)/i.test(match[0]))a.classList.add('pythonFile');
			a.title = 'Open ' + match[0];
			at = match.index + match[0].length;
		}
		if (at) {
			frag.append(text.slice(at));
			node.replaceWith(frag);
		}
	}
}
$('contextLabel').onclick = () => {
	if (context) openSource(context.path, context.start);
};
let mathModule;
function replaceMath(root, formulas) {
	if (!formulas.length) return;
	if (!mathModule) {
		const sheet = document.createElement('link');
		sheet.rel = 'stylesheet';
		sheet.href = '/out/math.css';
		document.head.append(sheet);
		mathModule = import('/out/math.js');
	}
	const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT),
		nodes = [];
	while (walk.nextNode()) if (walk.currentNode.data.includes('\uE000')) nodes.push(walk.currentNode);
	for (const node of nodes) {
		const frag = document.createDocumentFragment();
		let offset = 0;
		for (const match of node.data.matchAll(/\uE000(\d+)\uE001/g)) {
			const formula = formulas[Number(match[1])];
			if (!formula) continue;
			frag.append(node.data.slice(offset, match.index));
			const span = el('span', formula.source, frag);
			span.className = formula.display ? 'mathBlock' : 'mathInline';
			mathModule
				.then(({ typeset }) => {
					if (span.isConnected) typeset(span, formula.source, formula.display);
				})
				.catch(() => {
					span.className = 'mathFallback';
				});
			offset = match.index + match[0].length;
		}
		frag.append(node.data.slice(offset));
		node.replaceWith(frag);
	}
}
function protectMath(text, formulas) {
	// Preserve code and escaped dollar signs before Markdown consumes backslashes.
	return text.replace(
		/(^[ \t]{0,3}(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*(?:\x60{3,}|~{3,})[ \t]*$|(?![\s\S])))|(\x60+[^\n\x60]*\x60+|\\\$)|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|(?<![\w$])\$(?![\s$])((?:\\.|[^\n$\\])+?)(?<!\s)\$(?![\w$])|(?<=[\x60)\]}])\*\*([가-힣])|(?<![\\~/])~(?=\d)/gm,
		(all, fence, code, block, square, round, inline, suffix) => {
			if (code) return all;
			// A pair of numeric ranges can otherwise strike out an entire report.
			if (all==='~') return '\\~';
			// In **(formula)**이 or **`code`**는, CommonMark treats the closing
			// stars as literal punctuation. An entity keeps the Korean suffix
			// intact in the rendered text without inserting a copyable space.
			if (suffix) return '**&#' + suffix.charCodeAt(0) + ';';
			if (fence && !/^\s*(?:\x60{3,}|~{3,})(math|latex|tex)\s*\n/i.test(fence)) return all;
			const source = (
				fence ? fence.split('\n').slice(1, -1).join('\n') : (block ?? square ?? round ?? inline)
			).trim();
			const display = !!(fence || block || square);
			const id = formulas.push({ source, display }) - 1;
			return '\uE000' + id + '\uE001';
		},
	);
}
const imageCache = new Map(),
	previewRequests = new Map();
let imageBytes = 0;
async function localImage(src) {
	let name = src.replace(/^file:\/\//i, '').replace(/^\/([A-Za-z]:\/)/, '$1');
	try {
		name = decodeURIComponent(name);
	} catch {}
	if (imageCache.has(name)) return imageCache.get(name);
	let encoded;
	try {
		encoded = await call('previewImage', { image: name });
	} catch (e) {
		if (!e.message.includes('Unsupported operation')) throw e;
		encoded = await new Promise((resolve, reject) => {
			const requestId = crypto.randomUUID();
			const timer = setTimeout(() => {
				previewRequests.delete(requestId);
				reject(Error('Preview timeout'));
			}, 25000);
			previewRequests.set(requestId, (msg) => {
				clearTimeout(timer);
				previewRequests.delete(requestId);
				if (msg.error) reject(Error(msg.error));
				else resolve(msg.value);
			});
			send({ op: 'previewImage', image: name, requestId });
		});
	}
	const bytes = Uint8Array.fromBase64?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
	const type =
		bytes[0] === 137
			? 'png'
			: bytes[0] === 255
				? 'jpeg'
				: bytes[0] === 71
					? 'gif'
					: bytes[0] === 82
						? 'webp'
						: null;
	if (!type) throw Error('Unsupported image');
	const blob = new Blob([bytes], { type: 'image/' + type });
	if (!imageCache.has(name)) {
		imageCache.set(name, blob);
		imageBytes += blob.size;
		while (imageBytes > 16 * 1024 * 1024 || imageCache.size > 24) {
			const [key, old] = imageCache.entries().next().value;
			imageBytes -= old.size;
			imageCache.delete(key);
		}
	}
	return blob;
}
function previewImage(img, src, owner) {
	if (!src) return;
	img.removeAttribute('src');
	img.alt ||= basename(src);
	img.className = 'chatImage';
	img.referrerPolicy = 'no-referrer';
	img.decoding = 'async';
	img.tabIndex = 0;
	img.setAttribute('role', 'button');
	img.title = '이미지 확대';
	img.onclick = (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (!img.naturalWidth) return;
		const panel = dialog(img.alt);
		const large = el('img', '', panel);
		large.alt = img.alt;
		large.className = 'largeImage';
		large.referrerPolicy = 'no-referrer';
		large.src = img.src;
		const save = el('a', '원본 열기 ↗', panel);
		save.href = img.src;
		save.target = '_blank';
		save.rel = 'noreferrer';
	};
	img.onkeydown = (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			img.click();
		}
	};
	const fail = () => {
		if (img.isConnected) img.replaceWith(document.createTextNode('이미지를 표시할 수 없습니다 · ' + img.alt));
	};
	img.onerror = fail;
	if (/^https?:\/\//i.test(src)) {
		if (!URL.canParse(src)) {
			img.remove();
			return;
		}
		const load = button(img.parentNode, '이미지 불러오기 · ' + new URL(src).hostname, () => {
			load.replaceWith(img);
			img.src = src;
		});
		img.replaceWith(load);
		return;
	}
	if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)) {
		img.src = src;
		return;
	}
	if (/^[a-z]+:/i.test(src) && !/^[a-z]:[\\/]/i.test(src) && !/^file:/i.test(src)) {
		img.remove();
		return;
	}
	const lazy = new IntersectionObserver(
		(entries) => {
			if (!entries.some((e) => e.isIntersecting)) return;
			lazy.disconnect();
			localImage(src)
				.then((blob) => {
					if (!img.isConnected) return;
					const url = URL.createObjectURL(blob);
					owner.cleanup.push(() => URL.revokeObjectURL(url));
					img.src = url;
				})
				.catch(fail);
		},
		{ root: viewport, rootMargin: '180px' },
	);
	lazy.observe(img);
	owner.cleanup.push(() => lazy.disconnect());
}
// Keep the live container mounted. Disconnecting even a reused node clears
// text selections, focus, scroll positions and embedded web content.
function reconcileChildren(parent,next){
	const keep=new Set(next);
	let cursor=parent.firstChild;
	for(const node of next){
		while(cursor&&!keep.has(cursor))cursor=cursor.nextSibling;
		if(node===cursor)cursor=cursor.nextSibling;
		else parent.insertBefore(node,cursor);
	}
	for(const node of Array.from(parent.childNodes)){
		if(keep.has(node))continue;
		node.dispose?.();
		node.remove();
	}
}
function retain(stage,node){
	const slot=document.createComment('retained');
	slot.retained=node;
	stage.append(slot);
}
function markdown(parent,text,settled){
	if (window.formatReply) {
		const formulas=[], images=[];
		const rendered=window.formatReply(protectMath(text,formulas),href=>{
			if(/^https?:\/\//i.test(href))chooseWebLink(href);
			else openReference(href,parent.linkDirs);
		},images);
		const root=rendered.element;
		parent.linkDirs=restoreSourceLinks(root);
		linkWebText(root);
		linkFiles(root,parent.linkDirs);
		replaceMath(root,formulas);
		// VS Code generates a fresh data-code id for each Markdown render.
		for(const block of root.querySelectorAll('div[data-code]')){
			block.removeAttribute('data-code');
			block.classList.add('code');
		}
		const seen=parent.renderer?.element;
		// Diff the sanitized Markdown by top-level blocks before decoration.
		// Completed paragraphs, highlighted code, diagrams and images stay live.
		let imageIndex=0;
		const next=Array.from(root.childNodes,(node,i)=>{
			const old=seen?.childNodes[i];
			if(node.nodeType!==Node.ELEMENT_NODE)return old?.isEqualNode(node)?old:node;
			const imgs=Array.from(node.querySelectorAll('img'));
			if(node.tagName==='IMG')imgs.unshift(node);
			const sources=images.slice(imageIndex,imageIndex+imgs.length);
			imageIndex+=imgs.length;
			const key=node.outerHTML+JSON.stringify(sources);
			const complete=settled||!!node.nextElementSibling;
			if(old?.markup===key){
				if(complete)for(const panel of old.querySelectorAll('.chatCode'))panel.settle?.();
				return old;
			}
			if(old?.classList?.contains('code')&&node.classList.contains('code')){
				const pre=node.querySelector('pre'),panel=old.querySelector('.chatCode');
				if(pre&&panel?.querySelector('pre')?.dataset.language===pre.dataset.language&&panel?.appendSource?.(pre.textContent,complete)){
					old.markup=key;
					return old;
				}
			}
			if(old?.tagName==='P'&&node.tagName==='P'&&old.childNodes.length===1&&node.childNodes.length===1&&
				old.firstChild.nodeType===3&&node.firstChild.nodeType===3&&node.textContent.startsWith(old.textContent)){
				old.firstChild.appendData(node.textContent.slice(old.textContent.length));
				old.markup=key;
				return old;
			}
			node.markup=key;
			node.cleanup=[];
			node.dispose=()=>node.cleanup.splice(0).forEach(fn=>fn());
			imgs.forEach((img,j)=>previewImage(img,sources[j],node));
			for(const pre of node.querySelectorAll('pre')){
				const panel=chatCode(pre,complete,{execute,colorsFor,notice,icon});
				node.cleanup.push(panel.dispose);
			}
			return node;
		});
		if(seen){
			reconcileChildren(seen,next);
			rendered.dispose();
		}else{
			parent.renderer=rendered;
			parent.append(root);
			parent.dispose=()=>{
				for(const node of root.children)node.dispose?.();
				rendered.dispose();
			};
		}
		return;
	}
	parent.replaceChildren();
	const pieces = text.split('\x60\x60\x60');
	pieces.forEach((piece, i) => {
		if (i % 2) {
			el('pre', piece.replace(/^[\w+-]*\n/, '').trimEnd(), parent);
			return;
		}
		for (const word of piece.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)) {
			if (word.startsWith('**') && word.endsWith('**')) el('strong', word.slice(2, -2), parent);
			else if (word.startsWith('\x60') && word.endsWith('\x60')) el('code', word.slice(1, -1), parent);
			else parent.append(document.createTextNode(word));
		}
	});
	linkWebText(parent);
}
let undoRequest;
const tokenCache = new Map();
let colorRevision=0,repaintTimer;
window.addEventListener('studioTheme',()=>{
	tokenCache.clear();
	colorRevision++;
	clearTimeout(repaintTimer);
	// Theme pickers send rapid previews. Recolor settled blocks in place.
	repaintTimer=setTimeout(()=>{
		for(const el of document.querySelectorAll('#agents .chatCode, #agents .codePatch, #popup .codePatch'))el.refreshTokens?.();
	},100);
});
function colorsFor(file, lines, language) {
	const key = (language||'')+'\0'+file + '\0' + lines.join('\n');
	if (!tokenCache.has(key)) {
		if (tokenCache.size >= 16) tokenCache.delete(tokenCache.keys().next().value);
		tokenCache.set(
			key,
			(async () => {
				// Restored chats can arrive before workbench grammar registration finishes.
				let fallback = [];
				for (const delay of [0, 300, 750, 1500, 2500]) {
					if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
					const result = await execute('studio.diffTokens', file, lines,language).catch(() => []);
					if (result?.length) fallback = result;
					if (
						new Set(
							result
								?.flat()
								.map((t) => t.color)
								.filter(Boolean),
						).size > 1
					)
						return result;
				}
				tokenCache.delete(key);
				return fallback;
			})(),
		);
	}
	return tokenCache.get(key);
}
function diffRows(container, file, lines, deleted = false) {
	container.className = 'codePatch';
	container.setAttribute('aria-label', file + ' 변경 내역');
	const rows = [];
	let before = 1,
		after = 1,
		section = 0;
	for (const line of lines) {
		const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
		if (h) {
			before = Number(h[1]);
			after = Number(h[2]);
			section++;
			if (section > 1 || before > 1 || after > 1) {
				const gap = el('div', '⋯  ' + (h[3].trim() || 'Line ' + Math.max(after, 1)), container);
				gap.className = 'gap';
			}
			continue;
		}
		if (!/^[ +\-]/.test(line)) continue;
		const added = line[0] === '+',
			removed = line[0] === '-';
		const row = el('div', '', container);
		const target = Math.max(1, deleted ? before : after);
		row.title = file + ':' + target;
		row.onclick = () => {
			if (!window.getSelection()?.toString()) {
				if(deleted&&checkpoints){
					const prior=pendingReviews.find(c=>c.file===file&&c.canCompare);
					if(prior)send({op:'reviewPair',reviewId:prior.reviewId});
					else notice('이 파일의 이전 내용은 현재 비교 화면에서만 확인할 수 있습니다.');
				}else if (deleted) execute('studio.openSource', uri(file, 'revision'), target, 1);
				else openSource(file, target);
			}
		};
		row.className = 'codeLine ' + (added ? 'add added' : removed ? 'remove removed' : 'unchanged');
		el('i', added ? '' : String(before++), row);
		el('i', removed ? '' : String(after++), row);
		el('b', added ? '+' : removed ? '−' : '', row);
		const text = line.slice(1),
			body = el('code', text, row);
		rows.push({ body, text, added, removed, section });
		if (rows.length === 600) {
			el('div', '⋯  Open file for more', container).className = 'gap';
			break;
		}
	}
	if (!rows.length) {
		container.textContent = 'No text preview';
		return;
	}
	for (let i = 0; i < rows.length; ) {
		if (!rows[i].removed) {
			i++;
			continue;
		}
		const start = i;
		while (rows[i]?.removed) i++;
		const split = i;
		while (rows[i]?.added && rows[i].section === rows[start].section) i++;
		for (let n = 0; n < Math.min(split - start, i - split); n++) {
			const a = rows[start + n],
				b = rows[split + n];
			let p = 0,
				s = 0;
			const len = Math.min(a.text.length, b.text.length);
			while (p < len && a.text[p] === b.text[p]) p++;
			while (s < len - p && a.text.at(-1 - s) === b.text.at(-1 - s)) s++;
			if (p + s > 1) for (const r of [a, b]) r.range = [p, r.text.length - s];
		}
	}
	container.refreshTokens=()=>{
		const revision=colorRevision;
		for (const removed of [true, false]) {
			const side = rows.filter((r) => (removed ? !r.added : !r.removed));
			if (!side.length) continue;
			colorsFor(
				file,
				side.map((r) => r.text),
			).then((tokens) => {
				if (!container.isConnected || revision!==colorRevision) return;
				side.forEach((r, i) => {
					if (removed && !r.removed) return;
					const spans = tokens?.[i]?.length ? tokens[i] : [{ from: 0 }];
					const frag = document.createDocumentFragment();
					spans.forEach((tok, j) => {
						const end = spans[j + 1]?.from ?? r.text.length;
						const cuts = [tok.from, ...(r.range || []).filter((x) => x > tok.from && x < end), end];
						for (let k = 1; k < cuts.length; k++) {
							const span = el('span', r.text.slice(cuts[k - 1], cuts[k]), frag);
							if (tok.color) span.style.color = tok.color;
							if (tok.style & 1) span.style.fontStyle = 'italic';
							if (tok.style & 2) span.style.fontWeight = 'bold';
							if (r.range && cuts[k - 1] >= r.range[0] && cuts[k - 1] < r.range[1])
								span.className = 'wordChange';
						}
					});
					r.body.replaceChildren(frag);
				});
			});
		}
	};
	container.refreshTokens();
}
function lineStats(node, changes) {
	node.replaceChildren();
	node.className = 'lineStats';
	for (const [key, tag, sign] of [['added', 'b', '+'], ['removed', 'i', '−']]) {
		const total = changes.reduce((sum, change) => sum + (Number(change[key]) || 0), 0);
		if (total) {
			const count = total >= 10000 ? new Intl.NumberFormat('en', { notation: 'compact' }).format(total) : String(total);
			el(tag, sign + count, node).title = sign + total;
		}
	}
}
function iconAction(parent, symbol, label, fn) {
	const action = button(parent, '', e => {
		e.preventDefault();
		e.stopPropagation();
		fn();
	}, label);
	action.setAttribute('aria-label', label);
	icon(action, symbol);
	return action;
}
function fileName(link, path) {
	const name = basename(path);
	link.replaceChildren();
	if(name.endsWith('.py'))link.classList.add('pythonFile');else icon(link, 'file');
	el('span', name, link).className = 'fileName';
	const dir = path.slice(0, -name.length).replace(/\/$/, '');
	if (dir) el('span', dir, link).className = 'fileDir';
}
// A review ID identifies one revision, not the lifetime of a file in the UI.
// Keep the disclosure, its scroll position and other files mounted across revisions.
function showEdits(parent, changes, turn, previous) {
	if (!changes.length) return;
	const multi=changes.length>1;
	const box=previous||el('details','',parent);
	let group=box.firstElementChild;
	if(previous)retain(parent,box);
	else{
		box.className='edits';
		group=el('summary','',box);
		el('span','',group).className='reviewLabel';
		el('span','',group).className='lineStats';
		icon(group,'chevron');
		el('span','변경 보기',group).className='reviewButton';
		box.open=!!(!multi&&turn===conversation.at(-1)?.id&&changes[0].patch&&changes[0].patch.split('\n',14).length<=13);
		box.ontoggle=()=>{
			for(const item of box.querySelectorAll('details[open]'))item.ontoggle();
		};
	}
	group.querySelector('.reviewLabel').textContent='변경 파일 '+changes.length+'개';
	group.title='이 답변에서 변경한 파일과 차이 보기';
	lineStats(group.querySelector('.lineStats'),changes);
	const items=new Map([...box.querySelectorAll('details[data-file]')].map(item=>[item.dataset.file,item]));
	const next=[group];
	const byFile=new Map(changes.map(c=>[c.file,c]));
	for(const file of new Set([...items.keys(),...byFile.keys()])){
		const c=byFile.get(file);
		if(!c)continue;
		const prior=items.get(c.file);
		const item=prior||document.createElement('details');
		next.push(item);
		const signature=JSON.stringify([c.reviewId,c.patch,c.added,c.removed,c.deleted,c.canCompare]);
		if(prior&&prior.signature===signature)continue;
		item.signature=signature;
		item.dataset.file=c.file;
		if(!prior)item.open=!multi;
		const summary=item.firstElementChild||el('summary','',item);
		summary.replaceChildren();
		icon(summary, 'chevron');
		const link = button(
			summary,
			c.file,
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				if(c.deleted&&c.canCompare===false)return notice('삭제 전 파일 내용이 저장되지 않았습니다.');
				if (c.deleted) send({ op: 'diff', id: selected, turn, file: c.file });
				else openSource(c.file);
			},
			'Open ' + c.file,
		);
		link.className = 'fileLink';
		fileName(link, c.file);
		lineStats(el('span', '', summary), [c]);
		const patch=item.querySelector('pre')||el('pre','',item);
		patch.replaceChildren();
		item.ontoggle = () => {
			if (!item.open || !box.open) return patch.replaceChildren();
			if (patch.childNodes.length) return;
			if (c.patch) diffRows(patch, c.file, c.patch.split('\n'), c.deleted);
			else {
				patch.textContent=c.deleted?'삭제된 파일입니다.':'수정 전 원본이 저장되지 않았습니다.';
				if(previewSession?.agent==='agy')recoverEdits(patch);
			}
		};
		// The toggle event is asynchronous. Populate an already open patch before paint.
		if(item.open&&box.open)item.ontoggle();
		if (c.canCompare !== false)
			iconAction(summary, 'diff', 'Compare ' + c.file, () => send({ op: 'diff', id: selected, turn, file: c.file }));
		if (!c.deleted && c.canCompare !== false && c.patch && c.removed)
			iconAction(summary, 'undo', 'Undo edit · ' + c.file, async () => {
				const id = selected;
				if (!await ask('이전 내용으로 복원할까요?', '편집기에서 내용을 확인한 뒤 Ctrl+S로 저장하세요.', '복원', {scope: c.file}) || id !== selected) return;
				undoRequest = { turn, file: c.file };
				send({ op: 'diff', id: selected, turn, file: c.file });
			});
		if (c.reviewId) iconAction(summary, 'check', 'Accept change · ' + c.file, () => acceptChanges([c]));
	}
	reconcileChildren(box,next);
}
const comparisonWarning='Partial comparison · workspace limit';
const comparisonKey='hideComparisonLimit:'+key(active);
const limitHint=document.createElement('span');
limitHint.id='comparisonLimit';
limitHint.hidden=true;
$('review').after(limitHint);
const limitInfo=button(limitHint,'비교 일부 생략',()=>notice(limitInfo.title),
	'파일 수 또는 용량 한도로 일부 파일의 작업 전 내용이 저장되지 않았습니다. 작업 폴더를 좁게 열면 비교 범위를 줄일 수 있습니다.');
const hideLimit=button(limitHint,'×',()=>{
	localStorage.setItem(comparisonKey,'1');
	limitHint.hidden=true;
},'이 폴더에서 비교 한도 안내 다시 표시하지 않기');
hideLimit.setAttribute('aria-label',hideLimit.title);
let limited=false;
function showComparisonLimit(value){
	limited=value;
	limitHint.hidden=!limited||localStorage.getItem(comparisonKey)==='1';
}
window.addEventListener('storage',event=>{
	if(event.key===comparisonKey||event.key===null)showComparisonLimit(limited);
});
let typingUntil=0,turnPaint=0,lastTurnPaint=0;
function paintLatest(t,working,first,urgent=false){
	clearTimeout(turnPaint);
	const paint=()=>{
		if(conversation.at(-1)!==t)return;
		const now=performance.now();
		if(working&&!first&&!urgent){
			// Bound feedback delay during continuous typing, but let a short
			// burst of keystrokes finish before parsing another Markdown tree.
			const interval=foreground()?120:1500;
			const typing=Math.max(typingUntil-now,(window.top.agentcodeTypingUntil||0)-Date.now()-200);
			const delay=Math.min(lastTurnPaint+1500-now,Math.max(typing,lastTurnPaint+interval-now));
			if(delay>1){turnPaint=setTimeout(paint,Math.ceil(delay));return}
		}
		lastTurnPaint=now;
		const restore=readingAnchor(t.id);
		renderTurn(t,working);
		restore?.();
		scrollEnd();
	};
	paint();
}
// Keep the complete model for resume and review. Only mount older turns on demand.
function mountHistory(){
	let start=Math.max(0,conversation.length-16);
	for(let i=start;i<conversation.length;i++)renderTurn(conversation[i],busy&&i===conversation.length-1);
	if(!start)return;
	const more=button(stream,'',()=>{
		const end=start;
		const before=viewport.scrollHeight;
		const y=viewport.scrollTop;
		start=Math.max(0,end-12);
		if(previewSession?.agent==='codex')recoverCodexHistory(conversation.slice(start,end));
		if(previewSession?.agent==='agy'&&start<conversation.length-24)recoverAgyReplies(true,0,conversation.slice(start,end));
		const batch=document.createDocumentFragment();
		for(let i=start;i<end;i++)renderTurn(conversation[i],false,batch);
		more.after(batch);
		if(!start)more.remove();else label();
		viewport.scrollTop=y+viewport.scrollHeight-before;
		lastScroll=viewport.scrollTop;
	});
	function label(){more.textContent='이전 대화 더 보기 · '+start;}
	label();
	more.id='olderTurns';
	stream.prepend(more);
}
function visibleAnswer(t){
	return (t.answer||'')+(t.partial?(t.answer?'\n\n':'')+t.partial:'');
}
// An older running bridge may send snapshots without positions. Anchor new
// actions when they first appear, and retain that position on status updates.
function rememberPositions(t,prev){
	if(!prev||t.id!==prev.id)return;
	const offset=visibleAnswer(prev).length;
	for(const a of Object.values(t.activities||{})){
		a.textOffset??=prev.activities?.[a.id]?.textOffset??(prev.activities?.[a.id]?0:offset);
	}
}
// Replacing identical text nodes during a streamed reply clears a native selection.
function turnText(wrap,prior,classes,text){
	if(prior&&prior.textContent===text)retain(wrap,prior);
	else el('div',text,wrap).className=classes;
}
// This is the CLI's user-facing summary, never a raw thought or final reply.
function renderSummary(wrap,previous,summary){
	const key='summary:'+summary.id;
	const prior=previous.get(key);
	const panel=prior||el('details','',wrap);
	if(prior)retain(wrap,prior);
	else{
		panel.className='thoughtSummary';
		panel.dataset.block=key;
		const head=el('summary','',panel);
		icon(head,'chevron');
		el('span','생각 요약',head);
		panel.preview=el('span','',head);
		panel.preview.setAttribute('aria-hidden','true');
		panel.content=el('div','',panel);
	}
	const text=summary.text;
	if(text===panel.value)return;
	panel.preview.textContent=text.slice(0,160).replace(/\s+/g,' ').replace(/\*\*/g,'').trim();
	const body=panel.content;
	if(panel.value&&text.startsWith(panel.value))body.firstChild.appendData(text.slice(panel.value.length));
	else body.textContent=text;
	panel.value=text;
}
function renderTranscript(t,wrap,old,working,answer){
	const plan=t.plan?.length&&old?.querySelectorAll('.planStep');
	for(const [i,step] of (t.plan||[]).entries()){
		const mark=step.status==='completed'?'✓ ':step.status==='inProgress'?'◉ ':'○ ';
		turnText(wrap,plan?.[i],'planStep',mark+step.step);
	}
	const cache=working?(wrap.workCache=old?.workCache||{}):undefined;
	const rows=transcriptRows(t,answer,active.root,cache);
	const changeKey=JSON.stringify(t.changes?.map(c=>[c.file,c.patch,c.deleted]));
	const last=rows.findLast(row=>row.kind==='work');
	const timer=working?last:rows.find(row=>row.kind==='work');
	const previous=new Map([...old?.querySelectorAll('.workBlock,.body,.thoughtSummary')||[]].map(n=>[n.dataset.block,n]));
	const hasWorkers=rows.some(row=>row.actions?.some(a=>a.type==='subagent'));
	let followups,followupIndex=0;
	for(const row of rows){
		if(row.kind==='summary'){
			renderSummary(wrap,previous,row.summary);
			continue;
		}
		if(row.kind==='question'){
			followups??=old?.querySelectorAll('.question.followup');
			turnText(wrap,followups?.[followupIndex++],'question followup',row.text);
			continue;
		}
		if(row.kind==='text'){
			const key='text:'+row.start;
			const prior=previous.get(key);
			const body=prior||el('div','',wrap);
			const settled=!working||row!==rows.at(-1)||/(?:^|\n) {0,3}(?:\x60{3,}|~{3,})[ \t]*$/.test(row.text);
			if(prior)retain(wrap,prior);
			else{
				body.className='body';
				body.dataset.block=key;
			}
			if(body.answer!==row.text)markdown(body,row.text,settled);
			else if(settled&&!body.settled)for(const panel of body.querySelectorAll('.chatCode'))panel.settle?.();
			body.answer=row.text;
			body.settled=settled;
			continue;
		}
		const key='work:'+row.key;
		const prior=previous.get(key);
		const live=working&&(row===last||row.actions?.some(a=>a.status==='inProgress'));
		const block=row.actions?{...t,activities:row.actions,tools:[],
			prompt:!hasWorkers&&row===last?t.prompt:null,
			approvals:row===last?t.approvals:null}:t;
		// Reuse a settled fold, including its open diff and inner scroll position.
		const signature=JSON.stringify([row.actions||t.tools,live,row===last,row===timer,t.stopped,t.error,t.finishedAt,
			block.approvals,row.expanded?.map(r=>r.event.id)]);
		if(prior?.signature===signature&&prior.changeKey===changeKey){retain(wrap,prior);continue;}
		const part=el('div','',wrap);
		part.className=row===timer?'workBlock':'workBlock secondaryWork';
		part.changeKey=changeKey;
		part.dataset.block=key;
		part.signature=signature;
		renderEvents(block,part,prior,live,row.expanded);
	}
	if(working)renderApprovals(t,wrap,old,working);
}
function renderTurn(t, working, target=stream) {
	const id = 'turn-' + t.id;
	const old = $(id);
	const wrap = document.createElement('article');
	wrap.id = id;
	wrap.className = 'turn';
	const question = old?.querySelector('.question');
	if (question) retain(wrap,question);
	else {
		const visiblePrompt=t.prompt?.replace(/^\[Subagents: (\d+)\] ([\s\S]*)\n\n(?:Agent \(Task\)|spawn_agent) 도구로 서브에이전트 .*$/, '/subagent $1 $2');
		const q = el('div', visiblePrompt, wrap);
		q.className = 'question';
		q.cleanup = [];
		q.dispose = () => q.cleanup.splice(0).forEach((fn) => fn());
		if (t.images?.length) {
			const gallery = el('div', '', q);
			gallery.className = 'sentImages';
			for (const src of t.images) previewImage(el('img', '', gallery), src, q);
		}
	}
	const heading = el('div', '', wrap);
	heading.className = 'answerHeading';
	heading.title = new Date(t.time).toLocaleString();
	let answer=visibleAnswer(t);
	// Some CLIs report only a changed image file, without a Markdown image.
	for (const change of t.changes) {
		if (change.deleted || !/\.(png|webp|jpe?g|gif)$/i.test(change.file)) continue;
		const path = change.file
			.split('/')
			.map((part) => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29'))
			.join('/');
		if (!answer.includes('](' + path + ')') && !answer.includes('](' + change.file + ')'))
			answer += '\n\n![Generated image](' + path + ')';
	}
	renderTranscript(t,wrap,old,working,answer);
	if (!working && t.answer) {
		const actions = el('div', '', heading);
		actions.className = 'answerActions';
		if(t.finishedAt||t.time){
			const when=new Date(t.finishedAt||t.time);
			if(Number.isFinite(when.getTime())){
				const stamp=el('time',when.toLocaleTimeString('ko-KR',{hour12:false,hour:'2-digit',minute:'2-digit'}),actions);
				stamp.dateTime=when.toISOString();
				stamp.title=when.toLocaleString('ko-KR');
			}
		}
		iconAction(actions, 'copy', 'Copy answer', async () => {
			await navigator.clipboard.writeText(t.answer);
			notice('Copied');
		});
		if(!t.login)iconAction(actions, 'reuse', 'Regenerate answer', async () => {
			if(busy||pending||!connected)return notice('현재 요청이 끝나면 재생성할 수 있습니다.');
			const later = t.id !== conversation.at(-1)?.id;
			const id = selected;
			if ((later || t.changes?.length) && !await ask('답변을 다시 생성할까요?', (later ? '이 답변과 이후 대화가 사라집니다. ' : '') + '기존 파일 변경은 유지되며 명령이 다시 실행될 수 있습니다.', '다시 생성', {warning: true})) return;
			if (id !== selected || busy || pending || !connected) return;
			submit(undefined,t.id);
		});
	}
	if (t.link && t.link.startsWith('https://')) {
		const a = el('a', 'Open sign-in page ↗', wrap);
		a.href = t.link;
		a.target = '_blank';
		a.rel = 'noreferrer';
	}
	const emptyReply=!answer.trim()&&!working&&!t.stopped;
	const denied=emptyReply&&Object.values(t.activities||{}).some(deniedAction);
	const oldEmpty=t.error==='No response received. Check your agent account.';
	const recoveredError=(t.recoveredReply||t.recoveredNative)&&(oldEmpty||t.error==='에이전트가 작업 후 최종 답변을 보내지 않았습니다.'||t.error==='에이전트가 빈 응답을 반환했습니다.');
	const interrupted=t.stopReason==='queue'&&Object.values(t.activities||{}).some(a=>
		(a.type==='commandExecution'||a.type==='Bash')&&['interrupted','inProgress','running'].includes(a.status));
	const limitError=t.error==='서버 작업 기록이 128 MiB 한도에 도달했습니다.';
	const message=limitError?'SSH 복구 기록 한도로 에이전트가 종료됐습니다. 마지막 명령의 완료 여부는 확인되지 않았습니다.':
		t.stopped?(t.stopReason==='queue'?(interrupted?'다음 메시지를 보내면서 이전 요청을 중단했습니다. 실행 중이던 명령의 완료 여부를 확인하세요.':'다음 메시지를 바로 보내기 위해 이전 요청을 중지했습니다.'):
		t.stopReason==='user'?'중지 요청으로 실행을 종료했습니다.':'중지 신호로 실행이 끝났습니다.'):
		recoveredError?'':oldEmpty?'에이전트가 최종 답변을 보내지 않았습니다.':t.error;
	if(!working&&t.background)el('small','응답 종료 시 서버에서 백그라운드 작업을 계속 실행했습니다.',wrap);
	if(emptyReply&&/already has an active writer|작업이 끝나면 다시 보내 주세요/.test(message||t.warning||'')){
		const note=el('div','',wrap);
		note.className='deniedNote';
		el('span','다른 창이나 CLI에서 같은 Codex 대화를 사용 중입니다. 기존 작업이 끝나면 다시 보내세요.',note);
		if(t===conversation.at(-1)&&t.prompt)button(note,'입력창에 복원',()=>{
			if(busy||pending||conversation.at(-1)!==t)return;
			if(draft.value.trim()||uploads.length)return notice('작성 중인 메시지를 유지했습니다.');
			draft.value=t.prompt;
			input();draft.focus();
			if(t.images?.length)notice('이미지는 다시 첨부해 주세요.');
		});
	}else if(denied&&(!t.error||oldEmpty||t.error.includes('거부되어 답변 없이'))){
		const note=el('div','',wrap);
		note.className='deniedNote';
		el('span','실행 권한이 거부되어 답변 없이 종료됐습니다.',note);
		if(t===conversation.at(-1))button(note,'확인한 내용으로 계속',()=>{
			if(busy||pending||!connected||conversation.at(-1)!==t)return;
			if(!draft.value){
				draft.value='거부된 작업은 재시도하지 말고, 지금까지 확인한 내용만으로 답변해 주세요.';
				input();
			}else notice('작성 중인 메시지를 유지했습니다.');
			draft.focus();
		},'명령 재시도 없이 답변을 요청하는 문구를 입력창에 넣습니다.');
	}else if(message||t.warning&&t.warning!==comparisonWarning){
		turnText(wrap,old?.querySelector(':scope > .warning'),'warning',message||t.warning);
	}
	if(!working&&t===conversation.at(-1)&&!t.login&&!t.error&&!t.stopped&&!t.answerClipped&&!denied){
		const labels=textChoices(visibleAnswer(t));
		if(labels){
			const session=selected,thread=ref;
			const options=labels.map(label=>({label}));
			replyChoices(wrap,old,[{id:'text',options}],({text})=>{
				if(session!==selected||thread!==ref||conversation.at(-1)?.id!==t.id)return;
				if(busy||pending||queued.length||loadingChat||!connected)return notice('대화가 준비되면 다시 선택하세요.');
				submit(undefined,undefined,false,text);
			});
		}
	}
	if(t.answerClipped)el('small','긴 답변의 일부만 표시됩니다. 전체 내용은 원래 CLI 세션에서 확인하세요.',wrap);
	if(!working&&t===conversation.at(-1))showComparisonLimit(t.warning===comparisonWarning);
	if(working&&t.login)el('div','로그인 대기 중…',wrap).className='working';
	const fallback=previews(t,active.root);
	const reviewKey=JSON.stringify([t.changes,...fallback]);
	if(old&&old.reviewKey===reviewKey){
		for(const group of old.querySelectorAll(':scope > .edits'))retain(wrap,group);
	}else{
		showEdits(wrap,t.changes.filter(c=>!fallback.has(c.file)),t.id,old?.querySelector(':scope > details.edits:not(.activityReview)'));
		if(fallback.size){
			const prior=old?.querySelector(':scope > .activityReview');
			const signature=JSON.stringify([...fallback]);
			if(prior?.signature===signature)retain(wrap,prior);
			else{
				previewCard(wrap,fallback,{el,icon,lineStats,diffRows});
				const card=wrap.lastElementChild;
				card.signature=signature;
				if(prior?.open){card.open=true;card.ontoggle();}
			}
		}
	}
	if(old){
		reconcileChildren(old,Array.from(wrap.childNodes,n=>n.retained||n));
		old.workCache=wrap.workCache;
	}else target.append(wrap);
	(old||wrap).reviewKey=reviewKey;
}
function clearMessages() {
	clearTimeout(turnPaint);
	showComparisonLimit(false);
	for (const body of stream.querySelectorAll('.body,.question')) body.dispose?.();
	stream.replaceChildren();
	follow(true);
	lastScroll = 0;
}
function empty() {
	showRecovery(null);
	clearMessages();
	const welcome = el('div', '', stream);
	welcome.id = 'welcome';
	const brand=el('div','',welcome);brand.className='welcomeBrand';
	brand.dataset.provider=agent.value;
	agentMark(brand,agent.value);
	const bot=shelf?.activeBot();
	el('h2',bot?bot.name:'무엇을 도와드릴까요?',welcome);
	if(bot?.role)el('span',bot.role,welcome).className='welcomeRole';
	el('p', agents[agent.value] + '  ·  ' + basename(active.root), welcome);
	icon(button(welcome, '변경된 코드 보기', review), 'diff');
	icon(
		button(welcome, '프로젝트 구조 설명', () => {
			draft.value = '이 프로젝트의 구조와 주요 진입점을 설명해 줘.';
			draft.focus();
			input();
		}),
		'code',
	);
	icon(button(welcome, '프로젝트와 이전 대화 열기', historyPanel), 'folder');
}
// The server owns the run. Leaving a chat only changes the foreground
// subscription. Keep unsent text and File objects in this pane, never on disk.
const chatDrafts=new Map(),backgroundRuns=new Map();
let foregroundSession;
function leaveSession(){
	clearTimeout(previewSession?.replyTimer);
	if(!selected)return;
	if(draft.value||uploads.length||context)
		chatDrafts.set(selected,{text:draft.value,files:uploads.map(x=>x.file),context});
	else chatDrafts.delete(selected);
	draft.value='';clearImages();setContext(null);
	const session=foregroundSession;
	if(busy&&session?.id===selected&&!backgroundRuns.has(selected))observeSession(session,chat.url);
	foregroundSession=null;
}
function resumeDraft(id){
	const saved=chatDrafts.get(id);
	if(!saved)return;
	chatDrafts.delete(id);
	draft.value=saved.text;
	setContext(saved.context);
	for(const file of saved.files)image(file);
	input();
}
function observeSession(session,url){
	const {id,agent:provider,account,bot,owner}=session;
	const scope={...active,agent:provider,account,bot,id};
	const tag={};
	let ws,timer,retry,attempt=0,approval='';
	const close=()=>{
		clearTimeout(timer);clearTimeout(retry);
		if(ws){ws.onclose=ws.onmessage=ws.onopen=null;ws.close();}
		pool.agentActivity?.(slot,tag,null);
		backgroundRuns.delete(id);
	};
	backgroundRuns.set(id,close);
	pool.agentActivity?.(slot,tag,id,agents[provider]);
	function alertSession(){
		if(active.host==='Local')return;
		pool.notify(slot,id,agents[provider],()=>{
			if(peer)peer.reveal();else {layout.revealPrimary();setChat(true,false);}
			openInPane(scope);
		});
	}
	function listen(){
		ws=new WebSocket(url);
		ws.onopen=()=>ws.send(JSON.stringify({...scope,op:'get',observeOnly:true}));
		ws.onclose=()=>{
			clearTimeout(timer);
			retry=setTimeout(listen,Math.min(15000,1200*2**Math.min(4,attempt++)));
		};
		ws.onmessage=e=>{
			const msg=JSON.parse(e.data);
			if(msg.history===null||msg.error)return close();
			const state=msg.session||msg.history;
			if(state?.id!==id)return;
			attempt=0;clearTimeout(timer);
			const t=msg.turn||state.turns?.at(-1);
			const approvals=Object.keys(t?.approvals||{}).join(',');
			if(approvals&&approval!==approvals)alertSession();
			approval=approvals;
			if(state.running)return;
			// An automatic queue advance immediately follows the last token.
			timer=setTimeout(()=>{
				const local=localQueues.get(id);
				if(local?.items.length&&!local.paused&&ws.readyState===1){
					const row=local.items[0];
					if(row.owner!==owner||row.agent!==provider||
						(!local.interrupt&&(t?.stopped||t?.error||t?.outcome==='denied')))local.paused=true;
					else{
						ws.send(JSON.stringify({...row,...scope,op:'send',text:row.text+row.extra}));
						local.interrupt=null;local.items.shift();
						if(!local.items.length)localQueues.delete(id);
						return;
					}
				}
				close();
				const row=store.find(x=>x.id===id);
				if(row){
					row.running=false;
					if(state.ref)row.ref=state.ref;
					if(state.nativeTitle&&state.nativeTitle!==row.nativeTitle&&state.nativeTitle!==row.title){
						row.nativeTitle=state.nativeTitle;publishTitle(row,state.nativeTitle);
					}
					if(!t?.login&&!t?.stopped)watchSessionTitle(row,true,t?.id);
					drawRail();historyDraw?.();sessionElement('runningChats')?.refresh?.();
				}
				if(!t?.stopped&&!t?.login)alertSession();
			},180);
		};
	}
	listen();
}
function releaseObservers(){
	for(const close of backgroundRuns.values())close();
	chatDrafts.clear();
}
window.addEventListener('pagehide',releaseObservers,{once:true});
function reset() {
	leaveSession();
	draftProject='';
	loadingChat=restoreJob=null;
	restoreMode();
	selected = null;
	clearReviewScope();
	if(connected)send({op:'watchReviews'});
	ref = null;
	conversation = [];
	busy = false;
	pending = false;
	if (foreground()) delete chatSession.chatId;
	localStorage.removeItem(chatKey());
	localStorage.removeItem(chatKey()+':native');
	useSshLogin();
	draft.value = '';
	setContext(null);
	clearImages();
	empty();
	drawRail();
	loadCatalog();
	input();
	updateControls();
	draft.focus();
}
let previewSession;
// Older bridges retained only 30 commands per turn. Import missing IDs
// from a scoped, read-only log lookup. A current event always owns its status.
function mergeCodexHistory(t,session){
	const id=t.nativeTurn;
	const record=session?.nativeHistory?.get(id);
	if(!record)return false;
	const before=visibleAnswer(t);
	let changed=false;
	if(record.answer&&record.answer.length>before.length&&record.answer.startsWith(before)&&!t.partial){
		t.answer=record.answer;
		t.recoveredNative=true;
		t.answerClipped=false;
		changed=true;
	}
	if(record.actions){
		const actions=t.activities??={};
		for(const a of Object.values(record.actions)){
			if(!Object.hasOwn(actions,a.id)){
				actions[a.id]=a;
				changed=true;
			}else if(actions[a.id].order==null){
				actions[a.id].order=a.order;
				changed=true;
			}
		}
	}
	return changed;
}
async function recoverCodexHistory(rows){
	const session=previewSession,owner=conversation;
	if(!connected||session?.agent!=='codex'||session.id!==selected||!session.ref)return;
	const scope={host:active.host,root:active.root,account:foregroundSession?.account};
	const current=()=>connected&&session===previewSession&&selected===session.id&&owner===conversation&&
		scope.host===active.host&&scope.root===active.root&&scope.account===foregroundSession?.account;
	const targets=rows.filter(t=>{
		if(!t.nativeTurn||t.login||busy&&t===owner.at(-1))return false;
		const count=Object.keys(t.activities||{}).length;
		return count===30||count>=100||t.answerClipped||t.answer?.length>=20000||t.activityClipped||
			(!count&&t.id===t.nativeTurn)||!visibleAnswer(t).trim()&&!t.stopped;
	});
	if(!targets.length)return;
	session.nativeHistory??=new Map();
	for(const t of targets)mergeCodexHistory(t,session);
	const turns=targets.map(t=>t.nativeTurn).filter(id=>!session.nativeHistory.has(id));
	if(!turns.length)return;
	try{
		const {value}=await api('codexReplay',{...scope,ref:session.ref,turns},hostUpgrade||'',AbortSignal.timeout(18000));
		if(!current()||!value?.edits)return;
		let updated=false;
		for(const id of turns){
			const t=owner.find(row=>row.nativeTurn===id);
			if(!t||t.login||busy&&t===owner.at(-1))continue;
			const answer=value.replies?.[id],actions=value.edits[id];
			if(!answer&&!actions)continue;
			session.nativeHistory.set(id,{answer,actions});
			if(!mergeCodexHistory(t,session)||!$('turn-'+t.id))continue;
			const restore=readingAnchor(t.id);
			renderTurn(t,false);
			restore?.();
			updated=true;
		}
		if(updated)scrollEnd();
	}catch{ /* Preserve the complete live snapshot if native logs are offline. */ }
}
// Legacy stream-json used step numbers. ACP replay uses call IDs. If those
// differ, match only a unique turn and the same ordered operations on that path.
function applyRecordedEdits(turn,session){
	const edits=session?.edits;
	if(!edits)return false;
	if(session.agent==='codex'){
		// Only splice a native replay into its own turn. A running stream
		// owns newer status and output, even when its old bridge lacks order.
		const saved=edits[turn.nativeTurn||turn.id];
		if(!saved||!turn.activities)return false;
		let changed=false;
		for(const a of Object.values(saved)){
			const local=turn.activities[a.id];
			if(!local){
				turn.activities[a.id]=a;
				changed=true;
			}else if(local.type===a.type&&Number.isInteger(a.textOffset)&&
				(local.textOffset!==a.textOffset||local.order==null)){
				local.textOffset=a.textOffset;
				local.order=a.order;
				if(a.command?.length>local.command?.length&&a.command.startsWith(local.command))local.command=a.command;
				if(!local.patch&&a.patch||!local.filePatches&&a.filePatches)Object.assign(local,a);
				changed=true;
			}
		}
		return changed;
	}
	const actions=Object.values(turn.activities||{}).filter(a=>a.status==='completed');
	let changed=false;
	if(session.agent==='agy'){
		const prompts=edits.filter(([prompt])=>prompt===turn.prompt?.slice(0,140));
		const recorded=prompts.length===1?prompts[0][1]:[];
		for(const a of actions){
			if(a.patch||!a.path||!['Edit','Write','MultiEdit'].includes(a.type))continue;
			const matches=b=>b.path===a.path&&b.label===a.label&&b.status==='completed';
			const same=actions.filter(matches),hits=recorded.filter(matches);
			const found=hits.find(b=>b.id===a.id)||(same.length===hits.length&&hits[same.indexOf(a)]);
			if(!found?.patch)continue;
			const {patch,positioned,truncated,previewKind}=found;
			Object.assign(a,{patch,positioned,truncated,previewKind});changed=true;
		}
	}else{
		for(const action of actions){
			const found=edits[action.id];
			if(!found?.patch||action.patch||found.type!==action.type||found.file_path!==action.file_path)continue;
			Object.assign(action,found);changed=true;
		}
	}
	return changed;
}
// An older bridge may stop forwarding text after the first reply, even
// though the same user request has started another background command.
function agyStep(a){
	const id=/^agy:(\d{1,9})$/.exec(a?.id);
	return id?Number(id[1]):undefined;
}
// The CLI may stream a single newline between public responses. The
// transcript joins them with two. Only relax whitespace at known boundaries,
// never inside a reply (code, tables and indentation must stay intact).
function agyReplyPrefix(answer,positions,visible){
	if(answer.startsWith(visible))return true;
	if(!positions?.length)return false;
	let start=0,at=0;
	for(const [,end] of positions){
		const part=answer.slice(start,end);
		if(!part||!visible.startsWith(part,at))return part.startsWith(visible.slice(at));
		at+=part.length;
		if(at===visible.length)return true;
		if(visible[at]!=='\n'&&visible[at]!=='\r')return false;
		while(visible[at]==='\n'||visible[at]==='\r')at++;
		start=end+2;
	}
	return false;
}
function positionAgyTools(t,positions){
	if(!positions?.length)return;
	for(const a of Object.values(t.activities||{})){
		const step=agyStep(a);
		if(step==null)continue;
		const previous=positions.findLast(([index])=>index<step);
		a.textOffset=previous?Math.min(t.answer.length,previous[1]):0;
	}
	t.replyPositions=positions;
}
function recoverAgyReplies(history=false,attempt=0,older=null){
	const session=previewSession;
	if(!session||session.id!==selected||session.agent!=='agy'||!connected)return;
	const eligible=t=>t&&!t.login&&t.time&&t.prompt&&(!visibleAnswer(t).trim()||
		Object.values(t.activities||{}).some(a=>agyStep(a)!=null));
	// Empty older pages must not cancel the live poll or strand a later page.
	if(older){
		older=older.filter(eligible);
		if(!older.length)return;
	}
	if(session.readingReplies){
		if(older)(session.olderReplies??=[]).push(older);
		else if(history)session.reloadReplies=true;
		return;
	}
	const owner=conversation,scope={host:active.host,root:active.root,account:foregroundSession?.account};
	const current=()=>previewSession===session&&selected===session.id&&owner===conversation&&
		connected&&scope.host===active.host&&scope.root===active.root&&scope.account===foregroundSession?.account;
	const retry=()=>{
		if(!current()||!busy||!eligible(owner.at(-1))||session.replyTimer)return;
		session.replyTimer=setTimeout(()=>{
			session.replyTimer=null;
			if(!current())return;
			if(document.hidden||!foreground()||$('agents').hidden){retry();return;}
			recoverAgyReplies();
		},12000);
	};
	const last=owner.at(-1);
	const activeJob=!older&&busy&&liveActivity(last);
	const liveStep=activeJob?.type==='commandExecution'?agyStep(activeJob):undefined;
	if(history){clearTimeout(session.replyTimer);session.replyTimer=null;}
	else if(!eligible(last))return;
	else if(liveStep!=null&&session.checkedStep==null){
		clearTimeout(session.replyTimer);session.replyTimer=null;
	}else if(session.replyTimer)return;
	else if(busy&&session.checkedTurn!==last?.id){
		session.checkedTurn=last?.id;
		retry();return;
	}
	if(!older){
		session.checkedTurn=last?.id;
		session.checkedStep=liveStep;
	}
	const targets=older||(history?owner.slice(-24):owner.slice(-1)).filter(eligible);
	if(!targets.length){
		if(session.olderReplies?.length)recoverAgyReplies(true,0,session.olderReplies.shift());
		return;
	}
	session.readingReplies=true;
	let lookupFailed=false;
	void (async()=>{
		const turns=await Promise.all(targets.map(async t=>{
			const bytes=new TextEncoder().encode(t.prompt.trim().replaceAll('\r\n','\n'));
			const digest=await crypto.subtle.digest('SHA-256',bytes);
			return {time:t.time,hash:Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')};
		}));
		if(!current())return;
		const key=JSON.stringify([liveStep,...turns]);
		const stamp=!history&&key===session.replyKey?session.replyStamp:undefined;
		const {value}=await api('agyReplies',{...scope,ref:session.ref,turns,stamp,liveStep},hostUpgrade||'',AbortSignal.timeout(10000));
		if(!current()||!value)return;
		session.replyKey=key;session.replyStamp=value.stamp;
		if(liveStep!=null&&liveStep===value.live?.step&&owner.at(-1)?.id===last.id)
			session.job={...value.live,turn:last.id,checked:Date.now()};
		let changed=false;
		for(const [i,answer] of Object.entries(value.replies||{})){
			const target=targets[i];
			const t=target&&owner.find(row=>row.id===target.id&&row.time===target.time&&row.prompt===target.prompt);
			if(!t||typeof answer!=='string'||!answer.trim())continue;
			const visible=visibleAnswer(t).trim();
			// Never replace a different or newer streamed answer with a log snapshot.
			const positions=value.positions?.[i];
			if(!agyReplyPrefix(answer,positions,visible)||answer===visible&&t.replyPositions)continue;
			if(answer===visible&&!positions?.length)continue;
			t.answer=answer;t.partial='';t.recoveredReply=answer;t.fromTranscript=true;
			positionAgyTools(t,positions);
			if(!$('turn-'+t.id))continue;
			const restore=readingAnchor(t.id);
			renderTurn(t,busy&&t===owner.at(-1));
			restore?.();
			changed=true;
		}
		syncRunStatus();
		if(changed)scrollEnd();
	})().catch(()=>{lookupFailed=true;}).finally(()=>{
		session.readingReplies=false;
		if(session.reloadReplies&&previewSession===session){
			session.reloadReplies=false;
			recoverAgyReplies(true);
		}else if(current()&&session.olderReplies?.length){
			recoverAgyReplies(true,0,session.olderReplies.shift());
		}else if(lookupFailed&&history&&current()&&attempt<2){
			// A settled turn has no live poll. Retry only the read, never the prompt.
			session.replyTimer=setTimeout(()=>{
				session.replyTimer=null;
				if(current())recoverAgyReplies(true,attempt+1,older);
			},attempt?4000:1000);
		}else retry();
	});
}

function recoverEdits(label){
	const session=previewSession;
	if(!session||session.id!==selected||!connected||busy&&session.agent==='claude')return;
	if(label)label.textContent='수정 기록 조회 중…';
	if(!session.loading)session.loading=new Promise(resolve=>{
		const ws=new WebSocket(chat.url);
		const timer=setTimeout(()=>ws.close(),60000);
		const request={...active,...shelf.scope(),op:session.agent==='claude'?'threads':'files',ref:session.ref,agent:session.agent};
		ws.onopen=()=>ws.send(JSON.stringify(request));
		ws.onmessage=e=>{
			const result=JSON.parse(e.data);
			if(!result.files&&!result.threads&&!result.warning&&!result.error)return;
			resolve(result.edits);ws.close();
		};
		ws.onclose=()=>{clearTimeout(timer);resolve(null);};
	});
	session.loading.then(edits=>{
		if(previewSession!==session||session.id!==selected)return;
		if(label?.isConnected)label.textContent=edits?'원본에 일치하는 수정 기록 없음':'기록 조회 실패 · 다시 펼쳐서 재시도';
		if(!edits){session.loading=null;return;}
		session.edits=edits;
		for(const turn of conversation){
			if(!applyRecordedEdits(turn,session)||!$('turn-'+turn.id))continue;
			const restore=readingAnchor(turn.id);
			renderTurn(turn,busy&&turn===conversation.at(-1));
			restore?.();
		}
	});
}
function rememberNative(s){
	if(foregroundSession?.id!==s.id)foregroundSession={id:s.id,agent:s.agent,account:s.account,bot:s.bot,owner:chatKey()};
	linkProject(s);
	if(s.id!==previewSession?.id||s.ref!==previewSession?.ref)
		previewSession=s.ref&&!s.bot&&['agy','claude','codex'].includes(s.agent)?{id:s.id,ref:s.ref,agent:s.agent}:null;
	if(s.bot || !s.ref || !Object.hasOwn(agents,s.agent) || active.host==='Local')return;
	const saved=JSON.stringify({id:s.id,agent:s.agent,ref:s.ref});
	if(localStorage[chatKey()+':native']!==saved)localStorage[chatKey()+':native']=saved;
}
function restoreNative(){
	if(shelf.scope().bot||active.host==='Local')return false;
	let saved;
	try{saved=JSON.parse(localStorage[chatKey()+':native']||'null');}catch{return false;}
	if(!saved?.ref||saved.id!==selected||!Object.hasOwn(agents,saved.agent))return false;
	if(shelf.scope().account&&saved.agent!==agent.value)return false;
	restoreJob={id:selected,token:crypto.randomUUID()};
	loadingChat=selected;
	send({op:'read',ref:saved.ref,agent:saved.agent,historyRequest:restoreJob.token});
	return true;
}
function select(id) {
	if(selected&&selected!==id){
		leaveSession();
		busy=false;conversation=[];empty();input();
	}
	backgroundRuns.get(id)?.();
	restoreJob=null;
	if(selected!==id)clearReviewScope();
	selected = id;
	resumeDraft(id);
	draftProject='';
	drawRail();
	if (foreground()) chatSession.chatId = id;
	localStorage[chatKey()] = id;
	if(connected){
		loadingChat=id;
		updateControls();
		send({ op: 'get', id });
	}
}
function openInPane(s) {
	if(!peer)layout.revealPrimary();
	if(key(s)!==key(active))return notice('원래 작업 폴더를 확인할 수 없습니다.');
	if ((!s.id||s.id!==selected)&&!shelf.canSwitchChat('chat'))return;
	const changed=shelf.useProjectHistory(s);
	if(changed===null)return notice('원래 계정이나 봇을 찾을 수 없어 대화를 열지 않았습니다.');
	if(changed)changeIdentity(false);
	if(s.projectRead){
		if(!chat)connect();
		const owner=chat;
		const read=()=>{
			if(chat===owner&&foreground()&&s.agent===agent.value)readRemote(s);
		};
		if(connected)read();else chat.addEventListener('open',read,{once:true});
		return;
	}
	if(s.id!==selected)reset();
	select(s.id);
	if(!chat)connect();
}
function openHistoryRow(s){
	if(!inSessionScope(readProjects(),s))return notice('이 세션은 원래 서버에서 열 수 있습니다.');
	if(s.projectCopy&&!s.native&&!s.id)return notice('원래 서버에서 세션을 한 번 열어 동기화하세요.');
	if(!hosts.includes(s.host))return notice('원래 SSH 서버를 복원한 뒤 다시 열어 주세요.');
	if(s.native){
		if(s.projectCopy&&s.agent==='agy'&&s.id&&profileChat===undefined)return routeHistory(s);
		if(!s.projectCopy&&!projectOf(readProjects(),s))return readRemote(s);
		return routeHistory({...s,projectRead:true});
	}
	routeHistory(s);
}
function routeHistory(s) {
	if(key(s)===key(active)&&(s.bot||null)===(slot.botId||null)){
		if(s.id!==selected && !shelf.canSwitchChat('chat'))return;
		closeSessionDialog();
		openInPane(s);
		return;
	}
	closeSessionDialog();
	return (peer?.open||open)({host:s.host,root:s.root},null,null,undefined,{row:s,secondary:!!peer});
}
function acceptChanges(files) {
	if (reviewReady) send({ op: 'accept', ids: files.map((c) => c.reviewId) });
}
$('acceptAll').onclick = () => acceptChanges(pendingReviews);
const restorePending=new Map();
function requestRestore(c){
	return new Promise(resolve=>{
		const timeout=setTimeout(()=>{restorePending.delete(c.reviewId);resolve(false);},8000);
		restorePending.set(c.reviewId,pair=>{
			clearTimeout(timeout);restorePending.delete(c.reviewId);
			resolve(pair);
		});
		send({op:'reviewPair',reviewId:c.reviewId});
	});
}
function reversible(c){return c.canCompare&&!c.deleted&&c.removed>0;}
$('rejectAll').onclick=async()=>{
	const rows=pendingReviews.slice();
	if(!connected||!rows.length||!rows.every(reversible)||busy||restorePending.size)return;
	if(!await ask('변경을 되돌릴까요?',rows.length+'개 파일을 편집기에서 이전 내용으로 복원합니다. 변경 이후 다시 수정한 파일은 건너뜁니다. 저장 전 내용을 확인하세요.','편집기에서 복원',{warning:true}))return;
	$('rejectAll').disabled=true;
	let count=0;
	try{
		for(const c of rows){
			const valid=()=>connected&&!busy&&pendingReviews.some(row=>row.reviewId===c.reviewId&&row.file===c.file);
			if(!valid())continue;
			const pair=await requestRestore(c);
			if(!valid()||!pair||!pair[0])continue;
			if(await execute('studio.restoreEdit',uri(c.file),...pair))count++;
		}
		notice(count+' / '+rows.length+'개 복원 · 편집기 내용을 확인한 뒤 저장하세요.');
	}finally{$('rejectAll').disabled=false;}
};
function togglePending(collapsed) {
	$('pendingFiles').hidden = collapsed;
	$('pendingToggle').setAttribute('aria-expanded', String(!collapsed));
}
$('pendingToggle').onclick = () => {
	const collapsed = !$('pendingFiles').hidden;
	if (!collapsed) toggleGit(false);
	togglePending(collapsed);
	localStorage.pendingExpanded = String(!collapsed);
};
// Older workers stored unrelated workspace changes in the transcript.
// Never accept or revert those snapshots to clean up the view. The activity
// parser can still verify explicit shell writes missing the old attribution flag.
const ambientReviews=new Set();
let initialReviews;
function scopeTurnChanges(t){
	if(!t.changes?.some(c=>c.attributed===false))return;
	const written=new Set();
	const actions=Object.values(t.activities||{}).filter(a=>!deniedAction(a));
	for(const {event,step} of expandActions(actions,[],active.root)){
		if(step.kind!=='edit'||step.remoteHost)continue;
		const path=activityLocation(step,event,active.root)?.file;
		if(path)written.add(path);
	}
	t.changes=t.changes.filter(c=>{
		if(c.attributed!==false||written.has(c.file))return true;
		if(c.reviewId)ambientReviews.add(c.reviewId);
		return false;
	});
}
function pruneAmbientReviews(){
	if(ambientReviews.size&&pendingReviews.some(c=>ambientReviews.has(c.reviewId)))
		updateReviews({reviews:pendingReviews,limit:50,automatic:autoCount});
}
function clearReviewScope(){
	ambientReviews.clear();
	initialReviews=null;
	reviewGeneration++;
	autoCount=undefined;
	for(const done of restorePending.values())done(null);
	if(pendingReviews.length)updateReviews({reviews:[],limit:50},true);
	reviewReady=false;
}
// Old servers broadcast a workspace list. Match it only to snapshots in
// this transcript, even when the server sent the list before the turn.
function syncLegacyReviews(){
	if(!legacyReviews||loadingChat)return;
	const ids=new Set(),turns=new Set();
	for(const t of conversation){
		turns.add(t.id);
		for(const c of t.changes||[])if(c.reviewId)ids.add(c.reviewId);
	}
	const reviews=legacyReviews.reviews.filter(c=>ids.has(c.reviewId)||(c.turnId&&turns.has(c.turnId)));
	if(reviewReady&&reviews.length===pendingReviews.length&&reviews.every((c,i)=>c.reviewId===pendingReviews[i].reviewId))return;
	updateReviews({reviews,limit:legacyReviews.limit,automatic:0});
}
function updateReviews({ reviews, limit, automatic },switching=false) {
	reviewReady = true;
	if(ambientReviews.size)reviews=reviews.filter(c=>!ambientReviews.has(c.reviewId));
	const ids = new Set(reviews.map((c) => c.reviewId));
	const prev = new Set(pendingReviews.map((c) => c.reviewId));
	if (pendingReviews.some((c) => !ids.has(c.reviewId))) {
		tokenCache.clear();
		for (const c of pendingReviews) {
			if (ids.has(c.reviewId)) continue;
			for (const i of [0, 1])
				snapshots.delete(uri(c.reviewId + '/' + i + '/' + c.file, 'snapshot').toString());
		}
		// Workspace reviews arrive before the coalesced turn packet. A new
		// revision of the same file must not briefly remove the running diff.
		// The next turn packet replaces it atomically. Real removals still apply now.
		const running=busy?conversation.at(-1):null;
		// Older chat services send the provider but not the owning turn.
		const replacements=new Set(reviews.filter(c=>c.turnId?c.turnId===running?.id:!c.source||c.source===agent.value).map(c=>c.file));
		if(!switching)for (const t of conversation) {
			const live=t===running;
			const kept=t.changes.filter(c=>!c.reviewId||ids.has(c.reviewId)||(live&&replacements.has(c.file)));
			if(kept.length===t.changes.length)continue;
			t.changes=kept;
			if(!$('turn-'+t.id))continue; // Don't append unmounted history below the live turn.
			const restore=readingAnchor(t.id);
			renderTurn(t,live);
			restore?.();
		}
	}
	if (automatic > autoCount)
		notice('이전 ' + (automatic - autoCount) + '개 자동 승인 · 최근 ' + limit + '개 유지');
	autoCount = automatic;
	if (reviews.length && !pendingReviews.length) {
		toggleGit(false);
		togglePending(localStorage.pendingExpanded !== 'true');
	}
	pendingReviews = reviews;
	if(checkpoints)drawCheckpoints();
	$('rejectAll').hidden=!reviews.length||!reviews.every(reversible);
	$('rejectAll').title='모든 변경을 편집기에서 복원';
	$('reviewNoun').textContent='검토 대기';
	$('pendingToggle').title='이 세션에서 아직 승인하지 않은 변경 파일 '+reviews.length+'개';
	$('pendingToggle').setAttribute('aria-label',$('pendingToggle').title);
	$('reviewCount').textContent = String(reviews.length);
	lineStats($('reviewTotals'), reviews);
	$('reviewCount').title =
		'이 대화에서 최근 ' +
		limit +
		'개 파일까지 유지합니다. 초과 시 가장 오래된 변경부터 자동 승인합니다.';
	$('pendingPanel').hidden = !reviews.length;
	const list = $('pendingFiles');
	const rows=new Map([...list.children].map(row=>[row.dataset.file,row]));
	const next=[];
	const byFile=new Map(reviews.map(c=>[c.file,c]));
	const added=reviews.filter(c=>!rows.has(c.file)).map(c=>c.file);
	for(const file of [...added,...rows.keys()]){
		const c=byFile.get(file);
		if(!c)continue;
		const row=rows.get(c.file)||document.createElement('div');
		next.push(row);
		if(row.reviewId===c.reviewId&&c.reviewId)continue;
		row.dataset.file=c.file;
		row.reviewId=c.reviewId;
		row.replaceChildren();
		const compare = () => send({ op: 'reviewPair', reviewId: c.reviewId });
		const hunk = c.patch?.match(/@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@[^\n]*\n((?: [^\n]*\n)*)/);
		const line = hunk ? Math.max(1, Number(hunk[1]) + hunk[2].split('\n').length - 1) : 1;
		const link = button(
			row,
			c.file,
			() => (c.deleted ? compare() : openSource(c.file, line)),
			c.source + ' · ' + c.file,
		);
		link.disabled = c.deleted && !c.canCompare;
		fileName(link, c.file);
		lineStats(el('span', '', row), [c]);
		if (c.canCompare) iconAction(row, 'diff', 'Compare ' + c.file, compare);
		iconAction(row, 'check', 'Accept ' + c.file, () => acceptChanges([c]));
		if (!prev.has(c.reviewId) && c.source !== 'editor') {
			if (imageCache.has(c.file)) {
				imageBytes -= imageCache.get(c.file).size;
				imageCache.delete(c.file);
			}
			agentFileChanged(c);
		}
	}
	reconcileChildren(list,next);
	execute(
		'studio.trackChanges',
		reviews.filter((c) => !c.deleted).map((c) => ({ resource: uri(c.file), patch: c.patch })),
	);
}
function review() {
	toggleGit(true);
	$('changes').scrollTop = 0;
}
function toggleGit(open) {
	$('reviewPanel').classList.toggle('collapsed', !open);
	$('review').setAttribute('aria-expanded', String(open));
	if (!open) {
		$('changes').replaceChildren();
	} else {
		if (pendingReviews.length) togglePending(true);
		git(true);
	}
}
$('review').onclick = () => toggleGit($('reviewPanel').classList.contains('collapsed'));
$('start').onclick = ()=>{if(!pending)reset();else notice('메시지 전송 중입니다. 잠시 후 다시 시도하세요.');};
agent.onchange = () => {
	localStorage[paneKey+'agent']=agent.value;
	shelf.providerChanged();
	changeIdentity(false);
};
const remoteThreads=new Map(), loadingThreads=new Map(), unavailableThreads=new Set();
let historyDraw,openingThread;
// Look up a single native ID. Don't rescan entire SSH histories on each token.
const titleJobs=new Map(), titleChecks=new Map();
const liveTitles=window.top.agentcodeSessionTitles??=new Map();
// Keep inferred labels out of CLI metadata so a delayed rename always wins.
const labelStorage='agentcode.generatedLabels.v2';
const suggestedTitles=window.top.agentcodeSuggestedTitles??=restoreLabels();
const titleKey=s=>JSON.stringify([s.host,s.root,s.agent,s.account||'',s.ref]);
function readSessionTitle(s,owner){
	const url=profileChat===undefined&&location.port==='4173'?'ws://127.0.0.1:4194':owner.url;
	return new Promise(resolve=>{
		const ws=new WebSocket(url);
		const timer=setTimeout(()=>finish(''),15000);
		function finish(value){
			clearTimeout(timer);
			ws.onclose=ws.onmessage=ws.onerror=null;
			ws.close();resolve(value);
		}
		ws.onclose=ws.onerror=()=>finish('');
		ws.onopen=()=>{
			const {host,root,agent,account,ref}=s;
			ws.send(JSON.stringify({op:'title',host,root,agent,account,ref}));
		};
		ws.onmessage=e=>{
			const msg=JSON.parse(e.data);
			if(msg.ref===s.ref&&typeof msg.nativeTitle==='string')finish(msg);
			else if(msg.error||msg.warning)finish('');
		};
	});
}
// CLI names can arrive well after turn one. Only metadata is requested.
// All panes share the latest name, scoped to the exact workspace, provider and profile.
function cacheTitle(s,name){
	if(!s?.ref||s.bot||typeof name!=='string')return false;
	name=name.replace(/\s+/g,' ').trim().slice(0,120);
	const k=titleKey(s);
	if(!name||promptPreview(s,name)||liveTitles.get(k)===name)return false;
	if(!liveTitles.has(k)&&liveTitles.size>=512)liveTitles.delete(liveTitles.keys().next().value);
	liveTitles.set(k,name);
	return true;
}
function receiveTitle(e){
	const rows=store.filter(s=>!s.bot&&s.ref&&e.detail.has(titleKey(s)));
	if(!rows.length)return;
	const data=readProjects();
	let changed=false;
	for(const row of rows)if(indexProject(data,row))changed=true;
	if(changed)saveProjects(data);else drawRail();
	historyDraw?.();sessionElement('runningChats')?.refresh?.();sessionElement('threads')?.refreshNames?.();
}
window.top.addEventListener('agentcodeTitleChanged',receiveTitle);
window.addEventListener('pagehide',()=>window.top.removeEventListener('agentcodeTitleChanged',receiveTitle),{once:true});
function notifyTitles(keys){
	if(keys.size)window.top.dispatchEvent(new CustomEvent('agentcodeTitleChanged',{detail:keys}));
}
function publishTitle(row,name){
	if(cacheTitle(row,name))notifyTitles(new Set([titleKey(row)]));
}
function sameTitleScope(s,w,provider,account){
	return s.ref&&!s.bot&&s.agent===provider&&key(s)===key(w)&&(s.account||'')===(account||'');
}
function watchSessionTitle(s,finished,turnId,refresh=false){
	if(!s?.ref||s.bot||!['codex','claude','agy'].includes(s.agent)||key(s)!==key(active)||!connected)return;
	const {id,agent:provider,account}=s,owner=chat,prior=titleJobs.get(id),k=titleKey(s);
	if(prior&&prior.key===k&&prior.finished===finished&&prior.owner===owner&&prior.turnId===turnId)return;
	const last=titleChecks.get(k);
	if(prior&&refresh)return;
	if(!prior&&last&&last.finished===finished&&(refresh||last.turnId===turnId)&&Date.now()-last.time<(refresh?15000:45000))return;
	if(prior)clearTimeout(prior.timer);
	titleJobs.delete(id);
	const initial=cliTitle(s);
	const named=!!initial;
	if(named&&!finished)return;
	const job={key:k,turnId,finished,owner};
	// Already named sessions still get one check on completion or re-opening.
	const recent=last&&last.turnId!==turnId&&Date.now()-last.time<90000;
	// Headless providers may never create an automatic name. Do not keep
	// launching SSH readers for a missing title on each subsequent turn.
	const delays=named||refresh?[550]:recent?(finished?[550,5000]:[6000]):provider==='agy'?
		(finished?[400,3000,10000,20000,45000]:[2200,9000,20000]):
		(finished?[400,3000,10000]:[4500]);
	function current(){
		const row=store.find(item=>item.id===id);
		return titleJobs.get(id)===job&&chat===owner&&connected&&row&&!row.bot&&
			titleKey(row)===k&&key(row)===key(active)&&
			(shelf.scope().account||'')===(account||'')&&!shelf.scope().bot?row:null;
	}
	function stop(){
		if(titleJobs.get(id)===job)titleJobs.delete(id);
	}
	function next(){
		if(!delays.length||!current())return stop();
		job.timer=setTimeout(async()=>{
			const activeRow=current();
			if(!activeRow||cliTitle(activeRow)!==initial)return stop();
			if(titleChecks.size>=256)titleChecks.delete(titleChecks.keys().next().value);
			titleChecks.set(k,{turnId,finished,time:Date.now()});
			const before=liveTitles.get(k);
			const peers=provider==='agy'?store.filter(item=>sameTitleScope(item,s,provider,account)&&item.ref!==s.ref)
				.map(item=>[item.ref,cliTitle(item)]):[];
			const {nativeTitle:name,nativeTitles}=await readSessionTitle(s,owner).catch(()=>({}));
			const row=current();
			if(!row)return stop();
			if(peers.length&&nativeTitles){
				const priorNames=new Map(peers),changed=new Set();
				for(const item of store){
					if(!sameTitleScope(item,s,provider,account)||!priorNames.has(item.ref)||cliTitle(item)!==priorNames.get(item.ref))continue;
					const next=nativeTitles[item.ref];
					if(next&&next!==item.title&&cacheTitle(item,next))changed.add(titleKey(item));
				}
				notifyTitles(changed);
			}
			// A live rename while this request was in flight wins.
			if(liveTitles.get(k)!==before)return stop();
			if(name&&!promptPreview(row,name)){
				publishTitle(row,name);
				return stop();
			}
			if(finished&&!recent&&provider!=='agy'&&delays.length===1){
				// Some versions only publish a name through thread/list.
				loadRemoteHistory(active,provider);
			}
			next();
		},delays.shift());
	}
	titleJobs.set(id,job);next();
}
function refreshSelectedTitle(){
	if(!foreground()||document.hidden||busy||!selected||!conversation.length||conversation.at(-1).login)return;
	watchSessionTitle(currentSession(),true,conversation.at(-1).id,true);
}
window.addEventListener('focus',refreshSelectedTitle);
document.addEventListener('visibilitychange',refreshSelectedTitle);
function loadRemoteHistory(w=active,only){
	if(!connected || shelf.scope().bot)return;
	if(shelf.scope().account && key(w)!==key(active))return;
	for(const provider of ['codex','claude']){
		if(only&&provider!==only)continue;
		if(shelf.scope().account && provider!==agent.value)continue;
		const source=key(w)+provider;
		if(loadingThreads.has(source))continue;
		const token=crypto.randomUUID();
		const names=new Map();
		for(const s of store)if(sameTitleScope(s,w,provider,shelf.scope().account))names.set(s.ref,cliTitle(s));
		loadingThreads.set(source,{token,w,provider,names});
		send({op:'threads',...w,agent:provider,historyRequest:token});
	}
}
// Native titles are scoped to a workspace and CLI profile. Keep aliases
// separate so resetting a local rename reveals the latest /resume title.
function cliTitle(s){
	if(!s?.ref||s.bot)return '';
	const cached=liveTitles.get(titleKey(s));
	if(cached&&!promptPreview(s,cached))return cached;
	const result=remoteThreads.get(key(s)+s.agent);
	if(result&&(s.account||'')===(result.account||'')){
		const row=result.byRef.get(s.ref);
		if(row?.title&&row.named!==false&&(!s.id||!promptPreview(s,row.title)))return row.title;
	}
	return s.nativeTitle&&!promptPreview(s,s.nativeTitle)?s.nativeTitle:'';
}
// Distinguish a CLI name from the first-prompt preview (the service keeps
// only the first 54 UTF-16 characters, but some providers echo much more).
function promptPreview(s,name){
	if(!name||!s?.title||s.projectCopy)return false;
	const normalized=v=>v.replace(/\s+/g,' ').trim();
	const raw=normalized(s.title),other=normalized(name);
	return other===raw||(s.title.length===54&&raw&&other.startsWith(raw));
}
function restoreLabels(){
	try{
		const rows=JSON.parse(localStorage.getItem(labelStorage)||'[]');
		return new Map(rows.slice(-256).filter(row=>Array.isArray(row)&&row.length===2&&
			typeof row[0]==='string'&&typeof row[1]==='string'&&row[1].length<=80));
	}catch{return new Map();}
}
function saveLabel(k,name){
	if(name)suggestedTitles.set(k,name);else suggestedTitles.delete(k);
	while(suggestedTitles.size>256)suggestedTitles.delete(suggestedTitles.keys().next().value);
	try{localStorage.setItem(labelStorage,JSON.stringify([...suggestedTitles]));}catch{}
	notifyTitles(new Set([k]));
}
if(window===window.top)window.addEventListener('storage',e=>{
	if(e.key!==labelStorage)return;
	const changed=new Set(suggestedTitles.keys());
	suggestedTitles.clear();
	for(const [k,v] of restoreLabels()){suggestedTitles.set(k,v);changed.add(k);}
	notifyTitles(changed);
});
function titleSubject(text){
	const line=text.trim().split(/\r?\n/,1)[0].replace(/^[#>*\s]+/,'').replace(/\s+/g,' ').trim();
	const plain=line.replace(/[!?.~…ㅋㅎㅜㅠ\s👋🙂😊]+$/gu,'').trim();
	if(/^(?:안녕(?:하세요|하십니까|하세용|하세여)?|ㅎㅇ|하이|반가워(?:요)?|반갑(?:습니다|다|네|노|구나|구먼)|헬로|hi|hello|hey)(?:\s*(?:there|친구|클로드|코덱스|codex|claude|antigravity))?$/iu.test(plain))return '가벼운 인사';
	if(/^(?:감사(?:합니다|해요)?|고마워(?:요)?|thanks?(?: you)?|thank you)$/i.test(plain))return '감사 인사';
	const math=plain.match(/^[\d.()\s]+(?:[+\-*/×÷^%][\d.()\s]+)+(?:\s*=.*|\s+(?:계산|얼마|뭐|맞|정답).*)?$/u);
	if(math)return '산술 계산 · '+plain.split(/[=가-힣]/,1)[0].trim().slice(0,30);
	const question=plain.match(/^(.{1,36}?)(?:이란|란|이라는 건|이|가|는|은|의)?\s*(?:뭐|무엇)(?:야|지|냐|예요|에요|인가요|일까|일까요|이야|인지|인가|입니까|임)?(?:\s*(?:알려|설명)해?\s*줘)?$/u);
	if(question&&question[1].trim().length)return question[1].trim()+'의 의미';
	const definition=plain.match(/^(?:what(?:'s| is| are)|explain|define)\s+(.{2,40})$/i);
	if(definition)return definition[1]+' explained';
	const task=plain.replace(/^(?:(?:혹시|지금|우선|일단|제발|그냥)\s+)+/u,'')
		.replace(/(?:이유(?:가)?\s*뭐(?:야|지)|왜\s*(?:이래|그런거야))$/u,'원인 분석')
		.replace(/(?:안\s*되(?:는데|네|고|요)?|안\s*돼(?:요)?|안\s*됨|안\s*하(?:는데|네))\s*(?=원인 분석|$)/u,'오류 ')
		.replace(/(수정|정리|분석|구현|설명|점검|추가|확인|개선|비교|검토|최적화|테스트|요약|작성|변경|해결|실행|설치|검색|조회|삭제|생성|연결|확대|축소)(?:을|를)?\s*(?:좀\s*)?(?:해|할|하|해\s*보|해봐|해주|해\s*주|해\s*볼)\s*(?:줘|주세요|봐|봐줘|줄래|볼까|까|까요|자|자고|실래요|면 돼)?$/u,'$1')
		.replace(/\s+(?:좀\s*)?(?:고쳐|고쳐줘|고쳐\s*주세요)$/u,' 수정')
		.replace(/\s+(?:좀\s*)?(?:만들어|만들어\s*줘|만들어\s*주세요)$/u,' 만들기')
		.replace(/\s+(?:좀\s*)?(?:알려\s*줘|알려\s*주세요|설명해\s*줘)$/u,' 설명')
		.replace(/\s+(?:좀\s*)?(?:해\s*줘|해주세요|해\s*봐|부탁해요?|해\s*줄래|가능해|할 수 있(?:어|나))$/u,'')
		.replace(/\s+/g,' ').trim();
	return task.length>=2?task:line;
}
function provisionalTitle(s){
	const raw=s?.title||'';
	if(!s||s.bot)return raw;
	const inferred=s.ref&&suggestedTitles.get(titleKey(s));
	if(inferred)return inferred;
	if(!raw||s.projectCopy)return raw;
	return titleSubject(raw)||raw;
}
function displayTitle(data,s){
	return sessionAlias(data,s)||cliTitle(s)||provisionalTitle(s);
}
function firstTurnLabel(s,t){
	const prompt=(t.prompt||'').trim().slice(0,1024);
	const reply=(t.answer||'').slice(0,4096).replace(/```[\s\S]*?(?:```|$)/g,'');
	const base=titleSubject(prompt||s.title);
	if(!base||/^(가벼운 인사|감사 인사|산술 계산 · )/.test(base))return base;
	const clean=text=>text.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[`*#~]+/g,' ').replace(/\s+/g,' ').trim();
	const vague=/^(?:이거|이것|이\s*(?:파일|코드|부분|내용|프로젝트)|여기|저거|이거는|관련해서|좀|한번|다시|그냥|계속|확인|분석|수정|정리|설명|진행|검토|고쳐|해|줘|봐|주세요|보자|부탁해|\s|[.!?])+$/u.test(base)||/^(?:continue|check this|fix (?:it|this)|review this)$/i.test(base);
	// Use content-bearing headings, never tool status, code or raw links.
	const headings=reply.matchAll(/^[ \t]*(?:#{1,4}[ \t]+([^\r\n]+)|\*\*([^*\r\n]+)\*\*[ \t]*)$/gm);
	for(const [,header,strong] of headings){
		const name=clean(header||strong).replace(/^(?:\d+[.)]\s*|(?:분석 결과|수정 내용|요약)\s*[:·-]\s*)/,'');
		if(name.length<5||name.length>46||/[\/\\=<>{}]|https?:|(?:습니다|세요|합니다)[.!]?$/i.test(name))continue;
		if(/^(?:주요 |전체 |최종 |현재 |핵심 )?(?:변경|수정|적용|분석|확인|작업|실행|테스트|검증|진행|문제|해결|원인|요약|개선)(?: 내용| 사항| 방법| 결과| 요약| 상황| 현황| 정리| 및 해결)?$/.test(name))continue;
		if(vague||base.length>32||name.split(/\s+/).some(word=>word.length>1&&prompt.includes(word)))return name;
	}
	const file=(prompt+(vague?'\n'+reply:'')).match(/(?:^|[\s/\\`[(])([\w.-]{1,55}\.(?:py|ts|tsx|js|jsx|mjs|go|rs|java|cpp|sh|ipynb|md|csv|json|yaml))\b/i)?.[1];
	if(vague&&file)return file+' · '+(base.match(/수정|분석|검토|정리|설명|확인/)?.[0]||'검토');
	if(vague||base===prompt){
		if(reply.length<160&&/[?？]\s*$/.test(reply)&&!/[?？]/.test(prompt)&&!/\s/.test(base))return '요청 내용 확인';
		const subject=reply.match(/^(?:\s*(?:간단히 말해|결론부터 말하면)[, ]+)?\*\*([^*\r\n]{2,30})\*\*(?:은|는|이란|란)/)?.[1];
		if(subject&&!/[\/\\=<>`]/.test(subject))return clean(subject)+' 개요';
	}
	const short=base.length>44?base.slice(0,42).replace(/\s+\S{0,9}$/u,'')+'…':base;
	return short;
}
function labelFirstAnswer(s,t){
	if(!s.ref||s.bot||!t||t.login||t.stopped||!t.answer||cliTitle(s))return;
	const k=titleKey(s);
	// History may be truncated. Do not retitle a thread from a later turn.
	if(suggestedTitles.has(k)||!t.prompt||(s.title&&!t.prompt.startsWith(s.title)))return;
	const name=firstTurnLabel(s,t);
	if(name&&name!==s.title&&name.length<=80)saveLabel(k,name);
}
function rememberThreads(w,agent,threads,priorNames){
	const scope=shelf.scope();
	const byRef=new Map(threads.map(t=>[t.id,t]));
	const updates=new Set();
	for(const s of store){
		if(!sameTitleScope(s,w,agent,scope.account))continue;
		const t=byRef.get(s.ref);
		if(!t)continue;
		const current=cliTitle(s);
		if(priorNames&&current&&current!==priorNames.get(s.ref))Object.assign(t,{title:current,named:true});
		else if(t.named&&t.title&&t.title!==s.title&&cacheTitle(s,t.title))updates.add(titleKey(s));
	}
	remoteThreads.set(key(w)+agent,{w:{host:w.host,root:w.root},agent,threads,byRef,account:scope.account,loaded:Date.now()});
	// Update project copies in other SSH views even if this CLI thread has
	// already been imported into the chat service.
	const data=readProjects();
	let changed=false;
	for(const s of projectCopies(data)){
		if(!s.ref||s.bot||s.agent!==agent||key(s)!==key(w)||(s.account||'')!==(scope.account||''))continue;
		const row=byRef.get(s.ref);
		if(row?.named&&row.title)cacheTitle(s,row.title);
		if(row&&indexProject(data,{...s,projectCopy:false,title:row.title,time:row.time*1000}))changed=true;
	}
	if(changed)saveProjects(data);
	else if(!updates.size&&selected&&key(w)===key(active)&&agent===currentSession()?.agent)drawRail();
	notifyTitles(updates);
}
// The default profile service lists sessions across SSH aliases. A shared
// folder path, title or CLI reference never implies shared membership.
function inSessionScope(data,s){
	if(s.host===active.host)return true;
	const folder=projectOf(data,s);
	return !!folder&&data.folders.some(f=>f.id===folder);
}
function mergedHistory(data,hidden=false,extra=[]){
	const rows=store.map(s=>({...s}));
	const refs=new Map(rows.filter(s=>s.ref).map(s=>[key(s)+s.agent+':'+s.ref,s]));
	for(const {w,agent,threads} of remoteThreads.values()){
		for(const t of threads){
			const id=key(w)+agent+':'+t.id;
			const known=refs.get(id);
			if(known){
				if(!known.running && known.nativeTime!=null && t.time*1000>known.nativeTime){
					known.native=true;known.time=t.time*1000;
				}
				continue;
			}
			const row={...w,agent,ref:t.id,title:t.title,time:t.time*1000,native:true,...shelf.scope()};
			refs.set(id,row);
			rows.push(row);
		}
	}
	// The search dialog may also include metadata from this folder's other
	// registered profiles. Keep those rows out of the active conversation store.
	const seen=new Set(rows.flatMap(projectKeys));
	for(const s of extra){
		const keys=projectKeys(s);
		if(keys.some(k=>seen.has(k)))continue;
		rows.push({...s});
		for(const k of keys)seen.add(k);
	}
	for(const s of projectCopies(data))if(!projectKeys(s).some(k=>seen.has(k)))rows.push(s);
	const visible=[];
	let hasHidden=false;
	for(const s of rows){
		if(!inSessionScope(data,s))continue;
		const isHidden=isHiddenSession(data,s);
		if(isHidden)hasHidden=true;
		if(isHidden!==hidden)continue;
		s.title=displayTitle(data,s);
		visible.push(s);
	}
	visible.sort((a,b)=>Number(key(b)===key(active))-Number(key(a)===key(active))||b.time-a.time);
	return {rows:visible,hasHidden};
}
function readRemote(s){
	if(!connected||openingThread)return;
	if(!shelf.canSwitchChat('chat'))return;
	openingThread={token:crypto.randomUUID(),row:s};
	send({op:'read',host:s.host,root:s.root,agent:s.agent,ref:s.ref,historyRequest:openingThread.token});
	historyDraw?.();
}
function historyScope(){
	if(!shelf||!chat)return null;
	const {account,bot}=shelf.scope();
	return JSON.stringify([active.host,active.root,bot||'',account||'',account?agent.value:'',chat?.url]);
}
const historySide=peer?'right':'left';
function otherHistory(){
	const other=paneHistory[peer?'left':'right'];
	const scope=historyScope();
	return scope&&other?.scope()===scope?other:null;
}
function importHistory(){
	const other=otherHistory();
	if(!other)return;
	const ids=new Set(store.map(row=>row.id));
	for(const row of other.rows())if(!ids.has(row.id))store.push({...row});
	for(const [source,result] of other.threads){
		if((remoteThreads.get(source)?.loaded||0)<result.loaded)remoteThreads.set(source,structuredClone(result));
	}
}
paneHistory[historySide]={scope:historyScope,rows:()=>store,threads:remoteThreads,
	refresh(){if(historyDraw){importHistory();historyDraw();}},
};
window.addEventListener('pagehide',()=>{
	delete paneHistory[historySide];
	if(peer)closeSessionDialog();
},{once:true});
function historyPanel() {
	refreshSelectedTitle();
	importHistory();
	// One CLI table lookup updates the known Antigravity sessions together.
	const agy=store.find(s=>sameTitleScope(s,active,'agy',shelf.scope().account)&&!s.running);
	if(agy&&currentSession()?.agent!=='agy'&&!shelf.scope().bot)watchSessionTitle(agy,true,undefined,true);
	showHistory();
	if(connected){send({op:'list'});loadRemoteHistory();historyDraw?.();}
	else notice('연결을 복구하는 동안 저장된 목록을 표시합니다.');
}
$('history').onclick = historyPanel;
function agentMark(parent, id) {
	const image = el('img', '', parent);
	image.className = 'agentMark';
	image.src = window.agentIcons[id];
	image.alt = '';
	image.title = agents[id];
}
function hostLabel(parent, host) {
	const label = el('span', host === 'Local' ? 'Local' : 'SSH · ' + host, parent);
	label.className = 'hostLabel';
	label.dataset.remote = String(host !== 'Local');
	label.title = host;
	icon(label, host === 'Local' ? 'desktop' : 'server');
}
function historyRow(parent, s, onSelect, hidden=false) {
	const row = button(parent, '', onSelect, [s.title, agents[s.agent], s.host, s.root].join('  ·  '));
	row.className = 'historyRow';
	if(hidden)row.disabled=true;
	else renameControl(parent,row,s);
	if (s.id && s.id === selected) row.setAttribute('aria-current', 'true');
	const mark = el('span', '', row);
	mark.className = 'agentBadge';
	mark.dataset.agent = s.agent;
	agentMark(mark, s.agent);
	const text = el('span', '', row);
	text.className = 'historyText';
	const top = el('span', '', text);
	top.className = 'historyTitle';
	el('strong', s.title || 'New conversation', top);
	if (s.running) el('span', 'Working', top).className = 'running';
	const date = new Date(s.time);
	if (Number.isFinite(date.getTime())) {
		const now = new Date();
		const time = el(
			'time',
			date.toDateString() === now.toDateString()
				? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
				: date.toLocaleDateString([], {
						month: 'short',
						day: 'numeric',
						...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
					}),
			top,
		);
		time.title = date.toLocaleString();
	}
	const sub = el('span', '', text);
	sub.className = 'historyMeta';
	el('span', agents[s.agent]+(s.native?' · CLI':''), sub);
	hostLabel(sub, s.host);
	const folder = el('span', '', sub);
	folder.className = 'historyFolder';
	icon(folder, 'folder');
	el('bdi', basename(s.root), folder);
	folder.title = s.root;
}
// Projects are local labels shared across panes. A CLI thread keeps its
// membership when imported into a new AgentCode session or resumed over SSH.
const projectStorage='agentcode.chatProjects.v1';
function readProjects(){
	try{
		const data=JSON.parse(localStorage.getItem(projectStorage));
		if(Array.isArray(data?.folders)&&data.members)return data;
	}catch{}
	return {folders:[],members:{}};
}
function projectKeys(s){
	const scope=[s.host,s.root,s.agent,s.account||'',s.bot||''];
	const keys=[];
	if(s.ref)keys.push(JSON.stringify([...scope,'cli',s.ref]));
	if(s.id)keys.push(JSON.stringify([...scope,'chat',s.id]));
	return keys;
}
// Keep custom display names separate from CLI transcripts and generated titles.
function sessionAlias(data,s){
	if(!data.titles||!s)return '';
	for(const k of projectKeys(s))if(data.titles[k])return data.titles[k];
	return '';
}
function currentSession(){
	if(!selected)return;
	return store.find(s=>s.id===selected)||(recentProjectSession?.id===selected?recentProjectSession:undefined);
}
async function renameSession(s){
	const dataForRename=readProjects(),previous=sessionAlias(dataForRename,s);
	if(!inSessionScope(dataForRename,s))return;
	const value=await sessionAsk('세션 이름 변경','이 기기의 AgentCode에 표시되는 이름입니다. CLI 원본 기록은 유지됩니다.','저장',{
		input:'세션 이름',initial:displayTitle(dataForRename,s),limit:120,scope:agents[s.agent]+' · '+s.host+' / '+basename(s.root),
		resetLabel:previous?'원래 이름':undefined
	});
	if(value===null||value===previous||(!previous&&value===displayTitle(dataForRename,s)))return;
	if(!inSessionScope(readProjects(),s))return;
	// A running turn can acquire a CLI reference while the dialog is open.
	const latest=s.id&&store.find(row=>row.id===s.id);
	const keys=projectKeys(latest?.ref?latest:s);
	if(!keys.length)return;
	const data=readProjects();
	data.titles??={};
	for(const k of keys)delete data.titles[k];
	if(value)data.titles[keys[0]]=value;
	if(!saveProjects(data))return;
	historyDraw?.();
	sessionElement('threads')?.refreshNames?.();
}
function isHiddenSession(data,s){
	return !!(s?.ref&&!s.running&&data.hiddenThreads?.[projectKeys(s)[0]]);
}
function forgetSession(id){
	if(!id)return;
	if(selected===id)reset();
	if(recentProjectSession?.id===id)recentProjectSession=undefined;
	localQueues.delete(id);
	chatDrafts.delete(id);
	store=store.filter(s=>s.id!==id);
	sessionElement('historyPanel')?.forget?.(id);
}
function removeFromService(s){
	// A project can contain sessions from another SSH host or profile.
	// Address the original service and wait for its answer before editing the list.
	return new Promise((resolve,reject)=>{
		const ws=new WebSocket(sessionEndpoint(s.host,s.agent,s.account));
		const timer=setTimeout(()=>ws.close(),10000);
		ws.onopen=()=>ws.send(JSON.stringify({op:'remove',id:s.id,ref:s.bot?undefined:s.ref,
			host:s.host,root:s.root,agent:s.agent,account:s.account,bot:s.bot}));
		ws.onmessage=e=>{
			const msg=JSON.parse(e.data);
			if(msg.removed||msg.absent)resolve(msg);
			else reject(Error(msg.error||'세션 삭제를 확인하지 못했습니다.'));
			ws.close();
		};
		ws.onclose=()=>{clearTimeout(timer);reject(Error('채팅 서비스 연결을 확인하세요.'))};
	});
}
async function deleteSession(s){
	const id=s.id;
	if(s.running||id&&selected===id&&(busy||pending))return notice('작업을 종료한 뒤 삭제하세요.');
	if(!await sessionAsk('세션을 삭제할까요?',s.ref?
		'AgentCode 대화와 프로젝트 연결을 삭제합니다. CLI 원본은 숨긴 세션에서 다시 표시할 수 있습니다. 작업 파일은 유지됩니다.':
		'AgentCode 대화와 프로젝트 연결을 삭제합니다. 이 작업은 되돌릴 수 없습니다. 작업 파일은 유지됩니다.',
		'삭제',{warning:true,scope:[s.title,agents[s.agent],s.host,s.root].filter(Boolean).join(' · ')}))return;
	try{
		if(!inSessionScope(readProjects(),s))return;
		const result=await removeFromService(s);
		const data=readProjects();
		const removed={...s,id:result.removed||id,ref:result.ref||s.ref};
		if(removed.ref&&suggestedTitles.has(titleKey(removed)))saveLabel(titleKey(removed),null);
		for(const k of new Set([...projectKeys(s),...projectKeys(removed)])){
			delete data.members[k];
			if(data.titles)delete data.titles[k];
		}
		if(removed.ref){
			data.hiddenThreads??={};
			data.hiddenThreads[projectKeys(removed)[0]]=true;
		}
		forgetSession(removed.id);
		saveProjects(data);
		if(removed.id)localStorage.setItem('agentcode.removedChat',removed.id);
		historyDraw?.(true);
		sessionElement('threads')?.refreshNames?.();
	}catch(e){notice(e.message)}
}
function renameControl(parent,row,s){
	const edit=button(parent,'',()=>renameSession(s),'세션 이름 변경 (F2)');
	edit.className='renameSession';
	edit.setAttribute('aria-label','세션 이름 변경 · '+(s.title||'새 대화'));
	icon(edit,'rename');
	const remove=button(parent,'',()=>deleteSession(s),'세션 삭제 (Delete)');
	remove.className='deleteSession';
	remove.setAttribute('aria-label','세션 삭제 · '+(s.title||'새 대화'));
	icon(remove,'trash');
	row.setAttribute('aria-keyshortcuts','F2 Delete');
	row.addEventListener('keydown',e=>{
		if(!['F2','Delete'].includes(e.key)||e.isComposing||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return;
		e.preventDefault();e.stopPropagation();
		if(!e.repeat)(e.key==='F2'?edit:remove).click();
	});
}
function projectOf(data,s){
	for(const k of projectKeys(s))if(data.members[k])return data.members[k];
	return '';
}
function projectCopies(data){
	const folders=new Set(data.folders.map(f=>f.id)),result=[];
	for(const [k,folder] of Object.entries(data.members)){
		if(!folders.has(folder))continue;
		let parts;
		try{parts=JSON.parse(k);}catch{continue;}
		if(!Array.isArray(parts)||parts.length!==7||parts.some(x=>typeof x!=='string'))continue;
		const [host,root,agent,account,bot,kind,value]=parts;
		if(!host||!root||!value||!Object.hasOwn(agents,agent)||!['chat','cli'].includes(kind))continue;
		const meta=data.index?.[k];
		const native=kind==='cli'&&!bot&&Object.hasOwn(agents,agent);
		const id=kind==='chat'?value:meta?.id;
		result.push({host,root,agent,account:account||undefined,bot:bot||undefined,id,
			ref:kind==='cli'?value:undefined,native,projectCopy:true,
			nativeTitle:meta?.nativeTitle,title:meta?.title||basename(root)+' · '+value.slice(0,8),time:meta?.time});
	}
	return result;
}
function indexProject(data,s){
	if(!s||s.projectCopy)return;
	const k=projectKeys(s).find(key=>data.members[key]);
	if(!k)return;
	data.index??={};
	const old=data.index[k];
	const named=cliTitle(s)||(s.ref?old?.nativeTitle:undefined);
	const entry={id:s.id||old?.id,title:(named||provisionalTitle(s))?.slice(0,160)||old?.title,nativeTitle:named||undefined,time:s.time||old?.time};
	if(JSON.stringify(entry)===JSON.stringify(old))return;
	data.index[k]=entry;
	return true;
}
function saveProjects(data){
	for(const k in data.index)if(!data.members[k])delete data.index[k];
	try{localStorage.setItem(projectStorage,JSON.stringify(data));drawRail();return true;}
	catch{notice('프로젝트를 저장할 공간이 부족합니다.');return false;}
}
let recentProjectSession;
// The first rail takes space from the editor, keeping the chat and its
// toggle stationary. A split pane's iframe cannot paint outside its bounds,
// so its temporary rail lives in the preceding column of the same dock.
const projectDock=peer?parent.document.getElementById('chatDock'):layout.dock;
const projectPane=projectDock.ownerDocument.createElement('nav');
projectPane.hidden=true;
projectPane.className='projectPane';
projectPane.id=peer?'secondProjectPane':'projectPane';
if(peer){
	projectDock.querySelector('#secondProjectPane')?.remove();
	projectDock.append(projectPane);
}else projectDock.before(projectPane);
projectPane.setAttribute('aria-label','대화 프로젝트');
const projectHead=el('div','',projectPane);
projectHead.className='railHead';
el('strong','프로젝트',projectHead);
// Project folders share one data model across management, the rail and both
// chat panes. Existing folders without a parent remain at the root.
function projectTree(data){
	const children=new Map(),seen=new Set(),rows=[];
	for(const f of data.folders){
		const parent=f.parent||'';
		if(!children.has(parent))children.set(parent,[]);
		children.get(parent).push(f);
	}
	function visit(f,ancestors){
		if(seen.has(f.id))return;
		seen.add(f.id);
		rows.push({...f,ancestors,path:[...ancestors.map(a=>a.name),f.name].join(' / ')});
		for(const child of children.get(f.id)||[])visit(child,[...ancestors,f]);
	}
	for(const root of children.get('')||[])visit(root,[]);
	// Recover rows with missing parents after an older client edits the list.
	for(const f of data.folders)if(!seen.has(f.id))visit(f,[]);
	return rows;
}
async function editProjectFolder(folder,parent){
	if(sessionDocument.getElementById('decision'))return;
	const parentId=folder?.parent||parent?.id;
	const duplicate=(data,name)=>data.folders.some(f=>
		f.id!==folder?.id&&f.parent===parentId&&f.name.toLowerCase()===name.toLowerCase());
	const prompt=sessionAsk(folder?'프로젝트 이름 변경':parent?'새 폴더':'새 프로젝트',
		'대화 목록에서만 적용됩니다. 작업 폴더와 서버 파일은 그대로 유지됩니다.',
		folder?'저장':'만들기',{input:'프로젝트 이름',initial:folder?.name||'',limit:48,scope:parent?.path||folder?.path});
	const field=sessionDocument.getElementById('decision').querySelector('input');
	const message=sessionDocument.getElementById('decisionText'),description=message.textContent;
	const validate=()=>{
		const value=field.value.trim();
		const taken=duplicate(readProjects(),value);
		message.textContent=taken?'이 위치에 같은 이름의 폴더가 있습니다.':description;
		field.setAttribute('aria-invalid',String(taken));
		sessionDocument.getElementById('decisionAccept').disabled=!value||taken;
	};
	field.addEventListener('input',validate);
	const name=await prompt;
	if(!name)return;
	const data=readProjects();
	if(duplicate(data,name))return notice('이 위치에 같은 이름의 폴더가 있습니다.');
	const id=folder?.id||crypto.randomUUID();
	if(folder){
		const row=data.folders.find(f=>f.id===id);
		if(!row)return notice('다른 창에서 삭제된 폴더입니다.');
		row.name=name;
	}else{
		if(parentId&&!data.folders.some(f=>f.id===parentId))return notice('상위 폴더가 삭제되었습니다.');
		data.folders.unshift({id,name,parent:parentId});
	}
	return {data,id};
}
async function deleteProjectFolder(folder){
	const hasChildren=readProjects().folders.some(f=>f.parent===folder.id);
	const detail='직접 담긴 대화는 미분류로 이동합니다. '+(hasChildren?'하위 폴더는 한 단계 위로 이동합니다. ':'')+'서버의 파일과 세션은 삭제되지 않습니다.';
	if(!await sessionAsk('프로젝트 폴더를 삭제할까요?',detail,'프로젝트 삭제',{scope:folder.path||folder.name,warning:true}))return false;
	const data=readProjects();
	data.folders=data.folders.filter(f=>f.id!==folder.id);
	for(const child of data.folders)if(child.parent===folder.id)child.parent=folder.parent;
	for(const k in data.members)if(data.members[k]===folder.id)delete data.members[k];
	folded.delete(folder.id);
	return saveProjects(data);
}
async function changeRailFolder(folder,parent){
	const result=await editProjectFolder(folder,parent);
	if(!result)return;
	const {data,id}=result;
	projectSearch.value='';
	if(parent)folded.delete(parent.id);
	if(!saveProjects(data))return;
	const group=[...projectList.children].find(row=>row.dataset.folder===id);
	const target=group?.querySelector(folder?'.railFolder button':'.railNew');
	target?.scrollIntoView({block:'nearest'});
	target?.focus({preventScroll:true});
}
const addProject=button(projectHead,'',()=>changeRailFolder(),'새 프로젝트 폴더');
addProject.setAttribute('aria-label','새 프로젝트 폴더');
addProject.id=peer?'secondRailAdd':'railAdd';
icon(addProject,'plus');
icon(button(projectHead,'',()=>openRail(false),'목록 접기'),'collapse');
const projectSearch=el('input','',projectPane);
projectSearch.type='search';
projectSearch.placeholder='프로젝트 및 세션 검색';
projectSearch.setAttribute('aria-label',projectSearch.placeholder);
projectSearch.oninput=()=>drawRail();
const projectList=el('div','',projectPane);
projectList.className='railList';
const railManage=button(projectPane,'프로젝트 관리',()=>showHistory(false),'대화 이동 · 이름 변경 · 삭제');
railManage.className='railManage';
icon(railManage,'folder');
let draftProject='',railWide=false;
const railPref=paneKey+'chat.projectsPinned';
const folded=new Set(['']);
const projectShortcut=button($('history').parentElement,'',()=>openRail(projectPane.hidden),'프로젝트 목록');
projectShortcut.id='chatProjectButton';
projectShortcut.setAttribute('aria-label','대화 프로젝트');
if(!peer)projectShortcut.setAttribute('aria-controls',projectPane.id);
icon(projectShortcut,'folder');
projectShortcut.parentElement.prepend(projectShortcut);
function openRail(open,persist=true){
	if(!open)closeFolderOptions();
	const changed=open===projectPane.hidden;
	projectPane.hidden=!open;
	if(changed&&!peer&&!projectDock.classList.contains('dragging'))requestAnimationFrame(layout.notifyEditor);
	projectShortcut.setAttribute('aria-expanded',String(open));
	if(persist&&railWide)localStorage[railPref]=open?'1':'0';
	if(open){
		drawRail();
		if(changed&&persist)loadRemoteHistory();
	}
}
if(!peer)new ResizeObserver(([entry])=>{
	const wide=entry.borderBoxSize[0].inlineSize>=568;
	if(wide===railWide)return;
	railWide=wide;
	openRail(wide&&localStorage[railPref]!=='0',false);
}).observe($('agents'),{box:'border-box'});
function dismissRail(){if(!railWide)openRail(false);}
function outsideProjects(e){
	if(folderOptions&&!projectPane.contains(e.target))closeFolderOptions();
	if(!railWide&&!projectPane.hidden&&!projectPane.contains(e.target)&&!projectShortcut.contains(e.target)&&!e.target.closest('dialog'))dismissRail();
}
document.addEventListener('pointerdown',outsideProjects);
if(peer){
	projectDock.ownerDocument.addEventListener('pointerdown',outsideProjects);
	peer.closeProjects=()=>openRail(false);
	window.addEventListener('pagehide',()=>{
		projectDock.ownerDocument.removeEventListener('pointerdown',outsideProjects);
		projectPane.remove();
	},{once:true});
}
let folderOptions;
function closeFolderOptions(restore=false){
	if(!folderOptions)return;
	const {menu,trigger}=folderOptions;
	menu.hidden=true;
	trigger.setAttribute('aria-expanded','false');
	if(restore)trigger.focus();
	folderOptions=null;
}
projectPane.addEventListener('pointerdown',e=>{
	if(!e.target.closest('.railOptions,.railFolderActions'))closeFolderOptions();
});
projectPane.onkeydown=e=>{
	if(e.key!=='Escape')return;
	if(folderOptions){e.preventDefault();closeFolderOptions(true);}
	else if(!projectSearch.value){openRail(false);projectShortcut.focus();}
};
function folderActions(group,head,toggle,f,restore){
	const trigger=button(head,'',()=>show(menu.hidden),'폴더 관리');
	trigger.className='railOptions';
	trigger.setAttribute('aria-label',f.name+' 폴더 관리');
	trigger.setAttribute('aria-expanded','false');
	icon(trigger,'more');
	const menu=el('div','',group);
	menu.hidden=true;
	menu.className='railFolderActions';
	menu.setAttribute('role','group');
	menu.setAttribute('aria-label',f.name+' 폴더 작업');
	function show(open,focus=true){
		closeFolderOptions();
		if(!open)return;
		menu.hidden=false;
		trigger.setAttribute('aria-expanded','true');
		folderOptions={menu,trigger,id:f.id};
		if(!focus)return;
		menu.querySelector('button').focus({preventScroll:true});
		menu.scrollIntoView({block:'nearest'});
	}
	function run(action){
		closeFolderOptions();
		toggle.focus({preventScroll:true});
		action();
	}
	const rename=()=>changeRailFolder(f);
	const remove=async()=>{if(await deleteProjectFolder(f))addProject.focus();};
	button(menu,'새 폴더',()=>run(()=>changeRailFolder(null,f)));
	button(menu,'이름 변경',()=>run(rename));
	button(menu,'삭제',()=>run(remove)).className='railDelete';
	if(restore)show(true,false);
	head.oncontextmenu=e=>{e.preventDefault();show(true);};
	toggle.setAttribute('aria-keyshortcuts','F2 Delete');
	toggle.onkeydown=e=>{
		if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
		if(e.key!=='F2'&&e.key!=='Delete')return;
		e.preventDefault();e.stopPropagation();
		if(!e.repeat)run(e.key==='F2'?rename:remove);
	};
}
function startProject(folder,provider){
	if(!shelf.canSwitchChat('chat'))return;
	if(provider&&provider!==agent.value&&shelf.scope().bot)return notice('봇에 지정된 에이전트만 사용할 수 있습니다.');
	closeSessionDialog();
	folded.delete(folder.id);
	projectSearch.value='';
	if(provider&&provider!==agent.value){
		// A project creates a blank chat in the selected provider's account.
		// Never restore a previous thread or carry its native ID into this send.
		agent.value=provider;
		localStorage[paneKey+'agent']=provider;
		shelf.providerChanged();
		changeIdentity(false);
		draft.value='';setContext(null);clearImages();input();
	}else reset();
	draftProject=folder.id;
	drawRail();
	dismissRail();
	draft.focus();
}
function drawRail(){
	const data=readProjects();
	if(draftProject&&!data.folders.some(f=>f.id===draftProject))draftProject='';
	const current=currentSession();
	const customName=displayTitle(data,current).replace(/\s+/g,' ').trim();
	const id=current?projectOf(data,current):draftProject;
	const activeFolder=data.folders.find(f=>f.id===id);
	const label=$('place');
	label.classList.toggle('sessionTitle',!!customName);
	if(active.host!=='Local'&&(customName||activeFolder))label.dataset.host=active.host;
	else delete label.dataset.host;
	label.lastChild.textContent=customName||activeFolder?.name||active.host+'  /  '+basename(active.root);
	label.title=[customName,activeFolder?.name,active.host,active.root].filter(Boolean).join(' · ');
	const welcome=$('welcome')?.querySelector('p');
	if(welcome)welcome.textContent=[activeFolder?.name,agents[agent.value],basename(active.root)].filter(Boolean).join('  ·  ');
	if(projectPane.hidden)return;
	const query=projectSearch.value.toLowerCase().trim();
	const top=projectList.scrollTop;
	const opened=folderOptions?.id;
	closeFolderOptions();
	projectList.replaceChildren();
	const groups=new Map();
	for(const s of mergedHistory(data).rows){
		const k=projectOf(data,s);
		if(!groups.has(k))groups.set(k,[]);
		groups.get(k).push(s);
	}
	const tree=[...projectTree(data),{id:'',name:'미분류',path:'미분류',ancestors:[]}];
	const counts=new Map(),visible=new Set();
	for(const f of tree){
		const all=groups.get(f.id)||[];
		const match=!query||f.path.toLowerCase().includes(query);
		const rows=match?all:all.filter(s=>[s.title,s.host,s.root,agents[s.agent]].join(' ').toLowerCase().includes(query));
		groups.set(f.id,rows);
		if(!rows.length&&!match)continue;
		for(const item of [...f.ancestors,f]){
			visible.add(item.id);
			counts.set(item.id,(counts.get(item.id)||0)+rows.length);
		}
	}
	for(const f of tree){
		if(!visible.has(f.id)||(!query&&f.ancestors.some(a=>folded.has(a.id))))continue;
		const rows=groups.get(f.id)||[];
		const group=el('div','',projectList);
		group.className='railGroup';
		group.dataset.folder=f.id;
		if(f.ancestors.length)group.style.paddingLeft=Math.min(3,f.ancestors.length)*10+'px';
		const head=el('div','',group);
		head.className='railFolder';
		if(f.id&&f.id===id)head.classList.add('current');
		const toggle=button(head,'',()=>{
			if(folded.has(f.id))folded.delete(f.id);else folded.add(f.id);
			if(data.folders.some(child=>child.parent===f.id)&&!query){
				drawRail();
				[...projectList.children].find(row=>row.dataset.folder===f.id)?.querySelector('.railFolder button').focus({preventScroll:true});
			}else expand(!folded.has(f.id));
		},f.path);
		icon(toggle,'chevron');
		el('span',f.name,toggle);
		el('small',String(counts.get(f.id)||0),toggle);
		const plus=button(head,'',()=>startProject(f),f.name+' · 새 세션 · '+active.host+' / '+basename(active.root));
		plus.className='railNew';
		plus.setAttribute('aria-label',f.name+' 새 세션');
		icon(plus,'plus');
		if(f.id)folderActions(group,head,toggle,f,opened===f.id);
		const list=el('div','',group);
		list.className='railSessions';
		function expand(on){
			toggle.setAttribute('aria-expanded',String(on));
			list.hidden=!on;
		}
		expand(!!query||!folded.has(f.id));
		if(f.id&&f.id===draftProject&&!selected){
			const fresh=button(list,'새 세션 · '+agents[agent.value],()=>{dismissRail();draft.focus();});
			fresh.setAttribute('aria-current','true');
			icon(fresh,'send');
		}
		if(f.id)rows.sort((a,b)=>Number(b.host===active.host)-Number(a.host===active.host)||a.host.localeCompare(b.host)||a.agent.localeCompare(b.agent)||b.time-a.time);
		let previousHost;
		for(const s of rows){
			if(f.id&&s.host!==previousHost){
				previousHost=s.host;
				const location=el('div',s.host==='Local'?'Local':'SSH · '+s.host,list);
				location.className='railProjectHost';
				icon(location,s.host==='Local'?'desktop':'server');
			}
			const line=el('div','',list);
			line.className='railSession';
			const row=button(line,'',()=>{
				if(openingThread)return;
				dismissRail();
				if(s.id&&s.id===selected)return draft.focus();
				openHistoryRow(s);
			},[s.title,agents[s.agent],s.host,s.root].join(' · '));
			row.className='railOpen';
			renameControl(line,row,s);
			agentMark(row,s.agent);
			const text=f.id?el('span','',row):row;
			el('span',s.title||'새 대화',text).className='railTitle';
			if(f.id){
				text.className='projectSessionInfo';
				el('small',agents[s.agent]+' · '+basename(s.root),text);
			}
			if(s.id&&s.id===selected)row.setAttribute('aria-current','true');
			if(s.running)el('i','',row).title='작업 중';
		}
		if(!list.childElementCount&&!data.folders.some(child=>child.parent===f.id))button(list,'첫 세션 시작',()=>startProject(f)).className='railEmpty';
	}
	if(!projectList.childElementCount)el('p','검색 결과가 없습니다.',projectList);
	projectList.scrollTop=top;
}
window.addEventListener('storage',e=>{
	if(e.key==='agentcode.removedChat'&&e.newValue){forgetSession(e.newValue);historyDraw?.(true)}
	else if(e.key!==projectStorage)return;
	drawRail();
	sessionElement('threads')?.refreshNames?.();
	if(connected)send({op:'list'});
});

function linkProject(s){
	if(!s.id)return;
	const known=store.find(row=>row.id===s.id);
	if(!s.nativeTitle&&known?.nativeTitle&&titleKey(known)===titleKey(s))s={...s,nativeTitle:known.nativeTitle};
	if(!s.title&&(known?.title||s.turns?.[0]?.prompt))s={...s,title:known?.title||s.turns[0].prompt.slice(0,120)};
	if(s.nativeTitle&&s.nativeTitle!==s.title&&s.nativeTitle!==known?.nativeTitle&&(!s.turns||!liveTitles.has(titleKey(s)))){
		publishTitle(s,s.nativeTitle);
		const row=remoteThreads.get(key(s)+s.agent)?.byRef.get(s.ref);
		if(row&&(remoteThreads.get(key(s)+s.agent)?.account||'')===(s.account||''))Object.assign(row,{title:s.nativeTitle,named:true});
	}
	if(!known || known.ref!==s.ref || known.title!==s.title || known.nativeTitle!==s.nativeTitle || known.running!==s.running){
		const {id,ref,host,root,agent,account,bot,title,nativeTitle,time,running}=s;
		const meta={id,ref,host,root,agent,account,bot,title,nativeTitle,time,running};
		if(known)Object.assign(known,meta);else store.unshift(meta);
		drawRail();
	}
	if(recentProjectSession?.id===s.id&&recentProjectSession.ref===s.ref&&recentProjectSession.title===s.title&&recentProjectSession.nativeTitle===s.nativeTitle)return;
	recentProjectSession={id:s.id,ref:s.ref,host:s.host,root:s.root,agent:s.agent,account:s.account,bot:s.bot,title:s.title,nativeTitle:s.nativeTitle};
	if(!s.ref){
		const data=readProjects();
		if(indexProject(data,s))saveProjects(data);
		return;
	}
	const data=readProjects();
	const [native,chat]=projectKeys(s);
	if(data.members[chat]||data.titles?.[chat]){
		for(const map of [data.members,data.titles]){
			if(!map?.[chat])continue;
			map[native]??=map[chat];
			delete map[chat];
		}
		indexProject(data,s);
		saveProjects(data);
		historyDraw?.();
	}else if(indexProject(data,s))saveProjects(data);
}
function historyProfiles(){
	if(shelf.scope().bot)return [];
	const accounts=JSON.parse(localStorage.getItem('agentcode.accounts')||'[]');
	return [{name:'기본 계정',agent:'codex'},...accounts.filter(a=>a.host===active.host&&a.id&&Object.hasOwn(agents,a.agent))];
}
function otherProfileRows(profile,signal){
	const {host,root}=active,{agent,id:account}=profile;
	return new Promise((resolve,reject)=>{
		const ws=new WebSocket(sessionEndpoint(host,agent,account));
		const close=()=>ws.close();
		const timer=setTimeout(close,8000);
		signal.addEventListener('abort',close,{once:true});
		ws.onopen=()=>ws.send(JSON.stringify({op:'list',host,root,agent,account}));
		ws.onmessage=event=>{
			const msg=JSON.parse(event.data);
			if(Array.isArray(msg.list)){
				resolve(msg.list.filter(s=>s.host===host&&s.root===root&&!s.bot&&
					(s.account||'')===(account||'')&&(!account||agent===s.agent)));
				close();
			}else if(msg.error)close();
		};
		ws.onclose=()=>{clearTimeout(timer);signal.removeEventListener('abort',close);reject(Error('History unavailable'));};
	});
}
function showHistory(organizeCurrent=false) {
	const panel = el('div', '', sessionDialog('대화 및 프로젝트'));
	panel.id = 'historyPanel';
	const profiles=historyProfiles(),extra=[],requests=new AbortController();
	panel.forget=id=>{const i=extra.findIndex(s=>s.id===id);if(i>=0)extra.splice(i,1);};
	const accountName=s=>s.bot||s.host!==active.host||profiles.length<2?'':profiles.find(p=>p.id===s.account)?.name||'';
	const others=profiles.filter(p=>p.id!==shelf.scope().account);
	let waiting=others.length,unavailable=0;
	const filters = el('div', '', panel);
	filters.className = 'historyFilters';
	const searchBox = el('div', '', filters);
	searchBox.className = 'historySearch';
	icon(searchBox, 'search');
	const search = el('input', '', searchBox);
	search.type = 'search';
	search.placeholder = '대화, 프로젝트, 서버 검색';
	search.setAttribute('aria-label', search.placeholder);
	const host = el('select', '', filters);
	host.id = 'historyHost';
	host.setAttribute('aria-label', '서버 필터');
	// Filter only the hosts represented here. Listing a foreign project
	// must not query unrelated CLI history on that server.
	function updateHosts(rows){
		const names=[active.host,...[...new Set(rows.map(s=>s.host))].filter(h=>h!==active.host).sort()];
		const value=host.disabled?'':host.value;
		if(host.dataset.hosts!==JSON.stringify(names)){
			host.dataset.hosts=JSON.stringify(names);
			host.replaceChildren();
			if(names.length>1)host.add(new Option('현재 서버 + 프로젝트',''));
			for(const name of names)host.add(new Option(name==='Local'?name:'SSH · '+name,name));
		}
		host.disabled=filter===''||names.length===1;
		host.value=host.disabled?active.host:names.includes(value)?value:'';
	}
	const tabs = el('div', '', panel);
	tabs.className = 'agentTabs';
	let provider = '';
	for (const [id, name] of [['', '전체'], ...Object.entries(agents)]) {
		const b = button(tabs, '', () => {
			provider = id;
			draw();
		});
		b.title = name;
		b.setAttribute('aria-label',name);
		b.dataset.agent = id;
		if (id) agentMark(b, id);
		b.append(name);
	}
	const projects=el('nav','',panel);
	projects.className='chatProjects';
	projects.setAttribute('aria-label','프로젝트');
	const projectHead=el('div','',projects);
	projectHead.className='historyProjectHead';
	el('strong','프로젝트',projectHead);
	const add=button(projectHead,'',()=>nameProject(),'새 프로젝트');
	add.id='newChatProject';
	add.setAttribute('aria-label','새 프로젝트');
	icon(add,'plus');
	const strip=el('div','',projects);
	strip.className='projectStrip';
	strip.onkeydown=e=>{
		if(e.isComposing||e.altKey||e.ctrlKey||e.metaKey)return;
		const b=e.target.closest('[data-project]');
		if(!b)return;
		const next=({ArrowUp:b.previousElementSibling,ArrowDown:b.nextElementSibling,
			Home:strip.firstElementChild,End:strip.lastElementChild,
			ArrowRight:list.querySelector('.historyRow')||search})[e.key];
		if(next){e.preventDefault();next.focus();}
	};
	const tools=el('div','',projects);
	tools.className='projectTools';
	let filter='*',folderLayout,shownFolder;
	const chooser=el('div','',panel);
	chooser.className='projectChooser';chooser.hidden=true;
	const list = el('div', '', panel);
	list.id = 'historyList';
	const footer = el('div', '', panel);
	footer.className = 'historyFooter';
	const count = el('span', '', footer);
	let hidden=false;
	const toggleHidden=button(footer,'숨긴 세션',()=>{
		hidden=!hidden;filter='*';chooser.hidden=true;draw();
	});
	toggleHidden.id='hiddenSessions';
	if(!shelf.scope().bot){
		if(active.host==='Local'&&(!shelf.scope().account||agent.value==='codex'))button(footer, 'Codex history ↗', browseCodex);
		button(footer, 'Resume by ID…', resume);
	}
	async function nameProject(folder,session,parent){
		const result=await editProjectFolder(folder,parent);
		if(!result||!panel.isConnected)return;
		const {data,id}=result;
		if(session)return move(data,session,id);
		if(saveProjects(data)){filter=id;draw();}
	}
	async function removeProject(folder){
		if(await deleteProjectFolder(folder)){filter='*';draw();}
	}
	function move(data,s,id){
		if(!inSessionScope(data,s)||(id&&!data.folders.some(f=>f.id===id)))return;
		const keys=projectKeys(s);
		for(const k of keys)delete data.members[k];
		if(id){
			data.members[keys[0]]=id;
			if(!s.projectCopy)indexProject(data,store.find(r=>r.id&&r.id===s.id)||{...s,title:sessionAlias(data,s)?undefined:s.title});
		}
		if(!saveProjects(data))return;
		chooser.hidden=true;
		draw(true);
		search.focus();
	}
	function chooseProject(s){
		const data=readProjects(),current=projectOf(data,s);
		chooser.replaceChildren();
		const head=el('div','',chooser);
		head.className='projectHeading';
		el('strong',displayTitle(data,s)||'New conversation',head);
		button(head,'취소',()=>{chooser.hidden=true;search.focus();});
		for(const f of [...projectTree(data),{id:'',name:'미분류'}]){
			const b=button(chooser,'',()=>move(readProjects(),s,f.id),f.path||f.name);
			icon(b,'folder');el('span',f.path||f.name,b);
			b.setAttribute('aria-pressed',String(current===f.id));
			if(current===f.id)icon(el('span','',b),'check');
		}
		const add=button(chooser,'새 프로젝트에 추가',()=>nameProject(null,s));
		icon(add,'plus');
		chooser.hidden=false;
		chooser.querySelector('[aria-pressed=true]')?.focus();
	}
	chooser.onkeydown=e=>{
		if(e.key==='Escape'){e.preventDefault();e.stopPropagation();chooser.hidden=true;search.focus();}
	};
	function drawFolders(tree,data,all){
		const current=tree.find(f=>f.id===filter);
		if(filter&&!current)filter='*';
		const counts=new Map();
		for(const row of all){
			const id=projectOf(data,row);
			counts.set(id,(counts.get(id)||0)+1);
		}
		for(const f of tree)for(const ancestor of f.ancestors)
			counts.set(ancestor.id,(counts.get(ancestor.id)||0)+(counts.get(f.id)||0));
		// Keep the list and its scroll position intact while CLI results arrive.
		const layoutKey=JSON.stringify(tree.map(f=>[f.id,f.parent,f.name]));
		const rebuilt=layoutKey!==folderLayout;
		if(rebuilt){
			folderLayout=layoutKey;
			const offset=strip.scrollTop;
			const rows=document.createDocumentFragment();
			for(const f of [{id:'*',name:'전체',icon:'chats'},{id:'',name:'미분류',icon:'inbox'},...tree]){
				const b=button(rows,'',()=>{filter=f.id;draw();},f.path||f.name);
				b.dataset.project=f.id;
				if(f.ancestors?.length)b.style.setProperty('--depth',Math.min(5,f.ancestors.length));
				icon(b,f.icon||'folder');
				el('span',f.name,b);
				el('small','',b);
				b.setAttribute('aria-label',f.path||f.name);
				b.setAttribute('aria-controls','historyList');
			}
			strip.replaceChildren(rows);
			strip.scrollTop=offset;
		}
		for(const b of strip.children){
			const id=b.dataset.project;
			const value=String(id==='*'?all.length:counts.get(id)||0);
			if(b.lastElementChild.textContent!==value)b.lastElementChild.textContent=value;
			b.setAttribute('aria-pressed',String(filter===id));
		}
		if(!rebuilt&&shownFolder===filter)return;
		shownFolder=filter;
		tools.replaceChildren();
		if(current){
			const action=(text,mark,fn)=>{
				const b=button(tools,'',fn,text);
				b.setAttribute('aria-label',text);
				icon(b,mark);
				if(mark!=='trash')el('span',text,b);
			};
			action('새 세션','plus',()=>startProject(current,provider));
			action('새 폴더','folderAdd',()=>nameProject(null,null,current));
			action('이름 변경','rename',()=>nameProject(current));
			action('프로젝트 삭제','trash',()=>removeProject(current));
		}
		const chosen=strip.querySelector('[aria-pressed=true]');
		if(!projects.hidden&&chosen)chosen.scrollIntoView({block:'nearest',inline:'nearest'});
	}
	function draw(preserve=false) {
		const scroll=preserve===true?list.scrollTop:0;
		list.replaceChildren();
		for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.agent === provider));
		const q = search.value.toLowerCase().trim();
		const data=readProjects(),{rows:all,hasHidden}=mergedHistory(data,hidden,extra);
		toggleHidden.hidden=!hidden&&!hasHidden;
		toggleHidden.textContent=hidden?'목록으로':'숨긴 세션';
		projects.hidden=hidden;
		const tree=projectTree(data);
		drawFolders(tree,data,all);
		updateHosts(all);
		const folders=new Map(tree.map(f=>[f.id,f]));
		const group=new Set([filter,...tree.filter(f=>f.ancestors.some(a=>a.id===filter)).map(f=>f.id)]);
		const matches = all.filter(
			(s) =>
				(filter==='*'||group.has(projectOf(data,s))) &&
				(!host.value || s.host === host.value) &&
				(!provider || provider === s.agent) &&
				[s.title, s.host, s.root, agents[s.agent],accountName(s),folders.get(projectOf(data,s))?.path].join(' ').toLowerCase().includes(q),
		);
		count.textContent = openingThread?'대화 여는 중…':loadingThreads.size?'CLI 동기화 중…':matches.length + ' / ' + all.length;
		count.title=[...unavailableThreads].join(', ');
		if(waiting)count.textContent+=' · 계정 조회 중';
		if(unavailable)count.textContent+=' · 계정 목록 일부 실패';
		if(unavailableThreads.size)count.textContent+=' · 일부 기록 로드 실패';
		if(hidden&&!matches.length)el('p','현재 필터와 일치하는 숨긴 CLI 세션이 없습니다.',list);
		else if (!matches.length)
			el('p', waiting?'다른 계정의 세션을 확인하고 있습니다.':loadingThreads.size?'이 폴더의 CLI 세션을 확인하고 있습니다.':filter&&filter!=='*'&&!all.some(s=>group.has(projectOf(data,s)))?'새 세션을 시작하거나 전체에서 기존 대화를 추가하세요.':all.length ? '검색 결과가 없습니다.' : unavailableThreads.size?count.title:'아직 저장된 대화가 없습니다.', list);
		for (const s of matches){
			const line=el('div','',list);line.className='projectChat';
			historyRow(line, s, () => {
				if(openingThread)return;
				openHistoryRow(s);
			},hidden);
			const label=accountName(s);
			if(label){
				const tag=el('span',label,line.querySelector('.historyMeta'));
				tag.className='historyProfile';
				tag.title=label;
				line.querySelector('.historyRow').title+=' · '+label;
			}
			if(hidden){
				button(line,'복원',()=>{
					const next=readProjects();
					if(next.hiddenThreads)delete next.hiddenThreads[projectKeys(s)[0]];
					if(saveProjects(next)){hidden=false;draw()}
				}).className='restoreSession';
				continue;
			}
			const folder=folders.get(projectOf(data,s));
			const moveButton=button(line,'',()=>chooseProject(s),folder?folder.path+' · 프로젝트 변경':'프로젝트에 추가');
			moveButton.className='moveProject';
			moveButton.setAttribute('aria-label',moveButton.title);
			icon(moveButton,'folder');
			if(folder)el('span',folder.name,moveButton);
		}
		list.scrollTop=scroll;
	}
	search.oninput = () => draw();
	host.onchange=()=>draw();
	search.onkeydown = (e) => {
		if (e.isComposing) return;
		if (e.key === 'Enter') list.querySelector('button')?.click();
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			list.querySelector('button')?.focus();
		}
	};
	list.onkeydown = (e) => {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			e.target.closest('.projectChat')?.nextElementSibling?.querySelector('.historyRow')?.focus();
		}
		if (e.key === 'ArrowUp') {
			e.preventDefault();
			(e.target.closest('.projectChat')?.previousElementSibling?.querySelector('.historyRow') || search).focus();
		}
	};
	historyDraw=()=>draw(true);
	for(const profile of others){
		otherProfileRows(profile,requests.signal).then(rows=>extra.push(...rows),()=>unavailable++).finally(()=>{
			waiting--;
			if(panel.isConnected&&!requests.signal.aborted)draw(true);
		});
	}
	const syncProjects=e=>{
		if(e.key===projectStorage&&panel.isConnected){chooser.hidden=true;draw(true);}
	};
	window.addEventListener('storage',syncProjects);
	// A subview can replace the history panel without closing the dialog.
	const release=()=>{
		window.removeEventListener('storage',syncProjects);
		sessionPopup.removeEventListener('close',onClose);
		requests.abort();
		historyDraw=null;
		openingThread=null;
		delete sessionPopup.releaseHistory;
	};
	const onClose=()=>{if(!sessionPopup.open)release();};
	sessionPopup.releaseHistory=release;
	sessionPopup.addEventListener('close',onClose);
	draw();
	search.focus();
	if(organizeCurrent===true&&selected)chooseProject((recentProjectSession?.id===selected&&recentProjectSession)||store.find(s=>s.id===selected)||{
		...active,...shelf.scope(),agent:agent.value,id:selected,title:conversation[0]?.prompt||'현재 대화'
	});
}
async function resume() {
	closeSessionDialog();
	if($('popup').open)$('popup').close();
	const id = await sessionAsk('세션 이어가기', agents[agent.value] + ' 세션 ID를 입력하세요.', '이어가기', {input: '세션 ID', limit: 128});
	if (!id) return;
	if (!/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(id)) return notice('Invalid session ID');
	const previous=store.find(s=>s.ref===id&&s.agent===agent.value&&key(s)===key(active));
	if(previous)return select(previous.id);
	reset();
	ref = id;
	updateControls();
}
$('more').onclick = () => {
	const panel = dialog(agents[agent.value] + '  ·  ' + active.host);
	if(sshCli()&&agent.value==='agy')agyRuntimeMenu(panel);
	else if (sshCli()) button(panel, agents[agent.value]+' CLI 터미널에서 설치', () => {
		$('popup').close();
		installInTerminal(agent.value);
	});
	button(panel, 'Sign in', () => {
		$('popup').close();
		submit('login');
	});
	if(!shelf.scope().bot)button(panel, 'Resume with session ID…', resume);
	const session=currentSession();
	if(session)button(panel,'세션 이름 변경…',()=>{
		$('popup').close();
		renameSession(session);
	});
	if(selected)button(panel,'현재 대화 프로젝트 변경…',()=>showHistory(true));
	button(panel,'Accounts…',()=>shelf.manage());
	if(agent.value!=='agy')button(panel,'서브에이전트 요청…',delegateTask);
	button(panel,'Bot settings…',shelf.memory);
	button(panel, 'Review workspace changes', () => {
		$('popup').close();
		review();
	});
	button(panel, 'Reload models', () => {
		$('popup').close();
		loadCatalog(true);
	});
	if(session&&!busy)button(panel,'세션 삭제…',()=>{
		$('popup').close();
		deleteSession(session);
	});
};
function changeIdentity(restore=true,accountSwitch=false){
	// Switching the composer or account while drafting is still a new project chat.
	if(accountSwitch&&draftProject&&!selected)restore=false;
	legacyReviews=null;clearReviewScope();
	leaveSession();
	rememberProvider();
	loadingChat=restoreJob=null;
	remoteThreads.clear();loadingThreads.clear();unavailableThreads.clear();openingThread=null;
	clearTimeout(reconnect);
	if(chat){chat.onmessage=chat.onopen=chat.onclose=null;chat.close();}
	for(const done of previewRequests.values())done({error:'Profile changed'});
	busy=pending=connected=reviewReady=loadFiles=loginPending=false;
	refreshAccount=accountSwitch;
	selected=restore?localStorage[chatKey()]:null;
	ref=files=pendingSource=null;
	if(restore)draftProject='';
	for(const job of titleJobs.values())clearTimeout(job.timer);
	titleJobs.clear();
	clearCatalogRequest();catalogScope=null;
	store=[];conversation=[];catalog={models:[]};
	if(foreground()){
		if(selected)chatSession.chatId=selected;else delete chatSession.chatId;
	}
	restoreMode();
	if(restore&&!accountSwitch){draft.value='';setContext(null);clearImages();}
	empty();drawRail();loadCatalog();input();updateControls();connect();
}
// Switch an idle composer to the authenticated service. Existing sessions
// and their review queues stay with the process that owns them.
function useSshLogin(){
	if(sshLogins.has(active.host)&&chat&&!selected&&!busy&&!pending&&!loginPending&&new URL(chat.url).port!=='4187'){
		changeIdentity(false,true);
	}
}
function profileSocket(url,provider,id){
	return url&&new URL(url).port==='4177'&&provider==='agy'&&id?'ws://127.0.0.1:4180':url;
}
function sessionEndpoint(host,provider,account){
	const primary='ws://127.0.0.1:4174';
	// During an in-place upgrade the old host still owns the existing chat process.
	const endpoint=upgradedHost(host)?serviceFor(host).replace(/^http/,'ws'):profileChat===undefined&&primary.endsWith(':4174')&&location.port==='4173'?'ws://127.0.0.1:4177':primary;
	return profileSocket(endpoint,provider,account);
}
function connect() {
	drawCliStatus();
	checkCli();
	serverQueue=false;
	chat=new WebSocket(sessionEndpoint(active.host,agent.value,shelf.scope().account));
	chat.onopen = () => {
		connected = true;
		if(!peer)shelf.inspectOther();
		importHistory();
		loadingThreads.clear();
		if(active.host!=='Local'||selected||historyDraw||!projectPane.hidden)loadRemoteHistory();
		send({ op: 'watchReviews', ...active });
		updateControls();
		send({ op: 'list' });
		if (selected) select(selected);
		else loadCatalog();
	};
	chat.onclose = () => {
		clearCatalogRequest();
		modelStatus('stale');
		loadingChat=restoreJob=null;
		loadingThreads.clear();openingThread=null;historyDraw?.();
		for (const done of previewRequests.values()) done({ error: 'Disconnected' });
		connected = false;
		reviewReady = false;
		pending = false;
		updateControls();
		reconnect=setTimeout(connect, 2500);
	};
	chat.onmessage = async (e) => {
		const msg = JSON.parse(e.data);
		if(msg.queueVersion===1)serverQueue=true;
		if(msg.queueSession||msg.queueError)return receiveQueue(msg);
		if(msg.historyRequest){
			if(restoreJob?.token===msg.historyRequest){
				const {id}=restoreJob;
				restoreJob=null;
				if(id!==selected)return;
				if(msg.selected)return select(msg.selected);
				loadingChat=selected=null;
				clearReviewScope();send({op:'watchReviews'});
				if(foreground())delete chatSession.chatId;
				localStorage.removeItem(chatKey());
				conversation=[];busy=false;
				empty();drawRail();updateControls();loadCatalog();
				return notice(msg.warning||msg.error||'SSH 대화를 다시 불러오지 못했습니다.');
			}
			const request=[...loadingThreads].find(([,job])=>job.token===msg.historyRequest);
			if(request){
				const [source,{w,provider:agent,names}]=request;
				loadingThreads.delete(source);
				const title=w.host+' · '+agents[agent];
				if(msg.threads){rememberThreads(w,agent,msg.threads,names);unavailableThreads.delete(title);otherHistory()?.refresh();}
				else {unavailableThreads.add(title);importHistory();}
				historyDraw?.();drawRail();
				return;
			}
			if(openingThread?.token!==msg.historyRequest)return;
			const {row}=openingThread;
			openingThread=null;
			if(msg.selected)return routeHistory({...row,id:msg.selected,projectRead:false});
			else historyDraw?.();
		}
		if (msg.requestId) return previewRequests.get(msg.requestId)?.(msg);
		if('reviewSession' in msg&&msg.reviewSession!==(selected||null))return;
		if(msg.reviews){
			if(!('reviewSession' in msg)){legacyReviews=msg;return syncLegacyReviews();}
			legacyReviews=null;
			// The server sends the review list before the matching history.
			// Wait for its turn metadata before enabling Accept/Reject all.
			if(loadingChat&&msg.reviewSession){initialReviews=msg;return;}
			return updateReviews(msg);
		}
		if(msg.reviewId&&msg.pair&&!pendingReviews.some(c=>c.reviewId===msg.reviewId))return;
		if(msg.catalog||msg.catalogRequest||typeof msg.warning==='string'&&msg.warning.startsWith('Unable to load catalog')){
			// Older services reply without a request ID. The chat socket is
			// replaced on every account, workspace or provider change.
			if(msg.agent!==agent.value||catalogScope!==modelScope()||
				msg.catalogRequest&&msg.catalogRequest!==catalogRequest)return;
			if(msg.catalog)renderCatalog(msg.catalog);
			else catalogFailure();
			return;
		}
		if (msg.warning) {
			notice(msg.warning);
			if (msg.warning.includes('files')) {
				loadFiles = false;
				pendingSource = null;
			}
			if (sessionElement('threads')) sessionElement('threads').textContent = msg.warning;
			return;
		}
		if (msg.files) {
			files = msg.files;
			loadFiles=false;
			if (pendingSource) {
				const { file, line, column, end } = pendingSource;
				pendingSource = null;
				openSource(file, line, column, [], false, end);
			}
			input();
			return;
		}
		if (msg.threads) {
			rememberThreads(active,msg.agent||'codex',msg.threads);
			drawRail();
			renderThreads(msg.threads);
			return;
		}
		if(msg.reviewId&&msg.pair&&restorePending.has(msg.reviewId))return restorePending.get(msg.reviewId)(msg.pair);
		if (msg.pair && (msg.reviewId || msg.id === selected)) {
			if (undoRequest?.turn === msg.turn && undoRequest.file === msg.file) {
				undoRequest = null;
				const file = uri(msg.file);
				const ok = await execute('studio.restoreEdit', file, ...msg.pair);
				notice(ok ? 'Restored in editor · Ctrl+S to save' : 'The file changed again. Restore cancelled.');
				return;
			}
			const snapshotId =
				msg.reviewId || pendingReviews.find((c) => c.file === msg.file)?.reviewId || msg.turn;
			const paths = msg.pair.map((text, i) => {
				const resource = uri(snapshotId + '/' + i + '/' + msg.file, 'snapshot');
				snapshots.set(resource.toString(), text);
				fire(resource);
				return resource;
			});
			while (snapshots.size > 40) snapshots.delete(snapshots.keys().next().value);
			execute('vscode.diff', ...paths, msg.file + ' · Before ↔ After');
			return;
		}
		if(msg.requestedId && msg.requestedId!==selected)return;
		if (msg.error) {
			if(msg.writerBlocked&&pending&&!draft.value&&msg.text){
				draft.value=msg.text;
				input();
			}
			if(msg.requestedId)loadingChat=null;
			pending = false;
			undoRequest = null;
			updateControls();
			notice(msg.error);
			return;
		}
		if (msg.list) {
			store = msg.list;
			sessionElement('runningChats')?.refresh?.();
			const projects=readProjects();
			let changed=false;
			for(const row of store)if(indexProject(projects,row))changed=true;
			if(changed)saveProjects(projects);else drawRail();
			historyDraw?.();
			otherHistory()?.refresh();
			return;
		}
		if (msg.selected) {
			// run() broadcasts the new turn before acknowledging an existing chat.
			// Reloading its full history here would discard live DOM and selection.
			if(msg.selected===selected&&pending&&busy&&!loadingChat&&conversation.length){
				pending=false;
				ref=null;
				updateControls();
				return;
			}
			if(pending&&!selected&&draftProject){
				const data=readProjects();
				const row={...active,...shelf.scope(),agent:agent.value,id:msg.selected};
				if(data.folders.some(f=>f.id===draftProject)){
					data.members[projectKeys(row)[0]]=draftProject;
					saveProjects(data);
				}
			}
			pending = false;
			ref = null;
			select(msg.selected);
			return;
		}
		if ('history' in msg) {
			const s = msg.history;
			if(s&&s.id!==selected)return;
			if(!s&&(!loadingChat||loadingChat!==selected))return;
			loadingChat=null;
			if (!s || key(s) !== key(active)) {
				if(!s&&restoreNative())return;
				selected=null;
				clearReviewScope();send({op:'watchReviews'});
				localStorage.removeItem(chatKey());
				if(foreground())delete chatSession.chatId;
				conversation=[]; busy=false;
				empty();drawRail();updateControls();
				notice('저장된 대화를 찾지 못했습니다. 대화 목록에서 다시 선택하세요.');
				loadCatalog();
				return;
			}
			if (s.id !== selected) return;
			if(s.agent!==agent.value&&!suffix()){
				localStorage.removeItem(chatKey());
				const native=localStorage[chatKey()+':native'];
				localStorage.removeItem(chatKey()+':native');
				shelf.useDefaultHistory(s.agent);
				localStorage[chatKey()]=s.id;
				if(native)localStorage[chatKey()+':native']=native;
			}
			acknowledge();
			agent.value = s.agent;
			rememberProvider();
			rememberNative(s);
			shelf.render();
			busy = s.running;
			showRecovery(s);
			conversation = s.turns;
			ambientReviews.clear();
			for(const turn of conversation)scopeTurnChanges(turn);
			if(initialReviews?.reviewSession===s.id)updateReviews(initialReviews);
			else pruneAmbientReviews();
			initialReviews=null;
			if(!busy||conversation.length>1)labelFirstAnswer(s,conversation[0]);
			if(s.agent==='agy')recoverAgyReplies(true);
			if(s.agent==='codex')recoverCodexHistory(conversation.slice(-16));
			syncLegacyReviews();
			if(conversation.length&&!conversation.at(-1).login)
				watchSessionTitle(s,!busy,conversation.at(-1).id);
			if(msg.queue)drawQueue(msg.queue,msg.queuePaused);
			else if(localQueues.has(selected))drainLocal(busy?null:conversation.at(-1));
			else clearQueueView();
			if(previewSession?.agent==='codex'&&conversation.slice(-20).some(t=>t.nativeTurn&&
				Object.values(t.activities||{}).some(a=>a.textOffset==null)))recoverEdits();
			if(previewSession?.agent==='agy'&&conversation.some(t=>Object.values(t.activities||{}).some(a=>
				a.status==='completed'&&a.path&&!a.patch&&['Edit','Write','MultiEdit'].includes(a.type))))recoverEdits();
			clearMessages();
			loadCatalog(false, s.options);
			mountHistory();
			scrollEnd(true);
			updateControls();
			return;
		}
		if (msg.session?.id !== selected || !msg.turn) return;
		rememberNative(msg.session);
		if(!msg.session.running)sessionElement('runningChats')?.refresh?.();
		const t = msg.turn,
			prev = conversation.at(-1);
		scopeTurnChanges(t);
		pruneAmbientReviews();
		if(prev?.id===t.id&&prev.recoveredReply&&agyReplyPrefix(prev.recoveredReply,prev.replyPositions,visibleAnswer(t).trim())){
			t.answer=prev.recoveredReply;t.partial='';t.recoveredReply=prev.recoveredReply;t.fromTranscript=true;
		}
		rememberPositions(t,prev);
		if(t.recoveredReply)positionAgyTools(t,prev.replyPositions);
		if(previewSession?.id===selected){
			applyRecordedEdits(t,previewSession);
			if(!msg.session.running)mergeCodexHistory(t,previewSession);
		}
		const wasBusy=busy;
		busy = msg.session.running;
		showRecovery(msg.session);
		if(!busy&&!t.finishedAt&&t.time)t.finishedAt=Date.now();
		const quotaChanged=t.id!==prev?.id||JSON.stringify(t.quota)!==JSON.stringify(prev?.quota);
		if(t.quota?.length&&quotaChanged)shelf.report(msg.session.agent,msg.session.account,{quota:t.quota});
		const needsApproval=Object.keys(t.approvals||{}).some(id=>!prev?.approvals?.[id]);
		if((needsApproval||!busy&&!t.login&&!t.error&&!t.stopped)&&active.host!=='Local'&&!viewingChat()){
			const id=msg.session.id;
			pool.notify(slot,id,agents[msg.session.agent],()=>revealReply(id));
		}
		if(t.login&&!busy&&!t.error)loadCatalog(true);
		if (t.id === prev?.id) conversation.pop();
		conversation.push(t);
		if(!busy&&conversation.length===1)labelFirstAnswer(msg.session,t);
		if(msg.session.agent==='agy')recoverAgyReplies(!busy);
		if(msg.session.agent==='codex'&&!busy)recoverCodexHistory([t]);
		if(legacyReviews&&(t.changes.length||prev?.changes?.length))syncLegacyReviews();
		const changed = !!(t.changes.length||prev?.changes?.length) && JSON.stringify(t.changes) !== JSON.stringify(prev?.changes);
		if (changed || !busy) {
			if(changed&&t.changes.length)files=null;
			for (const c of t.changes) agentFileChanged(c);
			git(true);
		}
		const first=t.id!==prev?.id;
		paintLatest(t,busy,first,needsApproval||!!t.error);
		if(!busy)drainLocal(t);
		if(!t.login&&msg.session.ref&&
			(first||wasBusy!==busy||foregroundSession?.titleRef!==msg.session.ref)){
			if(foregroundSession)foregroundSession.titleRef=msg.session.ref;
			watchSessionTitle(msg.session,!busy,t.id);
		}
		if(!first&&wasBusy&&busy)syncRunStatus();
		if(first||!busy||wasBusy!==busy)updateControls();
		else if(quotaChanged){drawQuota();updateMeter();}
		else if(t.usage?.last?.totalTokens!==prev?.usage?.last?.totalTokens)updateMeter();
	};
}
function delegateTask(){
	if(!['claude','codex'].includes(agent.value))return notice('Claude Code 또는 Codex를 선택하세요.');
	const group=el('div','',dialog('서브에이전트 요청'));
	group.id='delegateTask';
	el('small',agents[agent.value]+' · '+active.host+' · '+mode.selectedOptions[0].text,group);
	const label=el('label','요청할 인원',group);
	const count=el('select','',label);
	for(let n=1;n<=4;n++)count.add(new Option(n+'명',String(n)));
	const field=el('textarea','',group);
	field.placeholder='역할별로 맡길 작업을 입력하세요.';
	field.setAttribute('aria-label','서브에이전트 작업');
	const existing=draft.value.match(/^\/subagent\s+(?:(\d+)\s+)?([\s\S]*)$/);
	field.value=existing?existing[2]:draft.value;
	if(existing?.[1]&&Number(existing[1])<=4)count.value=existing[1];
	el('small','현재 계정과 권한으로 CLI에 요청합니다. 실제 실행 수는 모델과 CLI 설정에 따라 달라질 수 있으며 추가 사용량이 발생합니다.',group);
	const apply=button(group,'입력창에 넣기',()=>{
		$('popup').close();
		template('/subagent '+count.value+' '+field.value.trim());
	});
	field.oninput=()=>apply.disabled=!field.value.trim();
	field.oninput();field.focus();
}
function template(text) {
	draft.value = text;
	draft.focus();
	input();
}
const skillCache=new Map();
const addonUrl=()=>profileChat===undefined&&location.port==='4173'?'ws://127.0.0.1:4191':chat.url;
const addonScope=()=>({...active,agent:agent.value,...shelf.scope()});
const addonProfile=()=>shelf.scope().account?($('identity')?.textContent?.trim()||'사용자 계정'):'Default';
const skillKey=()=>JSON.stringify([chatKey(),agent.value]);
function availableSkills(){
	const state=skillCache.get(skillKey());
	if(!state?.items)return catalog.skills||[];
	const items=new Map(state.items.map(item=>[item.name,item]));
	// Codex can also report built-in skills that have no workspace file.
	if(agent.value==='codex')for(const item of catalog.skills||[]){
		const match=items.get(item.name);
		if(!match)items.set(item.name,item);
		else if(item.enabled===false)items.set(item.name,{...match,enabled:false});
	}
	return [...items.values()];
}
function fetchSkills(force=false,create){
	const key=skillKey();
	let state=skillCache.get(key);
	if(!state){
		if(skillCache.size>=8)skillCache.delete(skillCache.keys().next().value);
		skillCache.set(key,state={});
	}
	if(!create){
		if(state.pending)return state.pending;
		if(!force&&state.until>Date.now())return state.error?Promise.reject(state.error):Promise.resolve();
	}
	const job=addonRequest(addonUrl(),addonScope(),{kind:'skills',action:create?'create':'list',...create})
		.then(reply=>{
			if(reply.error)throw Error(reply.error);
			if(state.pending===job){
				state.items=reply.installed||[];state.error=null;state.until=Date.now()+60000;
			}
			return reply;
		}).catch(e=>{
			if(state.pending===job){state.error=e;state.until=Date.now()+10000;}
			throw e;
		}).finally(()=>{if(state.pending===job)state.pending=null;});
	state.pending=job;
	return job;
}
function inventory(kind,initial=''){
	const scope=addonScope(),provider=agents[scope.agent],profile=addonProfile();
	const owner=skillKey(),url=addonUrl();
	if(kind==='skills'){
		return skillManager({info:{...scope,provider,profile,folder:basename(active.root)},initial,
			dialog,el,button,icon,ask,insert:template,open:file=>openSource(file,0,1,[],true),
			load:fetchSkills,read:availableSkills,save:data=>{
				if(owner!==skillKey())throw Error('계정이 바뀌었습니다. 목록을 다시 여세요.');
				if(mode.value==='read')throw Error('읽기 전용에서는 스킬 파일을 만들 수 없습니다.');
				return fetchSkills(true,data);
			}});
	}
	return addonManager({kind,initial,scope,profile,url,cached:catalog[kind],provider,
		dialog,el,button,icon,ask,close:()=>$('popup').close(),insert:template,
		changed:items=>{
			if(owner!==skillKey())return;
			catalog[kind]=items;
			if(kind==='plugins')skillCache.delete(owner);
		}});
}
function runningPanel(){
	const view=sessionDialog('실행 중인 대화');
	const list=el('div','',view);list.id='runningChats';
	function paint(){
		if(!list.isConnected||!sessionPopup.open)return;
		list.replaceChildren();
		const data=readProjects();
		for(const s of store.filter(row=>row.running&&inSessionScope(data,row))){
			const line=el('div','',list);line.className='projectChat';
			historyRow(line,s,()=>openHistoryRow(s));
		}
		if(!list.childElementCount)el('p','이 계정에서 실행 중인 대화가 없습니다.',list);
	}
	list.refresh=paint;
	paint();if(connected)send({op:'list'});
}
const commandsNow=()=>visibleCommands({agent:agent.value,bot:!!shelf?.activeBot(),fast:!$('tier').hidden,peer,busy,selected});
function handleCommand(item,arg=''){
	if(!item.skill&&!commandsNow().includes(item)){
		return notice('현재 에이전트 또는 대화 상태에서 사용할 수 없는 명령입니다.');
	}
	if(pending||loadingChat)return notice('메시지를 처리하고 있습니다. 잠시 후 다시 시도하세요.');
	if(item.skill)return template(skillToken(agent.value,item.name)+' ');
	draft.value='';input();
	return shortcuts['/'+item.name](arg);
}
const commandMenu=createCommandMenu({menu:$('suggestions'),draft,el,button,icon,run:handleCommand,
	commands:commandsNow,skills:availableSkills,agent:()=>agent.value,provider:()=>agents[agent.value],host:active.host});
draft.setAttribute('aria-autocomplete','list');
draft.setAttribute('aria-controls','suggestions');
const guidanceFile=()=>agent.value==='claude'?'CLAUDE.md':agent.value==='agy'?'GEMINI.md':'AGENTS.md';
const shortcuts = {
	'/accounts':()=>shelf.manage(),
	'/memory':()=>shelf.memory(),
	'/remember':()=>template('/remember '),
	'/mcp': query => inventory('mcp',query),
	'/plugins': query => inventory('plugins',query),
	'/skills': query => inventory('skills',query),
	'/status': showStatus,
	'/usage': showStatus,
	'/mention': () => template('@'),
	'/theme': () => execute('workbench.action.selectTheme'),
	'/subagent': delegateTask,
	'/agent': () => openComposerMenu('agent'),
	'/ps': runningPanel,
	'/projects':()=>openRail(true),
	'/split':()=>$('splitChat').click(),
	'/rename':()=>{const s=currentSession();if(s)renameSession(s);else notice('먼저 대화를 시작하세요.');},
	'/ports':()=>execute('~remote.forwardedPorts.focus'),
	'/terminal':()=>execute('workbench.action.terminal.focus'),
	'/stop': () => (busy ? stopAgent.click() : notice('실행 중인 작업이 없습니다.')),
	'/copy': async () => {
		const last = conversation.findLast((t) => t.answer);
		if (!last) return notice('복사할 답변이 없습니다.');
		await navigator.clipboard.writeText(last.answer);
		notice('Copied');
	},
	'/init': () =>
		template('이 저장소의 구조와 빌드·테스트 방법을 확인하고 '+guidanceFile()+' 지침을 작성해 줘. 기존 지침은 보존해 줘.'),
	'/help': () => commandMenu.help(dialog('명령어 안내  ·  '+agents[agent.value])),
	'/fast': () => {
		if ($('tier').hidden) return notice('이 모델은 속도 선택을 지원하지 않습니다.');
		openComposerMenu('tier');
	},
	'/new': reset,
	'/changes': review,
	'/history': historyPanel,
	'/resume': requestThreads,
	'/login': () => signIn(),
	'/model': () => openComposerMenu('model'),
	'/effort': () => openComposerMenu('effort'),
	'/permissions': () => openComposerMenu('mode'),
	'/review': scope => template((scope||'현재 작업 트리의 변경 사항')+' 검토 후 문제를 파일 및 줄 번호와 함께 설명해 줘.'),
	'/plan': objective => {
		setMode('read');savePrefs();
		template('코드를 변경하지 말고 구현 계획을 작성해 줘. '+objective);
	},
	'/context': () => $('context').click(),
};
let menuCursor = -1;
function highlightCommand(i) {
	const list = $('suggestions').children;
	if (!list.length) return;
	menuCursor = (i + list.length) % list.length;
	for (const [idx, row] of Array.from(list).entries()) row.dataset.focus = String(idx === menuCursor);
	list[menuCursor].scrollIntoView({ block: 'nearest' });
}
function updateSendState() {
	const sendButton=$('send');
	const disabled=!connected || !!loadingChat || !!pending || (!uploads.length && !/\S/.test(draft.value));
	if(sendButton.disabled!==disabled)sendButton.disabled=disabled;
}
const autoSizeDraft=CSS.supports('field-sizing','content');
let resizeDraftFrame=0;
function input(event) {
	if(!autoSizeDraft && !resizeDraftFrame)resizeDraftFrame=requestAnimationFrame(()=>{
		resizeDraftFrame=0;
		draft.style.height='auto';
		draft.style.height=Math.min(175,draft.scrollHeight)+'px';
	});
	if(event)updateSendState();
	else updateControls();
	const menu = $('suggestions');
	const value=draft.value;
	const mention=value.includes('@') && value.match(/(?:^|\s)@([^\s]*)$/);
	const slash=canSuggest(value,agent.value);
	if(slash&&!event?.isComposing){
		if(event)commandMenu.hide();
		commandMenu.draw(value);
		const owner=skillKey();
		const state=skillCache.get(owner);
		if(connected&&!state?.pending&&!(state?.until>Date.now())){
			fetchSkills().then(()=>{
				if(owner===skillKey())commandMenu.refresh();
			}).catch(()=>{ /* /skills displays the error with a retry control. */ });
		}
		return;
	}
	if(menu.classList.contains('slashPicker'))commandMenu.hide();
	if(!mention && !slash && menu.hidden && !menu.childElementCount)return;
	menuCursor = -1;
	if(menu.childElementCount)menu.replaceChildren();
	if (mention) {
		if (!files && !loadFiles && connected) {
			loadFiles = true;
			send({ op: 'files', agent: agent.value, ...active });
		}
		const needle=mention[1].toLowerCase();
		let count=0;
		for(const path of files||[]){
			if(needle && !path.toLowerCase().includes(needle))continue;
			if(++count>12)break;
			button(menu, path, () => {
				draft.value = draft.value.slice(0, -1 - mention[1].length);
				setContext({ path });
				openSource(path).then(() => draft.focus());
				input();
				draft.focus();
			});
		}
	}
	menu.hidden = !menu.childElementCount;
}
// The editor's global keybinding service must not dispatch textarea edits.
draft.spellcheck=false;
draft.setAttribute('autocorrect','off');
for(const type of ['keydown','keyup'])draft.addEventListener(type,event=>{
	if(event.isComposing||(!event.ctrlKey&&!event.metaKey&&!event.altKey&&
		(event.key.length===1||['Process','Backspace','Delete','Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))))event.stopPropagation();
});
function noteDraftTyping(){
	typingUntil=performance.now()+200;
	window.top.agentcodeTypingUntil=Date.now()+420;
}
draft.addEventListener('compositionstart',noteDraftTyping);
draft.addEventListener('blur',()=>{window.top.agentcodeTypingUntil=0;});
draft.oninput=event=>{noteDraftTyping();input(event);};
draft.addEventListener('compositionend',()=>{if(/^[/$]/.test(draft.value))input({});});
document.addEventListener('pointerdown',e=>{
	if(!e.target.closest('#suggestions,#draft')&&($('suggestions').classList.contains('slashPicker')||$('suggestions').hidden))commandMenu.hide();
},true);
draft.onkeydown = (e) => {
	if(e.isComposing||e.keyCode===229||commandMenu.keydown(e))return;
	if (!$('suggestions').hidden&&!$('suggestions').classList.contains('slashPicker')) {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			highlightCommand(
				menuCursor < 0 ? (e.key === 'ArrowDown' ? 0 : -1) : menuCursor + (e.key === 'ArrowDown' ? 1 : -1),
			);
			return;
		}
		if (
			e.key === 'Tab' ||
			(e.key === 'Enter' && !e.shiftKey && (menuCursor >= 0 || $('suggestions').childElementCount === 1))
		) {
			e.preventDefault();
			$('suggestions').children[Math.max(menuCursor, 0)].click();
			return;
		}
	}
	if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) {
		e.preventDefault();
		if(!e.repeat)submit(undefined,undefined,e.ctrlKey||e.metaKey);
	}
	if (e.key === 'Escape') commandMenu.hide();
};
function clearImages() {
	for (const { url } of uploads) URL.revokeObjectURL(url);
	uploads = [];
	$('attachments').replaceChildren();
}
function isUploadImage(file){
	return /^image\/(?:png|jpe?g|gif|webp)$/i.test(file.type) ||
		(!file.type||file.type==='application/octet-stream')&&/\.(png|jpe?g|gif|webp)$/i.test(file.name);
}
function image(file) {
	if (
		!isUploadImage(file) || !file.size ||
		file.size > 16 * 1024 * 1024 ||
		uploads.length >= 6
	)
		return notice('PNG, JPEG, GIF, WebP · 최대 6개, 파일당 16 MiB');
	const item = { file, url: URL.createObjectURL(file) };
	uploads.push(item);
	const b = button(
		$('attachments'),
		'',
		() => {
			uploads = uploads.filter((x) => x !== item);
			b.remove();
			URL.revokeObjectURL(item.url);
			updateControls();
		},
		'Remove ' + file.name,
	);
	b.type = 'button';
	const img = el('img', '', b);
	img.src = item.url;
	img.alt = file.name;
	updateControls();
}
$('attach').onclick = () => $('image').click();
$('image').onchange = (e) => {
	Array.from(e.target.files).forEach(image);
	e.target.value = '';
};
function transferFiles(transfer){
	// Some webviews expose clipboard screenshots only through items.
	const files=Array.from(transfer?.files||[]);
	if(files.length)return files;
	return Array.from(transfer?.items||[]).filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean);
}
draft.onpaste = (e) => {
	const files=transferFiles(e.clipboardData);
	if(!files.length||!files.some(isUploadImage)&&e.clipboardData.getData('text/plain'))return;
	e.preventDefault();
	files.forEach(image);
};
$('agents').ondragover = (e) => e.preventDefault();
$('agents').ondrop = (e) => {
	e.preventDefault();
	transferFiles(e.dataTransfer).forEach(image);
};
async function uploadBytes(file){
	const bytes=new Uint8Array(await file.arrayBuffer());
	if(bytes.toBase64)return bytes.toBase64();
	// Older embedded Chromium versions predate the typed-array base64 API.
	let binary='';
	for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
	return btoa(binary);
}
function signIn(device=false,target){
	if($('decision'))return;
	const provider=target?.provider??agent.value,claude=provider==='claude',agy=provider==='agy',paste=claude||agy,scope=target??shelf.scope();
	const box=el('dialog','',document.body);
	box.id='decision';box.className='cliLogin';box.lang='ko';
	box.setAttribute('aria-labelledby','loginTitle');
	const title=el('h2',agents[provider]+' 로그인',box);title.id='loginTitle';
	const logo=el('img','',title);logo.src=window.agentIcons[provider];logo.alt='';title.prepend(logo);
	el('div',active.host+'  ·  '+(target?.name??shelf.accountState().name),box).className='loginScope';
	const content=el('div','',box);
	el('p',agy?'브라우저에서 사용할 Google 계정을 선택한 뒤 인증 코드 또는 돌아온 주소 전체를 붙여넣으세요.':claude?'브라우저에서 로그인한 뒤 인증 코드가 나오면 # 앞뒤를 모두 복사해 아래에 붙여넣으세요.':
		device||active.host!=='Local'?'아래 기기 코드를 복사하고 브라우저에서 입력하세요. 승인하면 자동으로 연결됩니다.':'브라우저에서 로그인을 완료하면 자동으로 연결됩니다.',content);
	const link=el('a','브라우저에서 로그인 ↗',content);
	link.hidden=true;link.target='_blank';link.rel='noopener noreferrer';link.referrerPolicy='no-referrer';
	const field=el('input','',content);
	field.type='password';field.autocomplete='off';field.spellcheck=false;field.maxLength=4096;
	field.placeholder=agy?'Google 인증 코드 또는 콜백 주소':'인증 코드 붙여넣기  ·  code#state';field.setAttribute('aria-label',agy?'Google 인증 코드':'Claude 인증 코드');
	field.disabled=true;
	if(!paste)field.remove();
	const deviceBox=el('div','',content);deviceBox.className='loginDevice';deviceBox.hidden=true;
	const token=el('strong','',deviceBox);
	const copy=button(deviceBox,'복사',async()=>{
		try{await navigator.clipboard.writeText(token.textContent);copy.textContent='복사됨';}
		catch{const selection=window.getSelection();selection.selectAllChildren(token);copy.textContent='Ctrl+C';}
	});
	const status=el('p','로그인 페이지를 준비하고 있습니다…',box);
	status.className='loginStatus';status.setAttribute('role','status');
	const actions=el('footer','',box);
	const cancel=button(actions,'취소',()=>box.close());
	const accept=button(actions,'인증 코드 제출',submitCode);
	accept.id='decisionAccept';accept.disabled=true;accept.hidden=!paste;
	const endpoint=new URL('/auth',chat.url);
	if(!agy&&endpoint.port==='4180')endpoint.port='4177';
	if(agy&&['4177','4180'].includes(endpoint.port))endpoint.port='4181';
	else if(endpoint.port==='4177')endpoint.port='4179';
	const ws=new WebSocket(endpoint);
	let sent=false,done=false;
	function retry(asDevice=device){
		box.close();box.remove();signIn(asDevice,target);
	}
	if(!paste&&active.host==='Local'&&!device)button(content,'기기 코드로 로그인',()=>retry(true));
	function clear(){
		field.value='';token.textContent='';link.removeAttribute('href');content.hidden=true;
	}
	function finish(ok,message){
		if(done||!box.open)return;
		done=true;clear();
		status.textContent=message;status.dataset.state=ok?'ok':'error';
		accept.hidden=ok;accept.disabled=false;accept.textContent='다시 시도';accept.onclick=()=>retry();
		cancel.textContent='닫기';cancel.focus();
		if(ok&&target)target.onSuccess();
		else if(ok&&provider===agent.value&&scope.account===shelf.scope().account)loadCatalog(true);
		ws.close();
	}
	function invalid(message){
		sent=false;field.disabled=false;accept.disabled=false;
		status.textContent=agy?(message||'Google 인증 코드 또는 콜백 주소를 확인하세요.'):'인증 코드 전체를 # 뒤의 값까지 붙여넣어 주세요.';
		status.dataset.state='error';field.focus();field.select();
	}
	function submitCode(){
		if(!paste||sent||done||ws.readyState!==1||field.disabled)return;
		let code=field.value.trim();
		if(agy){
			code=code.replace(/[\u200B-\u200D\uFEFF\r\n]/g,'');
			try{
				if(/^https?:\/\//i.test(code)||/^\??code=/.test(code)){
					const params=/^https?:/i.test(code)?new URL(code).searchParams:new URLSearchParams(code);
					const expected=new URL(link.href).searchParams.get('state');
					if(expected&&params.has('state')&&params.get('state')!==expected)
						return invalid('이전 로그인 창의 주소입니다. 현재 창의 링크로 로그인한 뒤 다시 붙여넣으세요.');
					code=params.get('code')||'';
				}else if(code.includes('%'))code=decodeURIComponent(code);
			}catch{return invalid();}
		}
		if(!(agy?/^[-A-Za-z0-9._~+/=]{8,4096}$/:/^[-A-Za-z0-9._~+/=]+#[-A-Za-z0-9._~+/=]+$/).test(code))return invalid();
		sent=true;field.value='';field.disabled=accept.disabled=true;
		ws.send(JSON.stringify({op:'code',code}));
		status.dataset.state='';status.textContent='인증 확인 중…';
	}
	field.oninput=()=>{accept.disabled=!field.value.trim();};
	box.onclose=()=>{done=true;clear();ws.close();box.remove();};
	box.showModal();
	ws.onopen=()=>ws.send(JSON.stringify({op:'login',host:active.host,root:active.root,agent:provider,account:scope.account,device}));
	ws.onmessage=event=>{
		if(done||!box.open)return;
		const msg=JSON.parse(event.data);
		if(agy&&(msg.verificationUrl||msg.status==='verificationRequired')){
			done=true;clear();
			title.lastChild.textContent='Google 계정 추가 인증';
			status.textContent=msg.verificationUrl
				?'Antigravity가 본인 확인을 요청했습니다. 아래 링크에서 방금 선택한 Google 계정을 인증한 뒤 돌아오세요.'
				:'Antigravity가 추가 인증을 요청했지만 인증 링크를 받지 못했습니다. Google 계정의 보안 알림을 확인하세요.';
			status.dataset.state='verification';
			if(msg.verificationUrl){
				link.href=msg.verificationUrl;link.textContent='Google 계정 인증하기 ↗';
				link.hidden=false;status.after(link);
			}
			accept.disabled=false;accept.hidden=false;accept.textContent='인증 후 로그인 계속';
			accept.onclick=()=>retry();
			cancel.textContent='닫기';ws.close();return;
		}
		if(msg.url){
			link.href=msg.url;link.hidden=false;
			status.textContent='브라우저 인증을 기다리고 있습니다.';
			if(paste){field.disabled=false;field.focus();}
		}
		if(msg.device){token.textContent=msg.device;deviceBox.hidden=false;}
		const problems={
			grantRejected:'Google에서 인증 코드를 거절했습니다. 다시 시도를 누르고 새로 열린 링크에서 받은 코드를 한 번만 제출하세요.',
			accessDenied:'Google에서 계정 접근을 거부했습니다. 선택한 계정의 Antigravity 이용 권한과 조직 정책을 확인하세요.',
			authNetwork:active.host+'에서 Google 인증 서버에 연결하지 못했습니다. 네트워크 또는 인증서 오류입니다.',
			exchangeFailed:'Google 인증 토큰 교환에 실패했습니다. 새 로그인 링크를 사용하세요.',
			missingCode:'서버의 CLI가 코드를 받기 전에 종료됐습니다. 다시 시도하세요.',
			authSetup:'인증 후 Antigravity 계정 설정 단계에서 실패했습니다. 계정 이용 조건과 라이선스를 확인하세요.',
			agyFailed:'Antigravity CLI가 로그인 도중 종료됐습니다. 오류 단계를 확인할 수 없습니다.',
			authNotSaved:'인증 후 같은 계정 폴더에서 로그인 상태를 찾지 못했습니다.',
			authUnverified:'인증 후 로그인 상태를 확인하지 못했습니다. 계정 창에서 새로고침하세요.'
		};
		if(agy&&Object.hasOwn(problems,msg.status))finish(false,problems[msg.status]);
		else if(msg.status==='invalid')invalid();
		else if(msg.status==='success')finish(true,'로그인이 완료되었습니다. 계정 정보를 새로고침합니다.');
		else if(msg.status)finish(false,msg.status==='expired'?'인증 시간이 만료되었습니다. 새 코드를 발급받으세요.':
			msg.status==='missingCli'?active.host+'에서 '+agents[provider]+' CLI 실행 파일을 찾지 못했습니다.':
			msg.status==='profileAccess'?'이 서버에서 계정 폴더 또는 CLI에 접근할 권한이 없습니다.':
			msg.status==='profileUnsupported'?'이 CLI에서 계정 저장소를 분리할 수 없습니다. CLI 버전과 설치 경로를 확인하세요.':
			msg.status==='unsupported'?'로그인 주소를 확인할 수 없습니다.':'로그인에 실패했습니다. CLI 설치와 연결 상태를 확인하고 새 로그인으로 다시 시도하세요.');
	};
	ws.onclose=()=>finish(false,'로그인 서비스 연결이 끊겼습니다. 다시 시도하세요.');
}
async function submit(action,regenerate,now=false,reply) {
	if(action==='login'&&['codex','claude','agy'].includes(agent.value))return signIn();
	if (!connected || pending || loadingChat) return;
	// Quick replies must never attach a pending paste, send the editor
	// selection, execute a slash command or clear an unrelated draft.
	const text = reply ?? draft.value.trim();
	if(!regenerate&&!action&&credentialLike(text)){
		notice('인증 코드로 보이는 내용이 있어 전송하지 않았습니다. 로그인 창의 인증 코드 입력란을 사용하세요.');
		return;
	}
	if(!reply&&!regenerate&&!action&&text.startsWith('/remember ')){
		if(await shelf.remember(text.slice(10))){draft.value='';input();}
		return;
	}
	if(!reply&&!regenerate&&!action&&text.startsWith('/')){
		const [token]=text.split(/\s/,1);
		const command=byToken.get(token.toLowerCase());
		const arg=text.slice(token.length).trim();
		if(command&&(!arg||['mcp','plugins','skills','review','plan'].includes(command.name)))
			return handleCommand(command,arg);
	}
	if (busy&&(action||regenerate))return notice('현재 응답이 끝난 뒤 사용할 수 있습니다.');
	const enqueue=!!selected&&!action&&!regenerate&&(busy||queued.length>0);
	if(enqueue&&queued.length>=16)return notice('전송 대기열이 가득 찼습니다. 최대 16개까지 추가할 수 있습니다.');
	const session=selected,owner=chat,provider=agent.value;
	const initialDraft=draft.value;
	if (!reply&&!regenerate&&!action&&text === '/') {
		input();
		return;
	}
	if (!regenerate&&!action && !text && !uploads.length) return;
	if (sshCli() && cliStatus[agent.value] === false) {
		notice('터미널에서 설치를 마친 뒤 ‘다시 확인’을 누르세요.');
		return;
	}
	let requestText=text;
	if(!reply&&!regenerate&&!action&&/^\/subagent\s/.test(text)){
		if(!['claude','codex'].includes(agent.value))return notice('Claude Code 또는 Codex를 선택하세요.');
		const match=text.match(/^\/subagent\s+(?:(\d+)\s+)?([\s\S]+)$/);
		const count=Number(match?.[1]||1);
		if(!match||/^\d+$/.test(match[2])||count<1||count>4)return delegateTask();
		const tool=agent.value==='claude'?'Agent (Task)':'spawn_agent';
		requestText='[Subagents: '+count+'] '+match[2]+'\n\n'+tool+' 도구로 서브에이전트 '+count+'개를 실제로 생성해 작업을 나눠 주세요. 각각의 결과를 기다린 뒤 검토하고 종합해 답하세요. 도구 사용이 불가능하면 이유를 알려 주세요.';
	}
	pending = true;
	updateControls();
	try {
		const images = [];
		const attaching=reply?[]:uploads.slice(),boundContext=reply?null:context;
		const opts = optionState();
		if ($('tier').hidden) delete opts.tier;
		if (modelInfo()?.variants) {
			opts.model = modelInfo().variants[opts.effort];
			delete opts.effort;
		}
		const extra = boundContext
			? '\n\n@' +
				context.path +
				(context.selection ? ' (lines ' + context.start + '–' + context.end + ')\n' + context.selection : '')
			: '';
		// A paste can take several seconds over SSH. Never finish an old
		// upload in a different host, account or conversation.
		const workspace={host:active.host,root:active.root},scope=suffix();
		function checkDestination(){
			if(owner!==chat||!connected||selected!==session||agent.value!==provider||suffix()!==scope||
				workspace.host!==active.host||workspace.root!==active.root)throw Error('대화가 바뀌어 전송하지 않았습니다.');
			if(!action&&!regenerate&&attaching.some(item=>!uploads.includes(item)))
				throw Error('첨부 파일이 변경되어 전송을 취소했습니다.');
		}
		if(!action&&!regenerate)for(const {file} of attaching){
			const data=await uploadBytes(file);
			checkDestination();
			const {value}=await api('image',{...workspace,data},'',AbortSignal.timeout(65000));
			if(typeof value!=='string'||!value)throw Error('이미지 업로드에 실패했습니다. 다시 시도해 주세요.');
			images.push(value);
		}
		checkDestination();
		const botContext=action?undefined:await shelf.context();
		checkDestination();
		const packet={...active,...opts,agent:provider,botContext,images};
		const message=requestText||'첨부한 이미지를 확인해 줘.';
		if(enqueue){
			pending=false;
			const immediate=now?immediateAction({...opts,images:images.length}):undefined;
			queueAction('enqueue',crypto.randomUUID(),{...packet,text:message,extra,immediate});
		}else {
			send({...packet,op:'send',id:session,regenerate,action,ref,text:regenerate||action?'':message+extra});
			follow(true);
			scrollEnd();
		}
		if (!reply&&!action&&!regenerate) {
			if(draft.value===initialDraft)draft.value='';
			if(uploads.length===attaching.length&&attaching.every((v,i)=>uploads[i]===v))clearImages();
			if(context===boundContext)setContext(null);
			input();
			draft.focus();
		}
	} catch (e) {
		if(owner!==chat||selected!==session)return;
		pending = false;
		updateControls();
		notice(e.name==='TimeoutError'?'이미지 전송 시간이 초과되었습니다. 연결을 확인한 뒤 다시 보내세요.':e.message);
	}
}
$('compose').onsubmit = (e) => {
	e.preventDefault();
	submit();
};
shelf=createBotShelf({$,active,hosts,agent,agents,dialog,ask,icon,el,button,notice,open:peer?.open||open,choose,lastWorkspace,api,removedHosts,
	rememberCatalog:(provider,id,c)=>rememberModels(modelScope(provider,id||null,null),c),
	socketUrl:(provider,id)=>{
		const url=chat?.url?.replace(':4180/',':4177/');
		return profileSocket(url,provider,id);
	},
	accountEntries:()=>[...new Set([active.host,...hosts])].flatMap(host=>pool.workspaces(host))
		.sort((a,b)=>Number(pool.isActive(b))-Number(pool.isActive(a)))
		.flatMap(entry=>(entry.api.accounts?.()||[]).map(state=>({...state,select:async()=>{
			if(!pool.isActive(entry))await open(entry.workspace,null,null,entry.botId);
			if(pool.isActive(entry))entry.api.accounts().find(a=>a.pane===state.pane)?.show();
		}}))),
	initial:slot.botId,
	exitBot:()=> (peer?.open||open)(lastWorkspace(active.host)||{host:active.host,root:'~'}),
	accountBusy:()=>pending||busy,
	canSwitch:kind=>{
		if(kind==='chat'&&selected&&!pending)return true;
		if(pending||busy||(kind!=='account'&&(draft.value.trim()||uploads.length))){
			notice('진행 중인 요청이나 작성 중인 메시지를 마친 뒤 전환하세요.');return false;
		}
		return true;
	},
	changed:changeIdentity,showChat:()=>setChat(true),
	login:target=>{
		if(target)return signIn(false,target);
		if(['codex','claude','agy'].includes(agent.value))signIn();
		else if(connected&&!loadingChat)submit('login');
		else loginPending=true;
	}
});
// Migrate the old shared default once. An explicit provider change must
// never resume the previous provider's thread.
if(!suffix()&&localStorage[legacyChatKey()]&&!localStorage[chatKey()]){
	for(const tail of ['',':native']){
		const old=legacyChatKey()+tail;
		if(localStorage[old])localStorage[chatKey()+tail]=localStorage[old];
		localStorage.removeItem(old);
	}
}
selected=(!peer&&slot.chatId)||localStorage[chatKey()]||(!suffix()&&selected)||null;
restoreMode();
syncComposer=setupComposer();
window.addEventListener('focus',acknowledge);
document.addEventListener('visibilitychange',acknowledge);
document.addEventListener('pointerdown',acknowledge);
if(peer){
	peer.acknowledge=acknowledge;
	peer.openHistory=openInPane;
}
empty();
updateControls();
if (peer || !slot.background) connect();
if(peer){
 peer.protectedState=()=>!!(pending||busy||backgroundRuns.size||chatDrafts.size||draft.value.trim()||uploads.length);
 peer.accountState=()=>shelf.accountState(2,peer.reveal);
 peer.ready();
 if(peer.queuedHistory){openInPane(peer.queuedHistory);delete peer.queuedHistory;}
}else{

layout.resize();
// A rebuild must never navigate an active workspace unless live reload was explicitly enabled.
if(!slot.frame&&localStorage.getItem('agentcode.devLiveReload')==='true'){
	new WebSocket('ws://'+location.host+'/live').onmessage=()=>pool.reload();
}
await bound;
if (slot.frame) {
	await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
// Warm frames have a file connection only. Create the interactive shell once
// on first presentation, after the workbench has registered the SSH commands.
let shellStarted=false;
function startWorkspaceShell(){
	if(active.host==='Local'||!foreground())return;
	// Never forward ports merely because a hidden SSH workspace preloaded.
	studioPorts.restore();
	if(shellStarted)return;
	shellStarted=true;
	execute(native?'workbench.action.terminal.focus':'studio.startSshTerminal').catch(error=>{
		shellStarted=false;
		if(foreground())notice('SSH 터미널을 열 수 없습니다 · '+error.message);
	});
}
async function resumeStartup({workspace,controller,result,chatId}){
	const banner=el('div','',$('editorColumn'));
	banner.id='workspaceRecovery';
	banner.setAttribute('role','status');
	const label=el('span',workspace.host+' · SSH 연결 중 · 현재 로컬 작업공간',banner);
	label.title=workspace.root;
	const retry=button(banner,'다시 연결',async()=>{
		retry.disabled=true;
		try{await open(workspace,chatId);}finally{retry.disabled=false;}
		if(!foreground())banner.remove();
	});
	retry.hidden=true;
	const close=button(banner,'×',()=>{controller.abort();banner.remove();},'닫기');
	close.setAttribute('aria-label','닫기');
	let auto=true,opening=false;
	const listeners=new AbortController();
	function stopAuto(event){
		if(!event.isTrusted)return;
		auto=false;
		if(opening)cancelSwitch();
		if(event.target.closest?.('#targets')||event.target===close){
			controller.abort();
			banner.remove();
		}
	}
	for(const name of ['pointerdown','keydown','beforeinput']){
		document.addEventListener(name,stopAuto,{capture:true,signal:listeners.signal});
	}
	try{
		const {info,error}=await result;
		if(controller.signal.aborted||switchId||!foreground()||removedHosts.has(workspace.host)){
			banner.remove();
			return;
		}
		if(info&&auto){
			opening=true;
			await open(workspace,chatId,null,null,null,false,info);
			if(!foreground()||controller.signal.aborted){banner.remove();return;}
		}
		const why=info&&!auto?'연결 가능':/timeout|timed out/i.test(error?.name+' '+error?.message)?'연결 시간 초과':'연결 실패';
		label.textContent=workspace.host+' · '+why+' · 현재 로컬 작업공간';
		retry.textContent=info&&!auto?'열기':'다시 연결';
		retry.hidden=false;
	}finally{
		listeners.abort();
	}
}
function checkSshConfig() {
	if (foreground() && !document.hidden) syncSshHosts().catch(() => {}); // Retry transient save/rename failures.
}
const sshTimer = setInterval(checkSshConfig, 5000);
window.addEventListener('focus', checkSshConfig);
document.addEventListener('visibilitychange', checkSshConfig);
function refreshTargets() {
	recent = JSON.parse(localStorage.folders || '[]');
	syncRemovedHosts();
	renderTargets();
	shelf.render();
}
// Clicking the server rail steals focus from the editor/terminal before pause().
// Remember the last actual work surface, including an unsent chat draft.
document.addEventListener('focusin', event => {
	if (foreground() && event.target.closest('#workbench,#agents')) slot.focus = event.target;
});
slot.finish({
	openFile:(file,line,column,end)=>openSource(file,line,column,[],true,end),
	accounts:()=>chat?[shelf.accountState(1,()=>{layout.revealPrimary();setChat(true,false)}),$('secondChat')?.chatPeer?.accountState?.()].filter(Boolean):[],
	protectedState: async (reload = false) => !!(layout.protectedState() || pending || busy || backgroundRuns.size || chatDrafts.size || (reload && terminals.size) || draft.value.trim() || uploads.length || await execute('studio.hasUnsaved')),
	refresh:refreshTargets,
	showHiddenHost,
	syncResident,
	openHistory({row,secondary}){
		setChat(true,false);
		if(!secondary)return openInPane(row);
		if(!$('secondChat')||$('secondChat').hidden)$('splitChat').click();
		const target=$('secondChat').chatPeer;
		if(target.openHistory)target.openHistory(row);
		else target.queuedHistory=row;
	},
	pause() {
		hidden=true;
		$('popup').close();
		clearTimeout(refreshTimer);
		slot.slept = Date.now();
	},
	resume(id, botId) {
		hidden=false;
		if(pool.themeId)execute('studio.followTheme',pool.themeId).catch(()=>{});
		layout.restore();
		const visible=chatVisible();
		if(layout.dock.hidden===visible)setChat(visible,false);
		else if(visible)requestAnimationFrame(acknowledge);
		// Reuse the mounted pane first. Let it paint before refreshing
		// unrelated sidebar and filesystem state.
		requestAnimationFrame(()=>requestAnimationFrame(()=>{
			if(!foreground())return;
			refreshTargets();
			checkSshConfig();
			setTargetsCollapsed(localStorage.compactTargets === 'true');
			layout.resize();
			if(slot.slept&&Date.now()-slot.slept>1500){
				scheduleReview(false);
				execute('workbench.files.action.refreshFilesExplorer').catch(()=>{});
			}
		}));
		if (botId !== undefined) shelf.activate(botId);
		if (id && id !== selected) select(id);
		if (!chat) connect();else useSshLogin();
		startWorkspaceShell();
		if (selected) chatSession.chatId=selected;
		else delete chatSession.chatId;
		window.focus();
		requestAnimationFrame(syncCaption);
		if (slot.focus?.isConnected && !slot.focus.closest('#hostList,#botShelf')) slot.focus.focus({preventScroll:true});
	},
	release() {
		releaseObservers();
		studioPorts.disposeAll();
		releaseTunnel?.();
		clearInterval(sshTimer);
		window.removeEventListener('focus', checkSshConfig);
		document.removeEventListener('visibilitychange', checkSshConfig);
		for(const id of terminals.keys())closeTerminal(id);
		clearTimeout(reconnect);
		observer.disconnect();
		clearTimeout(refreshTimer);
		if (chat) { chat.onclose=null; chat.close(); }
	}
});
if (window === window.top) {
	booting=false;
	$('agents').inert=false;
	renderTargets();
	const requested=bootChoice;
	if(requested&&requested!==restore?.workspace.host){
		if(requested!==active.host)connectHost(requested);
		else if(requested==='Local')rememberWorkspace(active);
	}else if(restore)resumeStartup(restore);
	startWorkspaceShell();
	// The file service retires idle workers after 90 seconds. One check per
	// connected host keeps SSH ready even with multiple folders or chat panes.
	const probeHosts=()=>pool.keepAlive(w => api('stat', {...w, path:'/'}));
	setInterval(probeHosts,60000);
	window.addEventListener('online',probeHosts);
	const queue = [...new Set(hosts)]
		.filter(host => host !== 'Local' && host !== active.host && host!==restore?.workspace.host && host!==requested && !removedHosts.has(host))
		.map(host => lastWorkspace(host) || {host, root:'~'});
	pool.preload(queue, async w =>
		(await api('info', {...w, capabilities:true}, '', AbortSignal.timeout(20000))).value
	).then(() => { document.body.dataset.preloaded = 'true'; });
}

}
