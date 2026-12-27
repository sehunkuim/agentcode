import net from 'node:net';
import {knownHost, spawnSsh} from './backend.mjs';

const loopback = '127.0.0.1';
const isPort = value => Number.isInteger(value) && value >= 1 && value <= 65535;
const reserved = new Set();
const ready = 'agentcode-port-ready';
const sshOptions = [
	'BatchMode=yes', 'StrictHostKeyChecking=yes', 'ConnectTimeout=10',
	'ServerAliveInterval=10', 'ServerAliveCountMax=3', 'ExitOnForwardFailure=yes',
	'GatewayPorts=no', 'PermitLocalCommand=no', 'ForwardAgent=no', 'ControlMaster=no',
	'ControlPath=none', 'ForkAfterAuthentication=no', 'StdinNull=no', 'ClearAllForwardings=no',
].flatMap(option => ['-o', option]);

// Keep a reservation across the handoff to ssh.exe, including concurrent tabs.
function reserve(port) {
	if (reserved.has(port)) return Promise.resolve(null);
	return new Promise(resolve => {
		const probe = net.createServer(socket => socket.destroy());
		probe.once('error', () => resolve(null));
		probe.listen({host:loopback, port, exclusive:true}, () => {
			const candidate = probe.address().port;
			const available = !reserved.has(candidate);
			if (available) reserved.add(candidate);
			probe.close(() => resolve(available ? candidate : null));
		});
	});
}

function reason(stderr, connected) {
	if (connected) return 'SSH 연결이 종료되어 포트 전달이 중단되었습니다.';
	if (/Permission denied|Authentication failed|Host key verification failed/i.test(stderr))
		return 'SSH 인증에 실패했습니다. SSH 패널에서 먼저 연결하세요.';
	if (/Address already in use|cannot listen|could not request local forwarding/i.test(stderr))
		return '로컬 포트를 사용할 수 없습니다. 다른 포트를 선택하세요.';
	return 'SSH 포트 전달에 실패했습니다. 서버 연결과 SSH 설정을 확인하세요.';
}

// Ownership is per socket. No tunnel or authenticated SSH process is shared
// across tabs, even if their request ids are identical.
export function attachPorts(ws, {allowed = knownHost, launch = spawnSsh, timeout = 25000} = {}) {
	const tunnels = new Map();
	const send = message => {
		if (ws.readyState === 1) ws.send(JSON.stringify(message));
	};
	function stop(tunnel, error) {
		const {id, child, localPort} = tunnel;
		if (tunnels.get(id) !== tunnel) return;
		tunnels.delete(id);
		clearTimeout(tunnel.timer);
		reserved.delete(localPort);
		if (child && child.exitCode === null && child.signalCode === null) {
			child.stdin.end();
			child.kill();
		}
		send(error ? {id, error} : {id, closed:true});
	}
	async function start(tunnel, {host, port, localPort}) {
		const {id} = tunnel;
		const current = () => tunnels.get(id) === tunnel;
		const local = await reserve(localPort ?? port) ?? (localPort === undefined && current() ? await reserve(0) : null);
		if (!current()) {
			reserved.delete(local);
			return;
		}
		if (!local) return stop(tunnel, '로컬 포트를 사용할 수 없습니다. 다른 포트를 선택하세요.');
		tunnel.localPort = local;
		// ExitOnForwardFailure makes OpenSSH install the listener before the
		// remote command starts. EOF on parent exit ends this foreground lease.
		// Never probe the forwarded service with a synthetic TCP/HTTP request.
		const args = ['-T', ...sshOptions, '-L', loopback + ':' + local + ':' + loopback + ':' + port,
			host, 'echo ' + ready + '; exec cat >/dev/null'];
		const child = tunnel.child = launch(host, args, {windowsHide:true, stdio:['pipe','pipe','pipe']});
		let stderr = '', stdout = '', connected = false;
		const failed = () => stop(tunnel, reason(stderr, connected));
		child.once('error', failed);
		child.once('exit', failed);
		child.stdin.on('error', failed);
		child.stderr.on('data', data => { if (!connected) stderr = (stderr + data).slice(-4096); });
		child.stdout.on('data', data => {
			if (connected || !current()) return;
			stdout += data;
			if (stdout.split(/\r?\n/).slice(0, -1).includes(ready)) {
				connected = true;
				clearTimeout(tunnel.timer);
				send({id, localPort:local});
			}
			stdout = stdout.slice(-(ready.length + 1));
		});
	}
	ws.once('close', () => {
		for (const tunnel of tunnels.values()) stop(tunnel);
	});
	ws.on('message', (data, binary) => {
		let request;
		if (!binary && data.length <= 4096) {
			try { request = JSON.parse(data.toString()); } catch {}
		}
		const id = request?.id;
		if (!(typeof id === 'string' && id.length && id.length <= 128) && !Number.isSafeInteger(id))
			return send({id:null, error:'올바르지 않은 포트 요청입니다.'});
		const {op, host, port, localPort} = request;
		if (op === 'close') {
			const tunnel = tunnels.get(id);
			return tunnel ? stop(tunnel) : send({id, closed:true});
		}
		if (op !== 'forward' || !isPort(port) || (localPort !== undefined && !isPort(localPort)))
			return send({id, error:'포트는 1부터 65535까지의 정수여야 합니다.'});
		if (tunnels.has(id)) return send({id, error:'이미 사용 중인 요청 ID입니다.'});
		if (tunnels.size >= 32) return send({id, error:'한 탭에서 최대 32개까지 포트를 전달할 수 있습니다.'});
		try {
			if (typeof host !== 'string' || host === 'Local' || !/^[\w][\w.-]*$/.test(host) || !allowed(host))
				return send({id, error:'SSH 설정에 등록된 서버를 선택하세요.'});
		} catch {
			return send({id, error:'SSH 설정을 읽을 수 없습니다.'});
		}
		const tunnel = {id};
		tunnels.set(id, tunnel);
		tunnel.timer = setTimeout(() => stop(tunnel, 'SSH 포트 전달 연결 시간이 초과되었습니다.'), timeout);
		start(tunnel, request).catch(() => stop(tunnel, 'SSH 포트 전달을 시작할 수 없습니다.'));
	});
}
