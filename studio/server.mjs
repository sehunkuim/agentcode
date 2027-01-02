import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { attachNotebook } from './ssh-notebook.mjs';
import { attachPorts } from './ports.mjs';
import { refreshHosts, files, launch, sessions, knownHost, resetWorker } from './backend.mjs';
import { authenticatedHosts,forgetSsh,sshLogin,pickIdentity,sshTrace,workspaceStep } from './ssh-auth.mjs';
process.chdir(import.meta.dirname);
const bridge = process.argv.includes('--upgrade-shell');
// Keep existing terminals on the old service during an in-place desktop
// upgrade. A single loopback companion serves hosts unknown to that build.
const secureService = process.argv.includes('--ssh-service');
const upgrading = secureService || process.argv.includes('--upgrade-hosts');
const companion = upgrading ? await import('./chat.mjs') : null;
const port = secureService ? 4187 : upgrading ? 4183 : bridge ? 4178 : process.env.AGENTCODE_TEST_PORT === '4573' ? 4573 : 4173,
	host = '127.0.0.1:' + port;
const symbols = path.join(
	process.env.LOCALAPPDATA,
	'Programs/Antigravity IDE/resources/app/extensions/theme-symbols',
);
const types = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.wasm': 'application/wasm',
	'.woff': 'font/woff',
	'.ttf': 'font/ttf',
	'.svg': 'image/svg+xml',
};
const extensions = [
	'theme-defaults',
	'theme-seti',
	'python',
	'typescript-basics',
	'javascript',
	'json',
	'css',
	'html',
	'markdown-basics',
	'yaml',
	'shellscript',
	'cpp',
	'rust',
	'go',
	'java',
	'powershell',
	'xml',
	'bat',
	'ini',
	'diff',
	'git-base',
	'sql',
]
	.filter((n) => fs.existsSync('../extensions/' + n + '/package.json'))
	.map((extensionPath) => {
		const dir = '../extensions/' + extensionPath + '/';
		const packageJSON = JSON.parse(fs.readFileSync(dir + 'package.json', 'utf8'));
		delete packageJSON.main;
		delete packageJSON.browser;
		return {
			extensionPath,
			packageJSON,
			packageNLS: fs.existsSync(dir + 'package.nls.json')
				? JSON.parse(fs.readFileSync(dir + 'package.nls.json'))
				: {},
		};
	});
