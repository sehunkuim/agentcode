import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import test from 'node:test';
import {WebSocket, WebSocketServer} from 'ws';
import http from 'node:http';
import {browserForward,attachPorts} from './ports.mjs';

// A local child binds the requested listener exactly as ssh -L would, without
// inspecting user SSH settings or opening a connection to a remote host.
const fake = `
	const net = require('node:net');
	const [mode, local, marker] = process.argv.slice(1);
	process.stdin.on('end', () => process.exit(0)).resume();
	if (mode === 'denied') {
		process.stderr.write('Permission denied (test-secret)\\n', () => process.exit(255));
	} else if (mode !== 'stall') {
		net.createServer(socket => socket.end('forwarded')).listen(+local, '127.0.0.1', () => {
			process.stdout.write('banner\\n' + marker.slice(0, 4));
			setImmediate(() => process.stdout.write(marker.slice(4) + '\\r\\n'));
		});
	}
`;

async function fixture(t, timeout = 3500) {
	const children = [];
	const calls = [];
	const service = new WebSocketServer({host:'127.0.0.1', port:0});
	service.on('connection', ws => attachPorts(ws, {
		timeout,
		allowed: host => ['ok', 'denied', 'stall'].includes(host),
		launch(host, args, options) {
			calls.push({host, args});
			const forward = args[args.indexOf('-L') + 1];
			const marker = args.at(-1).match(/^echo ([\w-]+);/)[1];
			const child = spawn(process.execPath, ['-e', fake, host, forward.split(':')[1], marker], options);
			children.push(child);
			return child;
		}
	}));
	await once(service, 'listening');
	const client = new WebSocket('ws://127.0.0.1:' + service.address().port + '/ports');
	t.after(() => {
		client.terminate();
		service.close();
		for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
	});
	await once(client, 'open');
	const receive = async () => JSON.parse((await once(client, 'message', {signal:AbortSignal.timeout(6000)}))[0]);
	const request = (fields = {}) => {
		const reply = receive();
		client.send(JSON.stringify({id:'a', op:'forward', host:'ok', port:8080, ...fields}));
		return reply;
	};
	return {client, request, receive, children, calls};
}

async function occupied(t) {
	const server = net.createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(() => server.close());
	return server.address().port;
}

test('only known aliases and integer ports may launch SSH', async t => {
	const {request, calls} = await fixture(t);
	for (const host of ['Local', 'unknown', '-oProxyCommand', 'ok ok', ['ok']])
		assert.ok((await request({host})).error);
	for (const port of [0, -1, 65536, 2.5, '80', null]) {
		assert.ok((await request({port})).error);
		assert.ok((await request({localPort:port})).error);
	}
	assert.equal(calls.length, 0);
});

test('uses loopback, falls back only for implicit conflicts, closes on request', async t => {
	const port = await occupied(t);
	const {request, calls, children} = await fixture(t);
	assert.ok((await request({localPort:port})).error);
	assert.equal(calls.length, 0);
	const {localPort} = await request({port});
	assert.ok(localPort > 0 && localPort !== port);
	const {args} = calls[0];
	assert.ok(args.includes('StrictHostKeyChecking=yes'));
	assert.ok(args.includes('ExitOnForwardFailure=yes'));
	assert.equal(args[args.indexOf('-L') + 1], '127.0.0.1:' + localPort + ':127.0.0.1:' + port);
	const socket = net.connect(localPort, '127.0.0.1');
	assert.equal(String((await once(socket, 'data'))[0]), 'forwarded');
	socket.destroy();
	assert.ok((await request({port})).error);
	const exited = once(children[0], 'exit');
	assert.deepEqual(await request({op:'close'}), {id:'a', closed:true});
	await exited;
});

test('prefers the requested port, reports unexpected exit, cleans up on disconnect', async t => {
	const probe = net.createServer().listen(0, '127.0.0.1');
	await once(probe, 'listening');
	const port = probe.address().port;
	await new Promise(resolve => probe.close(resolve));
	const {client, request, receive, children} = await fixture(t);
	assert.deepEqual(await request({port}), {id:'a', localPort:port});
	const termination = receive();
	children[0].kill();
	assert.ok((await termination).error);
	assert.deepEqual(await request({id:2, localPort:port}), {id:2, localPort:port});
	assert.notEqual((await request({id:3, port})).localPort, port);
	const ended = children.slice(1).map(child => once(child, 'exit', {signal:AbortSignal.timeout(3000)}));
	client.terminate();
	await Promise.all(ended);
});

test('authentication failures never disclose raw stderr', async t => {
	const {request} = await fixture(t);
	const {error} = await request({host:'denied'});
	assert.match(error, /인증/);
	assert.doesNotMatch(error, /test-secret/);
});

test('timed-out login is stopped', async t => {
	const {request, children} = await fixture(t, 300);
	assert.match((await request({host:'stall'})).error, /초과/);
	assert.ok(children[0].killed);
});

test('HTTP collision preserves the original loopback authority, paths, redirects and WS', async t => {
	const backend=http.createServer((req,res)=>{
		if(req.headers.host!=='127.0.0.1:1211')return res.writeHead(403).end();
		if(req.url==='/go')return res.writeHead(302,{location:'http://localhost:1211/page?ok=1'}).end();
		res.end(req.url);
	});
	const sockets=new WebSocketServer({server:backend});
	sockets.on('connection',(ws,req)=>ws.send(req.headers.host));
	backend.listen(0,'127.0.0.1');
	await once(backend,'listening');
	const local=backend.address().port;
	const web=await browserForward(local,1211);
	t.after(()=>{web.close();sockets.close();backend.close();});
	assert.equal((await fetch('http://127.0.0.1:'+local+'/')).status,403);
	const url='http://127.0.0.1:'+web.port;
	const response=await fetch(url+'/go');
	assert.equal(response.url,url+'/page?ok=1');
	assert.equal(await response.text(),'/page?ok=1');
	const status=await new Promise((resolve,reject)=>http.get(url,{headers:{host:'other.invalid'}},r=>{
		r.resume();resolve(r.statusCode);
	}).on('error',reject));
	assert.equal(status,403);
	const ws=new WebSocket('ws://127.0.0.1:'+web.port+'/stream');
	assert.equal(String((await once(ws,'message'))[0]),'127.0.0.1:1211');
	const closed=once(ws,'close');
	web.close();
	await closed;
});

test('browser companion closes with its tunnel, raw clients keep TCP forwarding', async t => {
	const {request}=await fixture(t);
	const port=await occupied(t);
	const {localPort,webPort}=await request({port,browser:true});
	assert.ok(webPort&&localPort!==webPort);
	const socket=net.connect(localPort,'127.0.0.1');
	assert.equal(String((await once(socket,'data'))[0]),'forwarded');
	socket.destroy();
	await request({op:'close'});
	await assert.rejects(fetch('http://127.0.0.1:'+webPort+'/'));
});
