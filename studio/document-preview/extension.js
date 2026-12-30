const vscode = require('vscode');

exports.activate = context => {
	const maxBytes = 16 * 1024 * 1024;
	const provider = {
		openCustomDocument(uri) {
			return { uri, dispose() {} };
		},
		resolveCustomEditor({uri}, panel, token) {
			const view = panel.webview;
			view.options = {enableScripts:true, localResourceRoots:[]};
			const name = uri.path.split('/').pop();
			let closed = false;
			// The only message accepted is a request for this editor's own document.
			// No webview-supplied path, command, URI or file contents are accepted.
			const listener = view.onDidReceiveMessage(async msg => {
				if (msg !== 'ready' || closed || token.isCancellationRequested) return;
				try {
					if ((await vscode.workspace.fs.stat(uri)).size > maxBytes)
						return view.postMessage({error:'16 MiB 이하의 문서만 미리 볼 수 있습니다.'});
					const bytes = await vscode.workspace.fs.readFile(uri);
					if (closed || token.isCancellationRequested) return;
					await view.postMessage(bytes.byteLength > maxBytes
						? {error:'16 MiB 이하의 문서만 미리 볼 수 있습니다.'}
						: {name, bytes});
				} catch {
					if (!closed) await view.postMessage({error:'문서를 읽을 수 없습니다. 파일 경로와 작업 폴더의 연결을 확인하세요.'});
				}
			});
			panel.onDidDispose(() => { closed = true; listener.dispose(); });
			const nonce = crypto.randomUUID().replaceAll('-', '');
			// The script and stylesheet are static extension code. Document data is
			// transferred separately and only inserted as text, never HTML.
			view.html = `<!doctype html><html lang="ko"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<style nonce="${nonce}">
:root {color-scheme: light dark}
body {margin:0; padding:0; background:var(--vscode-editor-background); color:var(--vscode-editor-foreground); font-family:var(--vscode-font-family)}
header {position:sticky;top:0;display:flex;gap:10px;align-items:center;padding:11px 18px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background)}
strong {font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
small {color:var(--vscode-descriptionForeground);font-size:12px}
header small {flex:none;margin-left:auto}
b {font-size:11px;letter-spacing:.3px;border-radius:4px;padding:3px 6px;color:var(--vscode-textLink-foreground);background:var(--vscode-textCodeBlock-background)}
main {max-width:860px; margin:auto; padding:clamp(14px,5vw,48px); font-size:15px; line-height:1.78; overflow-wrap:anywhere}
section+section {border-top:1px solid var(--vscode-panel-border);margin-top:30px;padding-top:30px}
h1,h2,h3 {line-height:1.4; font-weight:600;margin:1.25em 0 .65em}
h1 {font-size:1.55em} h2 {font-size:1.3em} h3 {font-size:1.1em}
section>:first-child {margin-top:0}
p {white-space:pre-wrap;margin:.55em 0}
div {overflow:auto;margin:1em 0}
table {border-collapse:collapse; width:100%;font-size:.94em}
td {min-width:48px;border:1px solid var(--vscode-panel-border);padding:5px 10px;white-space:pre-wrap;vertical-align:top}
tr:first-child {background:var(--vscode-textCodeBlock-background)}
aside {padding:0 18px 16px;text-align:center}
</style></head><body><header><b>문서</b><strong>미리 보기</strong><small>읽기 전용</small></header>
<main aria-live="polite">문서를 읽고 있습니다…</main><aside><small>본문과 표를 표시합니다. 그림, 수식, 원본 서식은 생략될 수 있습니다.</small></aside>
<script nonce="${nonce}">(${reader.toString()})();</script></body></html>`;
		}
	};
	context.subscriptions.push(vscode.window.registerCustomEditorProvider('agentcode.documentPreview',provider,
		{supportsMultipleEditorsPerDocument:true,webviewOptions:{enableFindWidget:true}}));
};

