import { spawn, execFileSync } from 'node:child_process';
import {spawnSsh} from './ssh-auth.mjs';
export {spawnSsh};
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import pty from 'node-pty';
import { StringDecoder } from 'node:string_decoder';
import { deflateSync } from 'node:zlib';
const home = os.homedir(),
	config = path.join(home, '.ssh', 'config');
export function readHosts(file = config) {
	const aliases = new Set(['Local']);
	const seen = new Set();
	const sshDir = path.dirname(file);
	function visit(filename, depth) {
		if (depth > 16 || seen.has(filename) || seen.size >= 512) return;
		seen.add(filename);
		let source;
		try {
			const stat = fs.statSync(filename);
			if (!stat.isFile() || (depth && stat.size > 4 * 1024 * 1024)) return;
			source = fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '');
		} catch (err) {
			if (err.code === 'ENOENT' || (depth && ['ENOTDIR','EACCES','EPERM','ELOOP'].includes(err.code))) return;
			throw err;
		}
		for (const [,keyword,values] of source.matchAll(/^[\t ]*(Host|Include)(?:[ \t]*=[ \t]*|[ \t]+)([^\r\n]+)/gim)) {
			for (const [,quoted,plain] of values.matchAll(/"([^"]*)"|([^#\s"]+)|#.*/g)) {
				const name = quoted ?? plain;
				if (!name) break;
				if (keyword.toLowerCase() === 'host') {
					if (/^[\w][\w.-]*$/.test(name)) aliases.add(name);
					continue;
				}
				// OpenSSH resolves relative includes from ~/.ssh even in nested files.
				const pattern = path.resolve(sshDir, name.replace(/^~(?=[\\/])/, path.dirname(sshDir)));
				if (/[*?\[]/.test(pattern)) {
					const files = fs.globSync(pattern.replaceAll('\\', '/').replace(/\*{2,}/g, '*'));
					for (const child of files.sort()) visit(child, depth + 1);
				} else visit(pattern, depth + 1);
			}
		}
	}
	visit(file, 0);
	return [...aliases];
}
export function refreshHosts() { return readHosts(); }
// SSH may be started by separate file, chat and extension processes. Validate
// new connections against the current config, including changes to glob matches.
export function knownHost(host) {
	return host === 'Local' || (typeof host === 'string' && refreshHosts().includes(host));
}
const workers = new Map();
const sshArgs = [
	'-o',
	'ConnectTimeout=10',
	'-o',
	'ServerAliveInterval=8',
	'-o',
	'ServerAliveCountMax=2',
	'-o',
	'StrictHostKeyChecking=yes',
];
function check({ host, root }, existing) {
	if (!root || /[\0\r\n]/.test(root) || (!existing && !knownHost(host))) throw Error('Invalid workspace');
}
function worker(host) {
	const source = host === 'Local' ? '' : fs.readFileSync(new URL('files.py', import.meta.url)).toString('base64');
	const child =
		host === 'Local'
			? spawn('python', ['-I', '-u', path.join(import.meta.dirname, 'files.py')], { windowsHide: true })
			: spawnSsh(
					host,
					[
						...sshArgs,
						'-T',
						'-o',
						'BatchMode=yes',
						host,
						'python3 -u -c "import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))" --ssh-worker',
					],
					{ windowsHide: true },
				);
	const pending = new Map();
	let err = '',
		idle;
	child.stderr.on('data', (b) => (err = (err + b).slice(-800)));
	const done = () => {
		if (workers.get(host) === send) workers.delete(host);
		clearTimeout(idle);
		for (const req of pending.values()) req.reject(Error(err || 'Workspace disconnected'));
		pending.clear();
	};
	child.on('error', (e) => {
		err = e.message;
		done();
	});
	// On Windows an SSH jump process can retain the stdio pipes after ssh
	// exits. 'close' then never arrives. Let buffered replies drain briefly.
	child.once('exit',()=>{
		if(workers.get(host)===send)workers.delete(host);
		clearTimeout(idle);
		setTimeout(()=>{
			done();
			child.stdin.destroy();
			child.stdout.destroy();
			child.stderr.destroy();
		},100).unref();
	});
	child.on('close', done);
	child.stdin.on('error', done);
	if(source)child.stdin.write(source+'\n');
	readline.createInterface({ input: child.stdout }).on('line', (line) => {
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			return;
		}
		const req = pending.get(msg.id);
		if (!req) return;
		pending.delete(msg.id);
		req.resolve(msg);
		if (!pending.size)
			idle = setTimeout(() => {
				if (workers.get(host) === send) workers.delete(host);
				child.stdin.end();
			}, 90000);
	});
	function send(r) {
		clearTimeout(idle);
		const id = randomUUID();
		return new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				err='Workspace connection timed out';
				done();
				child.kill();
			},60000);
			pending.set(id, {
				resolve: (m) => {
					clearTimeout(timeout);
					resolve(m);
				},
				reject: (e) => {
					clearTimeout(timeout);
					reject(e);
				},
			});
			child.stdin.write(JSON.stringify({ ...r, id }) + '\n');
		});
	}
	workers.set(host, send);
	return send;
}
export const sessions = new Map();
// Existing requests finish on the transport they started with.
export function resetWorker(host){workers.delete(host)}
const safeReads = new Set(['agyReplies', 'codexReplay', 'info', 'syntax', 'cliStatus', 'findSource', 'stat', 'list', 'read', 'previewImage', 'trees', 'git', 'base', 'patch']);
export async function files(r) {
	const existing = workers.get(r.host);
	// A live SSH transport remains bound to its original machine. Removing an
	// alias must neither discard pending saves nor start a new connection.
	check(r, existing);
	try {
		return await (existing || worker(r.host))(r);
	} catch (error) {
		// A stale transport may not have observed a network change yet. Never
		// retry a write because it may have completed before the reply was lost.
		if (!existing || r.host === 'Local' || !safeReads.has(r.op) || !knownHost(r.host)) throw error;
		return (workers.get(r.host) || worker(r.host))(r);
	}
}
const names = ['codex', 'claude', 'agy', 'shell'];
export function find(name) {
	if (name === 'shell') return 'powershell.exe';
	if (name === 'agy')
		for (const file of [
			path.join(process.env.LOCALAPPDATA, 'agy/bin/agy.exe'),
			path.join(import.meta.dirname, 'dist/agy.exe'),
		])
			if (fs.existsSync(file)) return file;
	try {
		return execFileSync('where.exe', [name + '.exe'], { encoding: 'utf8', windowsHide: true })
			.trim()
			.split(/\r?\n/)[0];
	} catch {}
	if (name === 'claude') {
		const dir = path.join(home, '.vscode', 'extensions');
		if (fs.existsSync(dir))
			for (const folder of fs
				.readdirSync(dir)
				.filter((n) => n.startsWith('anthropic.claude-code-'))
				.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
				const exe = path.join(dir, folder, 'resources', 'native-binary', 'claude.exe');
				if (fs.existsSync(exe)) return exe;
			}
	}
	for (const dir of ['.local/bin', '.agy/bin', '.antigravity/antigravity-cli/bin']) {
		const file = path.join(home, dir, name + '.exe');
		if (fs.existsSync(file)) return file;
	}
	return null;
}