const exposed = new Map([
	['/', 'index.html'],
	['/client.js', 'client.js'],
	['/style.css', 'style.css'],
	[
		'/out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
		(process.env.AGENTCODE_INSTALLED ? '..' : 'dist/compatible') + '/src/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html',
	],
]);
function valid(req) {
	return (
		['localhost:' + port, host].includes(req.headers.host) &&
		req.headers.origin === 'http://' + (bridge || upgrading ? req.headers.host.replace(/:41(?:78|83|87)$/, ':4173') : req.headers.host)
	);
}
const server = http.createServer(async (req, res) => {
	res.setHeader('Cache-Control', 'no-store');
	res.setHeader('X-Frame-Options', 'SAMEORIGIN');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('X-Content-Type-Options', 'nosniff');
	try {
		if (![host, 'localhost:' + port].includes(req.headers.host)) throw Error('Host');
		if(secureService && req.method==='GET' && req.url==='/ready' && !req.headers.origin){
			return res.end('agentcode-ssh-service');
		}
		if (bridge || upgrading) {
			if (!valid(req)) throw Error('Origin');
			res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
			if (upgrading && req.url==='/hosts' && req.method==='GET') {
				res.setHeader('Content-Type','application/json');
				return res.end(JSON.stringify({hosts:refreshHosts(),upgrade:true,authenticated:authenticatedHosts()}));
			}
			if(req.url!=='/api')throw Error('Invalid operation');
			res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
			res.setHeader('Access-Control-Allow-Methods', 'POST');
			if (req.method === 'OPTIONS') return res.writeHead(204).end();
			if (req.method !== 'POST') throw Error('Method');
		}
		if (
			req.url === '/api' &&
			req.method === 'POST' &&
			valid(req) &&
			req.headers['content-type'] === 'application/json'
		) {
			let size = 0;
			const chunks = [];
			for await (const data of req) {
				if ((size += data.length) > 24 * 1024 * 1024) throw Error('Limit: 16 MiB');
				chunks.push(data);
			}
			const r = JSON.parse(Buffer.concat(chunks));
			if (bridge && !['syntax','close','launch','cliStatus'].includes(r.op)) throw Error('Unsupported operation');
			if (bridge && r.op === 'launch' && (r.agent !== 'shell' || r.action)) throw Error('Shell only');
			res.setHeader('Content-Type', 'application/json');
			if (r.op === 'init' && r.hostsOnly) return res.end(JSON.stringify({ hosts: refreshHosts(), ...(secureService?{authenticated:authenticatedHosts()}:{}) }));
			if (['sshLogin','sshPickKey','sshForget','sshTrace'].includes(r.op)) {
				if(!secureService||r.host==='Local'||!knownHost(r.host))throw Error('Unknown SSH host');
				const abort=new AbortController();
				res.once('close',()=>{if(!res.writableEnded)abort.abort()});
				if(r.op==='sshTrace'){
					const jumpHosts=refreshHosts().filter(h=>h!=='Local'&&h!==r.host);
					return res.end(JSON.stringify({...sshTrace(r.host),jumpHosts}));
				}
				if(r.op==='sshPickKey')return res.end(JSON.stringify(await pickIdentity()));
				if(r.op==='sshForget'){
					forgetSsh(r.host);resetWorker(r.host);
					return res.end(JSON.stringify({ok:true}));
				}
				// Only accept a currently configured alias, never a command or address from the UI.
				if(r.jump!==undefined&&(r.jump==='Local'||r.jump===r.host||!knownHost(r.jump)))
					return res.end(JSON.stringify({ok:false,code:'invalidJump'}));
				const result=await sshLogin(r,abort.signal);
				if(result.ok)resetWorker(r.host);
				return res.end(JSON.stringify(result));
			}
			if(secureService&&(r.op==='info'||r.op==='list')){
				const stage=r.op==='info'?'workspace':'folder';
				try{
					const result=await files(r);
					workspaceStep(r.host,stage,result.error?'failed':undefined);
					return res.end(JSON.stringify(result));
				}catch(e){workspaceStep(r.host,stage,'failed');throw e;}
			}
			const result =
				r.op === 'init'
					? { profileChat: true, sshNotebook:true, hosts: refreshHosts(), root: process.env.AGENTCODE_WORKSPACE || path.resolve('..'), extensions }
					: r.op === 'sessions'
						? [...sessions.values()].map((s) => s.meta)
						: r.op === 'launch'
							? launch({
									...r,
									cols: Math.min(500, Math.max(10, r.cols | 0)),
									rows: Math.min(180, Math.max(3, r.rows | 0)),
								})
							: r.op === 'close'
								? (sessions.get(r.id)?.close(), true)
								: await files(r);
			return res.end(JSON.stringify(result));
		}
		const url = decodeURIComponent(new URL(req.url, 'http://' + host).pathname);
		if (req.method !== 'GET' || /[\\:]/.test(url) || url.includes('..')) throw Error('Invalid URL');
		let file = exposed.get(url);
		if (/^\/out\/notebook\/(ipynb|markdown-language-features|notebook-renderers)\/(notebook-out|renderer-out)\/[\w.-]+\.js$/.test(url)
			&& /^http:\/\/[a-z0-9-]+\.localhost:4176$/.test(req.headers.origin || '')) {
			res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
			res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
			res.setHeader('Vary','Origin');
		}
		if (!file && url.startsWith('/out/')) file = 'dist' + url;
		if (
			url.startsWith('/extensions/') &&
			extensions.some((e) => url.startsWith('/extensions/' + e.extensionPath + '/'))
		)
			file = '..' + url;
		if (url.startsWith('/extensions/theme-symbols/src/'))
			file = path.join(symbols, url.slice('/extensions/theme-symbols/'.length));
		if (
			/^\/node_modules\/(@xterm\/(xterm|addon-[a-z0-9-]+)|vscode-(textmate|oniguruma)|@vscode\/(diff|tree-sitter-wasm|vscode-languagedetection))\//.test(
				url,
			)
		)
			file = url.slice(1);
		const type = types[path.extname(file || '')];
		if (!file || !type || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
			res.writeHead(404);
			return res.end();
		}
		const stat = fs.statSync(file);
		const tag = '"' + stat.size + '-' + stat.mtimeMs + '"';
		res.setHeader('Cache-Control', 'private, no-cache');
		res.setHeader('ETag', tag);
		if (req.headers['if-none-match'] === tag) {
			res.writeHead(304);
			return res.end();
		}
		res.setHeader('Content-Type', type);
		fs.createReadStream(file)
			.on('error', () => res.destroy())
			.pipe(res);
	} catch (e) {
		res.writeHead(400);
		res.end(JSON.stringify({ error: e.message }));
	}
});
if (fs.existsSync(path.join(symbols, 'package.json'))) {
	const { name, version, publisher, engines, contributes } = JSON.parse(
		fs.readFileSync(path.join(symbols, 'package.json')),
	);
	extensions.push({
		extensionPath: 'theme-symbols',
		packageJSON: { name, version, publisher, engines, contributes: { iconThemes: contributes.iconThemes } },
	});
}
const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 ** 20 });
const live = new Set();
server.on('upgrade', (req, socket, head) => {
	if (!valid(req)) return socket.destroy();
	if (upgrading && (req.url==='/'||req.url==='/auth'))return companion.upgradeChat(req,socket,head);
	sockets.handleUpgrade(req, socket, head, (ws) => {
		ws.on('error', () => ws.terminate());
		if (req.url === '/notebook' && !bridge) return attachNotebook(ws);
		if (req.url === '/ports' && (secureService || (!upgrading && !bridge))) return attachPorts(ws);
		if (req.url === '/live') {
			live.add(ws);
			ws.on('close', () => live.delete(ws));
		} else if (req.url.startsWith('/pty/') && sessions.has(req.url.slice(5)))
			sessions.get(req.url.slice(5)).attach(ws);
		else ws.close();
	});
});
let timer,
	busy = false,
	dirty = false;
