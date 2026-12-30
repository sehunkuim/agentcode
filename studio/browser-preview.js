// The built-in Simple Browser ships with both local and remote extension hosts.
// Keep the webview's own toolbar, CSP nonce, state and commands. Use the original
// URL verbatim: signed links and exact-match routes reject cache-busting queries.
function browserPage(desktop) {
	const api=acquireVsCodeApi();
	const settings=JSON.parse(document.getElementById('simple-browser-settings').dataset.settings);
	const frame=document.querySelector('iframe'), input=document.querySelector('.url-input');
	const external=document.querySelector('.open-external-button');
	let native=false, local=false, address;
	const send=(action,value)=>api.postMessage({type:'agentcode.loopback',action,value});
	const save=url=>{input.value=address=url;api.setState({url});};
	const hint=document.createElement('span');
	hint.hidden=true;
	external.append(hint);
	external.title='페이지가 표시되지 않으면 외부 브라우저에서 여세요.';
	const place=()=>{
		if(!native)return;
		const r=frame.getBoundingClientRect();
		send('layout',[r.left,r.top,r.right,r.bottom]);
	};
	function navigate(text,reload=false){
		let url;
		try{url=new URL(text);}catch{input.value=address||'';return;}
		if(!['http:','https:'].includes(url.protocol)||url.username||url.password){input.value=address||'';return;}
		local=['127.0.0.1','localhost','[::1]','0.0.0.0'].includes(url.hostname);
		if(url.hostname==='0.0.0.0')url.hostname='127.0.0.1';
		const wasNative=native;
		native=desktop&&local;
		frame.style.visibility=native?'hidden':'';
		save(url.href);
		hint.hidden=desktop||!local;
		hint.textContent='외부에서 열기';
		if(native){
			if(!wasNative)frame.removeAttribute('src');
			send(reload?'reload':'open',address);
			place();
		}else{
			if(wasNative)send('close');
			frame.src=address;
		}
	}
	input.addEventListener('change',()=>navigate(input.value));
	document.querySelector('.reload-button').onclick=()=>navigate(input.value,true);
	document.querySelector('.back-button').onclick=()=>native?send('back'):history.back();
	document.querySelector('.forward-button').onclick=()=>native?send('forward'):history.forward();
	external.onclick=()=>api.postMessage({type:'openExternal',url:address});
	function lock(enabled){document.body.classList.toggle('enable-focus-lock-indicator',enabled);}
	window.addEventListener('message',e=>{
		const m=e.data;
		if(!m||e.source===frame.contentWindow)return;
		if(m.type==='focus')native?send('focus'):frame.focus();
		if(m.type==='didChangeFocusLockIndicatorEnabled')lock(m.focusLockEnabled);
		if(native&&m.type==='agentcode.location'&&typeof m.url==='string')save(m.url);
		if(native&&m.type==='agentcode.failed'){
			hint.hidden=false;
			hint.textContent='브라우저 연결 실패 · 외부에서 열기';
		}
	});
	window.addEventListener('focus',()=>document.body.classList.remove('iframe-focused'));
	window.addEventListener('blur',()=>requestAnimationFrame(()=>document.body.classList.toggle('iframe-focused',document.activeElement===frame)));
	new ResizeObserver(place).observe(frame);
	lock(settings.focusLockEnabled);
	navigate(settings.url);
}