function reader() {
	const host = acquireVsCodeApi();
	const main = document.querySelector('main');
	const invalid = '형식이 맞지 않거나 문서가 손상되었습니다. 암호화된 문서는 미리 볼 수 없습니다.';
	const limit = '문서가 미리 보기 한도를 초과했습니다. 원본 앱에서 열어 주세요.';
	function check(ok, message=invalid) { if (!ok) throw new Error(message); }
	// Read only named XML parts. Nothing is extracted to disk, and relationships
	// never initiate a network request. Bound both advertised and inflated sizes.
	function archive(bytes) {
		const buf = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
		const u16 = pos => buf.getUint16(pos,true);
		const u32 = pos => buf.getUint32(pos,true);
		const decode = new TextDecoder('utf-8',{fatal:true});
		let end=bytes.length-22;
		while (end>=Math.max(0,bytes.length-65557) && u32(end)!==0x06054b50) end--;
		check(end>=0 && u32(end)===0x06054b50 && !u16(end+4) && !u16(end+6));
		const count=u16(end+10), entries=new Map();
		let at=u32(end+16), budget=24*1024*1024;
		check(count<=4096,limit);
		for (let i=0;i<count;i++) {
			check(at+46<=end && u32(at)===0x02014b50);
			const len=u16(at+28);
			const name=decode.decode(bytes.subarray(at+46,at+46+len));
			check(!entries.has(name));
			entries.set(name,at);
			at+=46+len+u16(at+30)+u16(at+32);
		}
		async function xml(name) {
			const entry=entries.get(name);
			check(entry!==undefined && !(u16(entry+8)&1));
			const method=u16(entry+10), local=u32(entry+42), compressed=u32(entry+20), size=u32(entry+24);
			check(local+30<=bytes.length && u32(local)===0x04034b50 && (method===0||method===8));
			const offset=local+30+u16(local+26)+u16(local+28);
			check(offset+compressed<=bytes.length);
			check(size<=Math.min(8*1024*1024,budget),limit);
			budget-=size;
			let data=bytes.subarray(offset,offset+compressed);
			if (method===8) {
				const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
				data=new Uint8Array(size);
				let n=0;
				try {
					while (true) {
						const part=await stream.read();
						if (part.done) break;
						check(n+part.value.length<=size,limit);
						data.set(part.value,n);
						n+=part.value.length;
					}
					check(n===size);
				} finally { await stream.cancel(); }
			}
			check(data.byteLength===size);
			const text=decode.decode(data);
			check(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text));
			const doc=new DOMParser().parseFromString(text,'application/xml');
			check(!doc.querySelector('parsererror'));
			check(doc.getElementsByTagName('*').length<=180000,limit);
			return doc;
		}
		const parts=pattern=>[...entries.keys()].filter(name=>pattern.test(name)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
		return {entries,xml,parts};
	}
	const descendants=(root,tag)=>root.getElementsByTagNameNS('*',tag);
	const field=(node,name)=>node.getAttribute(name)||node.getAttribute('w:'+name);
	function plain(node) {
		const parts=[];
		for (const child of descendants(node,'*')) {
			if (child.localName==='t') parts.push(child.textContent);
			else if (['tab','br','lineBreak','cr'].includes(child.localName)) parts.push(child.localName==='tab'?'\t':'\n');
		}
		return parts.join('');
	}
	let nodes=0,chars=0;
	function add(parent,tag,text='') {
		chars+=text.length;
		check(++nodes<35000 && chars<1800000,limit);
		const element=document.createElement(tag);
		element.textContent=text;
		parent.append(element);
		return element;
	}
	function table(parent,source) {
		const table=add(add(parent,'div'),'table');
		for (const tr of source.children) {
			if (tr.localName!=='tr') continue;
			const row=add(table,'tr');
			for (const c of tr.children) {
				if (c.localName!=='tc') continue;
				const cell=add(row,'td',plain(c));
				const span=descendants(c,'cellSpan')[0], grid=descendants(c,'gridSpan')[0];
				const columns=span?.getAttribute('colSpan') || (grid && field(grid,'val'));
				if (+columns>1 && +columns<=100) cell.colSpan=+columns;
				if (+span?.getAttribute('rowSpan')>1 && +span.getAttribute('rowSpan')<=100) cell.rowSpan=+span.getAttribute('rowSpan');
			}
		}
	}
	function body(parent,doc) {
		const walk=(item,depth)=>{
			check(depth<100,limit);
			if (item.localName==='tbl') return table(parent,item);
			if (item.localName==='p') {
				const style=descendants(item,'pStyle')[0];
				const level=style && /^(?:heading|제목)\s*([123])$/i.exec(field(style,'val'))?.[1];
				// HWPX may keep tables inside a run of an enclosing paragraph.
				// Flush text around those tables without rendering cells twice.
				const parts=[];
				function flush() {
					const text=parts.join('');
					if (text.trim()) add(parent,level?'h'+level:'p',text);
					parts.length=0;
				}
				function inline(child,depth) {
					check(depth<100,limit);
					if (child.localName==='tbl') { flush();table(parent,child); }
					else if (child.localName==='t') parts.push(child.textContent);
					else if (child.localName==='tab') parts.push('\t');
					else if (['br','lineBreak','cr'].includes(child.localName)) parts.push('\n');
					else for (const sub of child.children) inline(sub,depth+1);
				}
				inline(item,depth);
				flush();
			} else for (const child of item.children) walk(child,depth+1);
		};
		walk(doc.documentElement,0);
	}
	async function workbook(parent,zip) {
		const sheets=zip.parts(/^xl\/worksheets\/sheet\d+\.xml$/);
		check(sheets.length>0);
		const strings=zip.entries.has('xl/sharedStrings.xml')?
			[...descendants(await zip.xml('xl/sharedStrings.xml'),'si')].map(plain):[];
		const labels=new Map();
		if (zip.entries.has('xl/workbook.xml')&&zip.entries.has('xl/_rels/workbook.xml.rels')) {
			const book=await zip.xml('xl/workbook.xml'),refs=await zip.xml('xl/_rels/workbook.xml.rels');
			const targets=new Map([...descendants(refs,'Relationship')].map(r=>[r.getAttribute('Id'),r.getAttribute('Target')]));
			for (const sheet of descendants(book,'sheet')) {
				const target=targets.get(sheet.getAttribute('r:id'));
				if (target) labels.set(target.startsWith('/')?target.slice(1):'xl/'+target,sheet.getAttribute('name'));
			}
		}
		for (const file of sheets) {
			const section=add(parent,'section');
			add(section,'h2',labels.get(file)||file.split('/').pop().slice(0,-4));
			const table=add(add(section,'div'),'table');
			const doc=await zip.xml(file);
			for (const row of descendants(doc,'row')) {
				const tr=add(table,'tr');
				let last=0;
				for (const c of row.children) {
					if (c.localName!=='c') continue;
					const letters=/^[A-Z]+/.exec(c.getAttribute('r'))?.[0];
					const column=letters?[...letters].reduce((n,x)=>n*26+x.charCodeAt(0)-64,0):last+1;
					check(column<=512,limit);
					if (column>last+1) add(tr,'td').colSpan=column-last-1;
					last=column;
					const type=c.getAttribute('t'),v=descendants(c,'v')[0]?.textContent;
					const text=type==='s'?(strings[Number(v)]||''):type==='inlineStr'?plain(c):v||'';
					add(tr,'td',text);
				}
			}
		}
	}
	window.addEventListener('message',async ({data})=>{
		try {
			check(!data.error,data.error);
			const ext=data.name.split('.').pop().toLowerCase();
			document.querySelector('header b').textContent=ext.toUpperCase();
			document.querySelector('header strong').textContent=data.name;
			const zip=archive(new Uint8Array(data.bytes));
			const content=document.createDocumentFragment();
			if (ext==='xlsx') await workbook(content,zip);
			else {
				const files=ext==='docx'?['word/document.xml']:zip.parts(ext==='hwpx'?/^Contents\/section\d+\.xml$/:/^ppt\/slides\/slide\d+\.xml$/);
				check(files.length>0);
				for (const [i,file] of files.entries()) {
					const section=add(content,'section');
					if (ext==='pptx') add(section,'small','슬라이드 '+(i+1));
					body(section,await zip.xml(file));
				}
			}
			check(content.querySelector('p,td,h1,h2,h3'),'이 문서에 미리 볼 본문이나 표가 없습니다.');
			main.replaceChildren(content);
		} catch (e) {
			main.textContent=limit===e.message||data.error||e.message==='이 문서에 미리 볼 본문이나 표가 없습니다.'?e.message:invalid;
			main.setAttribute('role','alert');
		}
	},{once:true});
	host.postMessage('ready');
}