function update(bundle) {
	dirty ||= bundle;
	clearTimeout(timer);
	timer = setTimeout(() => {
		if (busy) return;
		if (!dirty) {
			for (const socket of live) socket.send('reload');
			return;
		}
		dirty = false;
		busy = true;
		spawn(process.execPath, ['build.mjs'], { stdio: 'inherit', windowsHide: true }).on('exit', (code) => {
			busy = false;
			if (!code || dirty) update(false);
		});
	}, 350);
}
if (secureService) await import('./ssh-runtime.mjs');
if (upgrading && !secureService) {
	const owner=Number(process.env.AGENTCODE_HOST_UPGRADE_PID);
	if (!Number.isInteger(owner)||owner<=0)throw Error('Missing upgrade owner');
	setInterval(()=>{
		try{process.kill(owner,0);}
		catch{if(!sessions.size&&!companion.chatsInUse())process.exit(0);}
	},30000).unref();
}
if (!upgrading && !bridge && !process.env.AGENTCODE_INSTALLED) {
	fs.watch('remote-ssh', () => update(true));
	for (const file of ['client.js', 'style.css', 'index.html', 'app.ts', 'math.ts', 'workspace-switch.js', 'bots.js', 'chat-layout.js', 'activity.js', 'build.mjs'])
		fs.watchFile(file, { interval: 800 }, () => update(/\.(ts|js|mjs)$/.test(file)));
	fs.watch('dist/compatible/src', { recursive: true }, (_, file) => {
		if (/\.(ts|css)$/.test(file)) update(true);
	});
}
server.listen(port, '127.0.0.1', () => console.log('http://' + host));