const desktop=window.top.agentcodeNativeBrowser===true&&!!window.top.chrome?.webview;
const clients=new WeakMap();
function attachBrowser(webview){
	if(clients.has(webview))return;
	const id=crypto.randomUUID(),top=window.top,bridge=top.chrome.webview;
	let frameBox,alive=false,previous='',timer,raf;
	const post=(action,value='')=>bridge.postMessage('agentcode.browser|'+id+'|'+action+'|'+value);
	const hide=()=>{
		if(previous){previous='';post('hide');}
	};
	function position(){
		raf=0;
		const frame=webview.element;
		if(!alive||!frameBox||!frame?.isConnected||document.hidden)return hide();
		if(window===top&&document.body.classList.contains('workspaceAway'))return hide();
		const bounds=frame.getBoundingClientRect();
		if(bounds.width<30||bounds.height<50||!frame.checkVisibility({checkVisibilityCSS:true}))return hide();
		let left=bounds.left,upper=bounds.top;
		for(let w=window;w!==top;w=w.parent){
			const pane=w.frameElement;
			if(pane?.inert||!pane?.checkVisibility({checkVisibilityCSS:true}))return hide();
			const box=pane.getBoundingClientRect();
			left+=box.left;upper+=box.top;
			if(w.parent.document.elementFromPoint(left+10,upper+10)!==pane)return hide();
		}
		// A native child window must never obscure editor dialogs or menus.
		const obstruction='dialog[open],:popover-open,.quick-input-widget,.context-view > .monaco-menu-container,.monaco-dialog-box,.monaco-hover,.suggest-widget.visible,.monaco-sash.active';
		for(const doc of new Set([document,top.document])){
			for(const node of doc.querySelectorAll(obstruction)){
				if(!node.checkVisibility({checkVisibilityCSS:true}))continue;
				const area=node.getBoundingClientRect();
				if(!area.width||!area.height)continue;
				// Tooltips in the chat or explorer shouldn't blank the editor.
				if(node.matches('.monaco-hover,.suggest-widget,.monaco-menu-container')){
					const x=doc===document?bounds.left:left,y=doc===document?bounds.top:upper;
					if(area.right<=x||area.left>=x+bounds.width||area.bottom<=y||area.top>=y+bounds.height)continue;
				}
				return hide();
			}
		}
		const [x,y,right,bottom]=frameBox;
		const width=top.innerWidth,height=top.innerHeight;
		const coords=[(left+x)/width,(upper+y)/height,(left+Math.min(right,bounds.width))/width,(upper+Math.min(bottom,bounds.height))/height];
		if(coords[2]<=coords[0]||coords[3]<=coords[1])return hide();
		const value=coords.map(n=>Math.min(100000,Math.max(0,Math.round(n*100000)))).join(',');
		if(value!==previous){previous=value;post('bounds',value);}
	}
	const layout=()=>{if(!raf&&alive)raf=requestAnimationFrame(position);};
	const observe=new ResizeObserver(layout);
	const changes=new MutationObserver(layout);
	function stop(){
		if(alive)post('close');
		alive=false;previous='';frameBox=undefined;
		clearInterval(timer);observe.disconnect();changes.disconnect();
	}
	webview.onMessage(({message:m})=>{
		if(m?.type!=='agentcode.loopback')return;
		if(m.action==='close')return stop();
		if(m.action==='open'||m.action==='reload'){
			if(typeof m.value!=='string'||m.value.length>8192)return;
			let url;
			try{url=new URL(m.value);}catch{return;}
			if(!['http:','https:'].includes(url.protocol)||url.username||url.password||
				!['localhost','127.0.0.1','[::1]'].includes(url.hostname))return;
			if(!alive){
				alive=true;
				timer=setInterval(layout,350);
				if(webview.element)observe.observe(webview.element);
				// Observe overlay containers, never the streaming chat or editor trees.
				for(const doc of new Set([document,top.document])){
					for(const node of doc.querySelectorAll('body,.monaco-workbench,.context-view,.quick-input-widget')){
						changes.observe(node,{childList:true,attributes:true,attributeFilter:['class','style','hidden']});
					}
				}
				if(window.frameElement)changes.observe(window.frameElement,{attributes:true,attributeFilter:['class','inert']});
				if(webview.element)changes.observe(webview.element,{attributes:true,attributeFilter:['style','class']});
			}
			post(m.action,url.href);
			layout();
		}else if(alive&&m.action==='layout'&&Array.isArray(m.value)&&m.value.length===4&&m.value.every(Number.isFinite)){
			frameBox=m.value;layout();
		}else if(alive&&['back','forward','focus'].includes(m.action))post(m.action);
	});
	const reply=e=>{
		const prefix='agentcode.browser|'+id+'|';
		if(!alive||typeof e.data!=='string'||!e.data.startsWith(prefix))return;
		const url=e.data.slice(prefix.length);
		if(!url)previous='';
		webview.postMessage(url?{type:'agentcode.location',url}:{type:'agentcode.failed'});
	};
	bridge.addEventListener('message',reply);
	clients.set(webview,true);
	window.addEventListener('pagehide',stop);
	webview.onDidDispose(()=>{
		stop();
		cancelAnimationFrame(raf);
		window.removeEventListener('pagehide',stop);
		bridge.removeEventListener('message',reply);
		clients.delete(webview);
	});
}
window.agentcodeBrowserContent=(html,webview)=>{
	if(typeof html!=='string'||!html.includes('simple-browser-settings'))return html;
	const script=/<script\b(?=[^>]*\bsrc="[^"]*index\.js[^"]*")[^>]*\bnonce="([a-zA-Z0-9_+=/-]+)"[^>]*>\s*<\/script>/i;
	if(!script.test(html))return html;
	if(desktop)attachBrowser(webview);
	return html.replace(script,(_,nonce)=>'<script nonce="'+nonce+'">('+browserPage.toString()+')('+!!desktop+')</script>');
};
