const failures = {
	auth: '기본 SSH 인증이 거절됐습니다. 서버에서 허용한 비밀번호 또는 키를 선택하세요.',
	folder: '원격 폴더를 찾을 수 없습니다. 홈 폴더나 다른 경로를 선택하세요.',
	password: '비밀번호를 확인하세요. 서버가 비밀번호 로그인을 허용하지 않으면 키로 연결하세요.',
	publickey: '공개키 인증이 필요합니다. 계정에 등록한 공개키와 짝이 맞는 개인키나 SSH 에이전트를 사용하세요.',
	passphrase: '개인키의 암호를 확인하세요.',
	changed: '서버의 호스트 키가 변경되어 연결을 중단했습니다. 서버 관리자에게 지문을 확인하세요.',
	missing: '개인키 파일을 읽을 수 없습니다. 경로와 파일 권한을 확인하세요.',
	agent: 'SSH 에이전트가 실행 중인지, 해당 개인키가 등록되어 있는지 확인하세요.',
	network: '서버에 연결할 수 없습니다. 네트워크와 SSH 설정을 확인하세요.',
	busy: '이 서버에 연결 중입니다. 진행 중인 시도가 끝나면 다시 연결하세요.',
	cancelled: '연결을 취소했습니다.',
	untrusted: '서버의 호스트 키 지문을 확인해야 합니다.',
	dns: '호스트 이름을 찾을 수 없습니다. SSH 설정의 HostName과 DNS를 확인하세요.',
	timeout: '연결 시간이 초과되었습니다. 네트워크와 서버 응답을 확인하세요.',
	refused: '서버가 연결을 거부했습니다. SSH 서비스와 포트를 확인하세요.',
	forward: '경유 서버에서 전달에 실패했습니다. 목적지 주소와 포트, 전달 권한을 확인하세요.',
	hostkey: '호스트 키를 검증하지 못했습니다. 관리자에게 서버 지문을 확인하세요.',
	config: 'SSH 설정을 읽지 못했습니다. 설정 파일의 구문과 권한을 확인하세요.',
	negotiation: '서버와 호환되는 SSH 암호화 방식을 찾지 못했습니다. 서버 관리자에게 문의하세요.',
	command: '인증 후 원격 명령 실행에 실패했습니다. 계정의 셸과 실행 권한을 확인하세요.',
	jumpRequired: '경유 서버가 비밀번호를 요청했습니다. 목적지 계정과 구분해 입력하세요.',
	jumpDenied: '경유 서버 인증이 거절됐습니다. 경유 계정의 암호나 SSH 설정의 키를 확인하세요.',
	routeChanged: 'SSH 접속 경로가 바뀌어 비밀번호를 전송하지 않았습니다. 새 경로로 다시 연결하세요.',
	proxy: '경유 서버 연결에 실패했습니다. ProxyJump 또는 ProxyCommand 설정과 경유 서버 인증을 확인하세요.',
	dropped: '서버와의 연결이 끊겼습니다. 네트워크를 확인한 뒤 다시 연결하세요.',
	prompt: '비밀번호 요청이 선택한 계정과 일치하지 않아 전송하지 않았습니다. 경유 서버와 SSH 계정 설정을 확인하세요.',
	helper: 'SSH에 비밀번호를 전달하지 못했습니다. 인증 도우미 설치 상태를 확인하거나 키로 연결하세요.',
	unknown: 'SSH 연결에 실패했습니다. 계정과 인증 방법을 확인하세요.'
};

const stages = {
	opening: '기본 SSH 설정으로 폴더 조회 시작',
	config: 'SSH 설정 읽기', resolved: '접속 경로 확인', alias: '호스트 키 별칭 적용', start: 'OpenSSH 실행',
	proxy: '프록시 실행', tcp: 'TCP 연결 시작', handshake: 'SSH 프로토콜 확인', key: '서버 호스트 키 수신',
	trusted: '등록된 호스트 키와 일치', fingerprint: '서버 지문 확인 요청', methods: '서버 허용 방식',
	jumpPrompt: '경유 서버에서 비밀번호 요청', jumpPassword: '경유 서버에 비밀번호 전달',
	otherPrompt: '다른 계정의 비밀번호 요청 차단', password: '비밀번호 전달', passphrase: '개인키 암호 전달',
	authenticated: '인증 성공', command: '원격 명령 전송', ready: 'SSH 연결 성공', failed: '연결 중단',
	folder: '폴더 열기', workspace: '작업공간 열기', terminal: '터미널 연결', chat: '채팅 연결', extensions: '확장 호스트 연결'
};
const methods = {auto: '기본 SSH 설정', password: '비밀번호', key: '개인키', agent: 'SSH 에이전트'};
const allowed = {publickey: '공개키', password: '비밀번호', 'keyboard-interactive': '키보드 대화형'};
const outcomes = {
	auth: '기본 인증 실패', folder: '폴더 열기 실패',
	password: '비밀번호 인증 실패', publickey: '공개키 인증 필요', passphrase: '개인키 잠금 해제 실패',
	changed: '호스트 키 변경', missing: '키 확인 실패', agent: '에이전트 인증 실패', network: '네트워크 오류',
	busy: '이미 연결 중', cancelled: '취소됨', untrusted: '지문 확인', dns: '호스트 조회 실패',
	timeout: '시간 초과', refused: '연결 거부', forward: '포트 전달 실패', hostkey: '호스트 키 검증 실패',
	config: '설정 오류', negotiation: 'SSH 협상 실패', command: '원격 명령 실패', proxy: '경유 서버 연결 실패',
	jumpRequired: '경유 서버 인증 필요', jumpDenied: '경유 서버 인증 실패', routeChanged: '접속 경로 변경',
	dropped: '연결 끊김', prompt: '계정 불일치', helper: '비밀번호 전달 실패'
};
const failureText = code => Object.hasOwn(failures, code) ? failures[code] : failures.unknown;

