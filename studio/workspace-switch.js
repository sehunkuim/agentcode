// A workbench owns its file system, editor models, chat socket and extension host.
// Never retarget a running workbench: a late save must stay on its original server.
const same = (a, b) => a.host === b.host && a.root === b.root;

function createPool(home) {
	const pool = new Set([home]);
	let current = home;
	let pending;
	const warming = new Map();
	// Warm the SSH file channel only. A workbench also owns a renderer,
	// extension host and file watcher, so construct it only on explicit open.
	const connected = new Map();
	const offline = new Set();
	const replies = new Map();
	function unread(host){
		return [...replies.values()].filter(x=>x.entry.workspace.host===host).sort((a,b)=>b.time-a.time);
	}
	const resident = host => !offline.has(host) && (connected.has(host) || [...pool].some(entry => entry.api && entry.workspace.host === host));
	function refreshDots() {
		current.api?.syncResident();
	}
	// Both chat panes can run in the same workspace. Count a shared session
	// once, and keep the other pane's state when one finishes or disconnects.
	function agentActivity(entry, pane, id, provider) {
		if (!pool.has(entry) || entry.workspace.host === 'Local') return;
		const previous = entry.agents?.get(pane);
		if (id) {
			if (previous?.id === id && previous.provider === provider) return;
			(entry.agents ??= new Map()).set(pane, {id, provider});
		} else if (!entry.agents?.delete(pane)) return;
		refreshDots();
	}
	function runningAgents(host) {
		const sessions = new Map();
		for (const entry of pool) {
			if (entry.workspace.host !== host || !entry.agents) continue;
			for (const {id, provider} of entry.agents.values()) sessions.set(id, provider);
		}
		return [...sessions.values()];
	}
	function online(host) {
		if (offline.delete(host)) refreshDots();
	}
	// A bot and a normal editor can intentionally point at the same directory.
	const matches = (item,w,botId) => same(item.workspace,w) && (item.botId||null)===(botId||null);
	const find = (workspace,botId) => [...pool].find(item => matches(item,workspace,botId) && item.api);
	function dispose(item) {
		if (!item.frame || item === current || !pool.delete(item)) return;
		clearTimeout(item.deadline);
		item.reject(new DOMException('Cancelled', 'AbortError'));
		item.api?.release();
		item.frame.remove();
		item.api = null;
		for(const [id,r] of replies)if(r.entry===item)replies.delete(id);
		refreshDots();
	}
	function cancel() {
		if (!pending) return;
		const item = pending;
		pending = null;
		dispose(item);
	}
	async function prepare(workspace, info, chatId, valid, botId, background = false) {
		const previous = [...pool].find(item => matches(item,workspace,botId));
		if (previous) return previous.api ? previous : previous.ready;
		if (!valid()) throw new DOMException('Cancelled','AbortError');
		const frame = document.createElement('iframe');
		frame.className = 'workspaceFrame';
		frame.title = workspace.host + ' · ' + workspace.root;
		frame.inert = true;
		frame.setAttribute('aria-hidden','true');
		const entry = {workspace, info, chatId, botId, frame, background, controller:home.controller};
		frame.agentcodeWorkspace = entry;
		pool.add(entry);
		if (!background) pending = entry;
		entry.ready = new Promise((resolve, reject) => {
			entry.reject = reject;
			entry.finish = api => {
				if (!pool.has(entry)) return;
				entry.api = api;
				offline.delete(workspace.host);
				refreshDots();
				frame.dataset.ready = 'true';
				clearTimeout(entry.deadline);
				resolve(entry);
			};
			entry.fail = reason => {
				if (!pool.has(entry)) return;
				if (pending === entry) pending = null;
				reject(new Error(reason || '작업공간을 준비하지 못했습니다.'));
				dispose(entry);
			};
			entry.deadline = setTimeout(() => entry.fail('연결 시간이 초과되었습니다. 기존 작업공간을 유지합니다.'), 45000);
		});
		// No credentials or workspace paths in the frame URL or browser history.
		frame.src = '/?workspace-frame';
		document.body.append(frame);
		return entry.ready;
	}
	// Background work has a separate queue. A foreground request never waits
	// behind unrelated hosts and can join the same in-flight connection.
	async function preload(queue, resolveInfo) {
		async function worker() {
			while (queue.length) {
				const w = queue.shift();
				const allowed = () => !JSON.parse(localStorage.removedSSHHosts || '[]').includes(w.host);
				if (!allowed() || [...pool].some(item => item.workspace.host === w.host)) continue;
				const job = (async () => {
					const info = await resolveInfo(w);
					if (!allowed()) return;
					const workspace = {host:w.host, root:typeof info === 'string' ? info : info.root};
					if (!workspace.root) return;
					connected.set(w.host,{workspace,requested:w,info,checked:Date.now()});
					offline.delete(w.host);
					refreshDots();
					return info;
				})();
				warming.set(w.host, {requested:w, job});
				try { await job; }
				catch { /* A user-initiated retry reports the connection error. */ }
				finally { warming.delete(w.host); }
			}
		}
		await Promise.all([worker(), worker()]);
	}
	function show(entry, chatId, botId) {
		if (!pool.has(entry) || !entry.api) throw Error('작업공간을 다시 열어 주세요.');
		if (pending === entry) pending = null;
		const old = current;
		if (old !== entry) {
			old.api.pause();
			if (old.frame) {
				old.frame.inert = true;
				old.frame.setAttribute('aria-hidden','true');
				old.frame.classList.remove('front');
			}
			current = entry;
			refreshDots();
			document.body.classList.toggle('workspaceAway', entry !== home);
			for (const part of document.querySelectorAll('body > :is(nav,main,aside,#editorColumn,#chatDock,#split,dialog,#notice)')) {
				part.inert = entry !== home;
			}
			if (entry.frame) {
				entry.frame.inert = false;
				entry.frame.removeAttribute('aria-hidden');
				entry.frame.classList.add('front');
			}
		}
		if(!entry.botId)sessionStorage.workspace = JSON.stringify(entry.workspace);
		entry.api.resume(chatId, botId);
		document.body.dataset.workspaceHost = entry.workspace.host;
	}
	return {
		prepare, show, cancel, find, preload, resident, online,
		unread, agentActivity, runningAgents,
		notify(entry,id,provider,reveal){
			if(!pool.has(entry)||!id)return;
			replies.set(id,{id,entry,provider,time:Date.now(),reveal});
			refreshDots();
		},
		seen(id){if(replies.delete(id))refreshDots();},
		keepAlive(ping) {
			const seen = new Set(['Local', ...JSON.parse(localStorage.removedSSHHosts || '[]')]);
			for (const item of [current, ...pool, ...connected.values()]) {
				const {host} = item.workspace;
				if (seen.has(host) || (!item.api && connected.get(host)!==item)) continue;
				seen.add(host);
				if (item.pinging) continue;
				item.pinging = true;
				ping(item.workspace).then(()=>{
					if(connected.get(host)===item)item.checked=Date.now();
					online(host);
				}).catch(() => {
					if (!pool.has(item) && connected.get(host)!==item) return;
					offline.add(host);
					refreshDots();
				})
					.finally(() => { item.pinging = false; });
			}
		},
		warming: w => {
			const ready=connected.get(w.host);
			if(ready&&Date.now()-ready.checked<90000&&!offline.has(w.host)&&(same(ready.requested,w)||same(ready.workspace,w)))return ready.info;
			const item = warming.get(w.host);
			return item && same(item.requested, w) ? item.job : null;
		},
		homeWorkspace: () => home.workspace,
		workspaces: host => [...pool].filter(entry=>entry.api && entry.workspace.host===host),
		openHosts: () => [...pool].filter(entry=>entry.api && (entry===current || entry.slept)).map(entry=>entry.workspace.host),
		showHiddenHost: host => current.api?.showHiddenHost?.(host),
		close: dispose,
		isActive: entry => current === entry,
		refresh: () => current.api.refresh(),
		async canForget(host) {
			for (const item of pool) {
				if (item.workspace.host === host && await item.api?.protectedState()) return false;
			}
			return true;
		},
		async reload() {
			// A dev-server rebuild must not destroy background tabs or an in-flight switch.
			if (pool.size > 1) return;
			for (const item of pool) if (await item.api?.protectedState(true)) return;
			if (pool.size === 1) location.reload();
		}
	};
}

export function workspaceWindow(initial) {
	const child = window.frameElement?.agentcodeWorkspace;
	if (child) return child;
	const home = {workspace:initial};
	home.controller = createPool(home);
	home.finish = api => {
		home.api = api;
		api.syncResident();
		document.body.dataset.workspaceHost = home.workspace.host;
	};
	return home;
}