// The WebSocket and terminal ID outlive an SSH transport. Reattach only to
// the original owner; a missing owner must not silently open a fresh shell.
function sshPty(host, argv, cols, rows) {
	const id = randomUUID().replaceAll('-', ''), token = randomUUID().replaceAll('-', '');
	const source = deflateSync(fs.readFileSync(new URL('ssh-terminal.py', import.meta.url))).toString('base64');
	const remote = 'python3 -I -u -c "import sys,base64,zlib;exec(zlib.decompress(base64.b64decode(sys.stdin.buffer.readline())))"';
	const flags = [...sshArgs, '-T', '-o', 'BatchMode=yes', host, remote];
	let child, retry, heartbeat, timeout, onData, onExit;
	let generation = 0, offset = 0, attempt = 0, lastReply = Date.now();
	let connected = false, opened = false, finished = false, initialInput = '';
	let decoder = new StringDecoder('utf8');
	const status = text => onData('\r\n\x1b[33mSSH · ' + text + '\x1b[0m\r\n');
	function clearTimers() {
		clearTimeout(timeout);
		clearTimeout(retry);
		clearInterval(heartbeat);
	}
	function finish(exitCode, reason) {
		if (finished) return;
		finished = true;
		clearTimers();
		const tail = decoder.end();
		if (tail) onData(tail);
		if (reason) status(reason);
		onExit({exitCode});
	}
	function write(payload) {
		if (connected && !finished) child.stdin.write(JSON.stringify(payload) + '\n');
	}
	function dial() {
		if (finished) return;
		const proc = child = spawnSsh(host, flags, {windowsHide:true, stdio:['pipe','pipe','ignore']});
		const request = {id, token, generation: ++generation, create: !opened, offset, cols, rows, argv};
		const lost = () => {
			if (finished || child !== proc) return;
			clearTimers();
			child = null;
			connected = false;
			if (proc.exitCode === null) proc.kill();
			if (opened && Date.now() - lastReply >= 180000)
				return finish(1, '연결 유지 시간이 만료되었습니다.');
			if (!opened && attempt >= 2) proc.trackSsh?.('terminal','failed');
			if (!opened && attempt >= 2)
				return finish(1, '터미널에 연결할 수 없습니다. SSH 연결과 Python 3을 확인하세요.');
			if (!attempt) status('다시 연결 중 · 연결될 때까지 키 입력이 전달되지 않습니다.');
			const delay = [200, 800, 1500, 3000, 5000][Math.min(attempt++, 4)];
			retry = setTimeout(dial, delay);
		};
		proc.once('error', lost);
		proc.once('close', lost);
		proc.stdin.on('error', lost);
		timeout = setTimeout(lost, 18000);
		readline.createInterface({input:proc.stdout}).on('line', line => {
			if (finished || child !== proc) return;
			let msg;
			try { msg = JSON.parse(line); } catch { return; }
			if (msg.expired) return finish(1, '기존 터미널이 만료되었습니다.');
			if (msg.ready && !connected) {
				clearTimeout(timeout);
				connected = opened = true;
				proc.trackSsh?.('terminal');
				if (attempt) status('기존 터미널에 다시 연결했습니다.');
				attempt = 0;
				lastReply = Date.now();
				heartbeat = setInterval(() => {
					if (Date.now() - lastReply > 22000) return lost();
					write({ping:true});
				}, 10000);
				write({cols, rows});
				if (initialInput) {
					write({input:initialInput});
					initialInput = '';
				}
			}
			if (!connected) return;
			if (msg.pong) lastReply = Date.now();
			if (Number.isInteger(msg.exit)) return finish(msg.exit);
			if (msg.data && Number.isSafeInteger(msg.offset)) {
				if (msg.offset > offset) {
					status('연결 중단 중 출력 일부가 생략되었습니다.');
					decoder = new StringDecoder('utf8');
				}
				const bytes = Buffer.from(msg.data, 'base64');
				const text = decoder.write(bytes.subarray(Math.max(0, offset - msg.offset)));
				offset = Math.max(offset, msg.offset + bytes.length);
				if (text) onData(text);
			}
		});
		proc.stdin.write(source + '\n' + JSON.stringify(request) + '\n');
	}
	dial();
	return {
		onData(fn) { onData = fn; },
		onExit(fn) { onExit = fn; },
		write(input) {
			// The workspace may post its install command before the first ready.
			// Never buffer or replay input after a transport interruption.
			if (!opened && !attempt && initialInput.length + input.length <= 32768) initialInput += input;
			else write({input});
		},
		resize(width, height) {
			cols = width; rows = height;
			write({cols, rows});
		},
		kill() {
			if (finished) return;
			if (connected) write({close:true});
			else {
				// Best effort while redialing. No owner is created by a close.
				const closer = spawnSsh(host, flags, {windowsHide:true, stdio:['pipe','ignore','ignore']});
				closer.once('error', () => {});
				closer.stdin.on('error', () => {});
				closer.stdin.end(source + '\n' + JSON.stringify({id, token, generation:++generation, create:false, closing:true}) + '\n');
				setTimeout(() => { if (closer.exitCode === null) closer.kill(); }, 12000).unref();
			}
			finish(0);
			if (child) {
				const proc = child;
				proc.stdin.end();
				setTimeout(() => { if (proc.exitCode === null) proc.kill(); }, 2000).unref();
			}
		},
	};
}