// Build the display and clipboard text from the same allowlisted fields.
// Never copy raw service responses, SSH output or credential inputs.
function traceRow(attempt) {
	const {started, method, route, proxy, state, exit, events} = attempt;
	const aliases = Array.isArray(route) ? route.filter(alias => typeof alias === 'string' && /^[\w][\w.-]*$/.test(alias)) : [];
	if (proxy === true) aliases.unshift('프록시');
	const path = '경로  ' + (aliases.join(' → ') || '확인 중');
	const lines = [];
	let failedStep;
	for (const event of Array.isArray(events) ? events : []) {
		if (!event || !Object.hasOwn(stages, event.stage) || !Number.isSafeInteger(event.ms)) continue;
		let label = stages[event.stage];
		if (event.stage === 'methods' && typeof event.detail === 'string') {
			const names = event.detail.split(/,\s*/).filter(name => Object.hasOwn(allowed, name)).map(name => allowed[name]);
			if (names.length) label += ' · ' + names.join(', ');
		}
		if (event.detail === 'failed') {
			label += ' 실패';
			failedStep ??= label;
		}
		lines.push({label, time: event.ms + ' ms', failed: event.stage === 'failed' || event.detail === 'failed'});
	}
	const time = new Date(started).toTimeString().slice(0, 8);
	const title = time + ' · ' + (Object.hasOwn(methods, method) ? methods[method] : 'SSH');
	const result = state === 'pending' ? '연결 중' : state === 'ok' ? (failedStep || '연결 성공') :
		Object.hasOwn(outcomes, state) ? outcomes[state] : '연결 실패';
	const note = state === 'ok' || state === 'pending' ? '' : failureText(state);
	const code = Number.isInteger(exit) ? '종료 코드 ' + exit : '';
	const text = [title, result, path, ...lines.map(line => line.time + '  ' + line.label), note, code].filter(Boolean).join('\n');
	return {title, result, path, lines, note, code, text, pending: state === 'pending', failed: !!(failedStep || note)};
}

function add(parent, tag, text = '') {
	const node = document.createElement(tag);
	node.textContent = text;
	parent.append(node);
	return node;
}

function connectionTrace(box, request, showTrace, status) {
	const panel = add(box, 'details');
	panel.id = panel.className = 'sshTrace';
	panel.open = showTrace;
	const summary = add(panel, 'summary', '연결 기록');
	summary.autofocus = showTrace;
	const latest = add(summary, 'small');
	const tools = add(panel, 'div');
	tools.className = 'sshTraceTools';
	const count = add(tools, 'small', '최근 1시간');
	const refresh = add(tools, 'button', '새로고침');
	refresh.id = 'sshTraceRefresh';
	const copy = add(tools, 'button', '기록 복사');
	copy.id = 'sshTraceCopy';
	copy.disabled = true;
	const list = add(panel, 'div');
	list.className = 'sshTraceList';
	let clipboard = '', timer, current, connecting = false;
	function render(attempts) {
		const rows = attempts.slice(0, 4).filter(a => Number.isSafeInteger(a?.started)).map(traceRow);
		const first = rows[0];
		latest.textContent = first?.pending ? first.lines.at(-1)?.label || first.result : first?.result || '';
		latest.dataset.state = first?.failed ? 'error' : first?.pending || !first ? '' : 'ok';
		count.textContent = '최근 1시간 · ' + rows.length + '건';
		copy.disabled = !first;
		const text = rows.map(row => row.text).join('\n\n');
		if (text === clipboard && list.childElementCount) return;
		clipboard = text;
		copy.textContent = '기록 복사';
		const expanded = new Set([...list.querySelectorAll('details[open] summary')].map(node => node.textContent));
		list.replaceChildren();
		if (!first) add(list, 'p', '최근 1시간 동안 이 서버에 연결한 기록이 없습니다.');
		for (const row of rows) {
			const item = add(list, row === first ? 'article' : 'details');
			const header = add(item, row === first ? 'div' : 'summary', row.title);
			const badge = add(header, 'strong', row.result);
			badge.dataset.state = row.failed ? 'error' : row.pending ? '' : 'ok';
			if (row !== first) item.open = expanded.has(header.textContent);
			add(item, 'p', row.path);
			if (row.note && (row !== first || row.note !== status.textContent)) add(item, 'p', row.note).dataset.state = 'error';
			const timeline = add(item, 'ol');
			for (const line of row.lines) {
				const step = add(timeline, 'li', line.label);
				if (line.failed) step.dataset.state = 'error';
				add(step, 'small', line.time);
			}
			if (row.code) add(item, 'small', row.code);
		}
	}
	async function load() {
		clearTimeout(timer);
		current?.abort();
		current = new AbortController();
		const {signal} = current;
		try {
			const data = await request('sshTrace', {}, signal);
			if (!signal.aborted && box.open) render(Array.isArray(data?.attempts) ? data.attempts : []);
		} catch {
			if (!signal.aborted) count.textContent = '기록 조회 실패';
		} finally {
			if (!signal.aborted && connecting && box.open) {
				clearTimeout(timer);
				timer = setTimeout(load, 400);
			}
		}
	}
	refresh.onclick = load;
	copy.onclick = async () => {
		try {
			await navigator.clipboard.writeText(clipboard);
			copy.textContent = '복사됨';
		} catch {
			copy.textContent = '복사 실패';
		}
	};
	return {
		load,
		start() { connecting = true; timer = setTimeout(load, 400); },
		failed() { connecting = false; panel.open = true; load(); },
		close() { connecting = false; clearTimeout(timer); current?.abort(); }
	};
}