export function launch({ host, root, agent, cols, rows, action }) {
	check({ host, root });
	if (!names.includes(agent) || sessions.size >= 20) throw Error('Invalid agent or session limit (20)');
	const local = host === 'Local';
	const extra =
		action === 'login'
			? { claude: ['auth', 'login'], codex: ['login'], agy: ['login'] }[agent]
			: action === 'resume'
				? { claude: ['--resume'], codex: ['resume'], agy: ['--continue'] }[agent]
				: [];
	if (!extra) throw Error('Select a CLI first');
	// ConPTY looks up the literal filename without PATHEXT expansion.
	let exe = local ? find(agent) : process.platform === 'win32' ? 'ssh.exe' : 'ssh',
		args = extra;
	if (!exe) {
		try {
			execFileSync('where.exe', [agent + '.cmd'], { windowsHide: true });
			exe = 'cmd.exe';
			args = ['/d', '/c', agent, ...extra];
		} catch {
			throw Error(agent + ' CLI not installed or missing from PATH');
		}
	}
	if (!local) {
		const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
		// An interactive login script may replace the SSH account with a second
		// login shell in another home. Keep the same identity as the file service.
		const command = 'cd -- ' + quote(root) + ' || exit 1; ' +
			'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"; ' +
			(agent === 'shell'
				? 'if grep -Eq \'^[[:space:]]*exec[[:space:]]+(sudo|su)[[:space:]]\' "$HOME/.bashrc" 2>/dev/null; then exec bash --noprofile --norc -i; fi; exec "${SHELL:-/bin/bash}" -i'
				: 'exec ' + [agent, ...extra].join(' '));
		args = ['bash', agent === 'shell' ? '-c' : '-lc', command];
	}
	const term = local ? pty.spawn(exe, args, {
		cols,
		rows,
		cwd: root,
		name: 'xterm-256color',
		env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
	}) : sshPty(host, args, cols, rows);
	const id = randomUUID(),
		meta = { id, agent, host, root, time: Date.now() },
		clients = new Set();
	// A terminal belongs to its workspace frame. Hiding the frame keeps its
	// socket open, while a reload or crash must not leak a shell indefinitely.
	let cleanup;
	function expireUnattachedShell() {
		if (agent !== 'shell' || clients.size || !sessions.has(id)) return;
		clearTimeout(cleanup);
		cleanup = setTimeout(() => sessions.get(id)?.close(), 30000);
		cleanup.unref();
	}
	let history = '';
	term.onData((s) => {
		history += s;
		if (history.length > 524288) history = history.slice(-393216);
		for (const ws of clients)
			if (ws.bufferedAmount > 2097152) ws.close(1013, 'Reconnect for recent output');
			else ws.send(s);
	});
	term.onExit((e) => {
		meta.exit = e.exitCode;
		for (const ws of clients) ws.close(1000, 'Exit ' + e.exitCode);
	});
	sessions.set(id, {
		meta,
		close() {
			if (!sessions.delete(id)) return;
			clearTimeout(cleanup);
			if (meta.exit === undefined) term.kill();
		},
		attach(ws) {
			clearTimeout(cleanup);
			clients.add(ws);
			ws.send(history);
			if (meta.exit !== undefined) ws.close(1000, 'Exit ' + meta.exit);
			ws.on('close', () => {
				clients.delete(ws);
				expireUnattachedShell();
			});
			ws.on('message', (data) => {
				try {
					const { input, cols, rows } = JSON.parse(data);
					if (typeof input === 'string') term.write(input);
					else if (
						Number.isInteger(cols) &&
						Number.isInteger(rows) &&
						cols > 1 &&
						rows > 1 &&
						cols < 1000 &&
						rows < 500
					)
						term.resize(cols, rows);
				} catch {
					ws.close();
				}
			});
		},
	});
	expireUnattachedShell();
	return meta;
}