export async function sshLogin(host, {request, showTrace = false}) {
	if (document.getElementById('decision')) return false;
	const box = document.createElement('dialog');
	box.id = 'decision';
	box.className = 'sshLogin';
	box.lang = 'ko';
	box.setAttribute('aria-labelledby', 'decisionTitle sshHost');
	const controller = new AbortController();
	function field(parent, name, title, type = 'text') {
		const label = add(parent, 'label', title);
		const input = add(label, 'input');
		input.name = name;
		input.type = type;
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.autocapitalize = 'off';
		return input;
	}
	add(box, 'h2', 'SSH 연결').id = 'decisionTitle';
	add(box, 'code', host).id = 'sshHost';
	const settings = add(box, 'fieldset');
	const jumpPanel = add(settings, 'section');
	jumpPanel.hidden = true;
	const jumpPassword = field(jumpPanel, 'jumpPassword', '경유 서버 비밀번호', 'password');
	let jumpRef;
	const methods = add(settings, 'div');
	methods.setAttribute('role', 'group');
	methods.setAttribute('aria-label', '인증 방법');
	const panels = {};
	for (const [name, title] of Object.entries({password: '비밀번호', key: '개인키', agent: '공개키 · 에이전트'})) {
		const button = add(methods, 'button', title);
		button.dataset.method = name;
		button.onclick = () => choose(name);
		panels[name] = add(settings, 'section');
	}
	const password = field(panels.password, 'password', '계정 비밀번호', 'password');
	password.autofocus = !showTrace;
	const path = add(panels.key, 'div');
	const identity = field(path, 'identity', '개인키 파일 경로');
	identity.placeholder = '~/.ssh/id_ed25519';
	const pick = add(path, 'button', '찾아보기…');
	const passphrase = field(panels.key, 'passphrase', '개인키 암호 (선택)', 'password');
	add(panels.key, 'p', '.pub 파일을 선택하면 같은 폴더에서 짝이 맞는 개인키를 찾습니다.');
	const publicKey = field(panels.agent, 'publicKey', '공개키 한 줄 (선택)');
	publicKey.placeholder = 'ssh-ed25519 AAAA…';
	add(panels.agent, 'p', '공개키(.pub)만으로는 로그인할 수 없습니다. SSH 에이전트에 등록한 개인키로 서명합니다.');
	add(settings, 'p', '로그인 정보는 메모리에만 최대 8시간 보관합니다.');

	const verify = add(box, 'section');
	verify.hidden = true;
	add(verify, 'p', '이 서버의 호스트 키를 확인해야 합니다. 아래 지문을 서버 관리자가 알려 준 지문과 비교하세요.').id = 'sshVerify';
	const fingerprint = add(verify, 'code');
	fingerprint.id = 'sshFingerprint';
	const trust = field(verify, 'trust', '지문을 확인했으며 이 서버를 신뢰합니다.', 'checkbox');
	trust.setAttribute('aria-describedby', 'sshVerify sshFingerprint');
	trust.parentElement.prepend(trust);
	const status = add(box, 'p');
	status.setAttribute('role', 'status');
	const trace = connectionTrace(box, request, showTrace, status);
	const footer = add(box, 'footer');
	const cancel = add(footer, 'button', '취소');
	const connect = add(footer, 'button', '연결');
	connect.id = 'decisionAccept';
	let method;
	function choose(name) {
		method = name;
		connect.textContent = '연결';
		for (const button of methods.children) {
			const selected = button.dataset.method === name;
			button.setAttribute('aria-pressed', String(selected));
			panels[button.dataset.method].hidden = !selected;
		}
		status.textContent = '';
		update();
		panels[name].querySelector('input').focus();
	}
	function update() {
		connect.disabled = settings.disabled || (!jumpPanel.hidden && !jumpPassword.value) || (!verify.hidden ? !trust.checked :
			method === 'password' ? !password.value : method === 'key' && !identity.value.trim());
	}
	function error(message, input) {
		status.dataset.state = 'error';
		status.textContent = message;
		input.focus();
		input.select();
	}
	async function send(op, args) {
		settings.disabled = true;
		trust.disabled = true;
		update();
		status.dataset.state = 'pending';
		status.textContent = op === 'sshPickKey' ? '파일 선택 중…' : '연결 중…';
		try {
			return await request(op, args, controller.signal);
		} catch {
			return {ok: false, code: 'network'};
		} finally {
			settings.disabled = trust.disabled = false;
			status.textContent = '';
			update();
		}
	}
	pick.onclick = async () => {
		const result = await send('sshPickKey', {});
		if (!box.open) return;
		if (typeof result?.identity !== 'string') return error('파일을 선택할 수 없습니다. 경로를 직접 입력하세요.', identity);
		if (result.identity) identity.value = result.identity;
		update();
		(result.identity ? passphrase : identity).focus();
	};
	connect.onclick = async () => {
		const keyField = method === 'agent' ? publicKey : identity;
		if (method !== 'password' && /-----BEGIN [^-]*PRIVATE KEY-----/i.test(keyField.value)) {
			keyField.value = '';
			update();
			return error('개인키 내용은 붙여넣을 수 없습니다. 개인키 탭에서 파일을 선택하세요.', keyField);
		}
		const args = method === 'password' ? {method, password: password.value} :
			method === 'key' ? {method, identity: identity.value.trim(), passphrase: passphrase.value} :
			{method, publicKey: publicKey.value.trim()};
		if (!jumpPanel.hidden) Object.assign(args, {jumpRef, jumpPassword: jumpPassword.value});
		if (!verify.hidden && trust.checked) args.trust = fingerprint.textContent;
		trace.start();
		const result = await send('sshLogin', args);
		if (!box.open) return;
		if (result?.ok === true) return box.close('connected');
		trace.failed();
		const confirm = result?.code === 'untrusted' && typeof result.fingerprint === 'string' && !!result.fingerprint.trim();
		settings.hidden = confirm;
		verify.hidden = !confirm;
		fingerprint.textContent = confirm ? result.fingerprint : '';
		trust.checked = false;
		connect.textContent = confirm ? '신뢰하고 연결' : '다시 연결';
		const gateway = ['jumpRequired', 'jumpDenied'].includes(result?.code) && /^[a-f0-9]{64}$/.test(result.jumpRef);
		if (gateway || result?.code === 'routeChanged') {
			jumpPanel.hidden = !gateway;
			jumpPassword.value = '';
			jumpRef = gateway ? result.jumpRef : undefined;
			const name = /^[\w][\w-]{0,63}$/.test(result.jumpName || '') ? ' · ' + result.jumpName : '';
			jumpPassword.parentElement.firstChild.textContent = '경유 서버 비밀번호' + name;
			password.parentElement.firstChild.textContent = gateway ? '목적지 비밀번호 · ' + host : '계정 비밀번호';
		}
		update();
		if (confirm) return trust.focus();
		if (gateway) return error(failureText(result.code), jumpPassword);
		const input = method === 'password' ? password : method === 'agent' ? publicKey :
			result?.code === 'passphrase' ? passphrase : identity;
		error(failureText(result?.code), input);
	};
	choose('password');
	box.oninput = update;
	cancel.onclick = () => box.close();
	document.body.append(box);
	return new Promise(resolve => {
		box.onclose = () => {
			trace.close();
			if (box.returnValue !== 'connected') controller.abort();
			jumpPassword.value = password.value = passphrase.value = identity.value = publicKey.value = '';
			box.remove();
			resolve(box.returnValue === 'connected');
		};
		box.showModal();
		trace.load();
	});
}
