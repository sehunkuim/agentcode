// Presentation only. Shell text is never evaluated or passed to the terminal.
const base = path => path?.replaceAll('\\','/').replace(/\/$/,'').split('/').pop();
const words = text => (text.match(/(?:[^\s"'\\]|\\.|"(?:\\.|[^"\\])*"|'[^']*')+/g)||[])
	.map(word=>word.replace(/^(['"])([\s\S]*)\1$/,'$2').replaceAll('\\ ',' '));
const shorten = value => String(value||'').split('\n')[0].slice(0,100);
function readRange(a){
	const number=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):0;
	const offset=a.offset??a.input?.offset;
	const count=number(a.numLines??a.lineCount??a.limit??a.input?.limit);
	const start=number(a.start??a.startLine??a.start_line??a.StartLine??offset)||((count||offset===0)?1:0);
	const end=number(a.end??a.endLine??a.end_line??a.EndLine)||(start&&count?start+count-1:0);
	return start?{start,...(end>=start?{end}:{})}:{};
}
// Only a single, unfiltered file read has a one-to-one mapping between
// stdout lines and source lines. Never use a cropped preview as the file size.
function readOutput(step,a){
	if(step.kind!=='read'||!step.path||a.status!=='completed'||a.exit||step.remoteHost)return;
	const raw=step.raw||a.command||'';
	if(!/^(?:\S*\/)?(?:cat|head|tail|sed|get-content)\s/i.test(raw)||/[|><;\n]/.test(raw))return;
	if(!step.start&&!/^(?:\S*\/)?(?:cat|Get-Content)\s+(?:--\s+)?(?:"[^"]+"|'[^']+'|[^\s-]\S*)$/i.test(raw))return;
	if(/^sed\s/.test(raw)&&!/\s-n\b/.test(raw))return;
	const out=a.output;
	if(typeof out==='string'&&(/(?:output truncated|tokens truncated|lines omitted)/i.test(out)||!a.outputLines&&out.includes('\n…\n')))return;
	const lines=a.outputLines??(typeof out==='string'&&out.length>0&&out.length<3200?
		(out.match(/\n/g)||[]).length+(out.endsWith('\n')?0:1):0);
	if(!Number.isSafeInteger(lines)||lines<=0)return;
	step.start||=1;
	step.end=Math.min(step.end||Infinity,step.start+lines-1);
}
function shell(command, event){
	let line=command.trim();
	const wrapper=line.match(/^(?:\S*\/)?(?:bash|sh|zsh|dash)\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/i);
	if(wrapper)line=wrapper[2].trim();
	let cwd=event.cwd;
	// A loop often contains && inside its body. Don't treat the whole
	// script up to that operator as a directory and display only the tail.
	const loop=line.match(/(?:^|[;\n]\s*)(?:for|while|until)\b[\s\S]*?\btmux\s+has(?:-session)?\s+-t\s+['"]?([A-Za-z0-9_.:-]+)(?=['"\s;&|]|$)/);
	if(loop)return {kind:'run',target:event.description||'tmux · '+loop[1]+' 세션 확인'};
	const cd=line.match(/^cd\s+(?:--\s+)?([^;&|\n]+?)\s+&&\s+([\s\S]+)$/);
	if(cd){
		const dir=words(cd[1])[0];
		if(!dir)return {kind:'run',target:shorten(line)};
		cwd=dir.startsWith('/')?dir:[cwd,dir].filter(Boolean).join('/');
		line=cd[2];
	}
	const run={kind:'run',target:event.description||shorten(line)};
	const [exe,...args]=words(line);
	const cmd=base(exe)?.toLowerCase();
	if(!cmd)return run;
	const plain=args.filter(a=>!a.startsWith('-'));
	const file=(path,start,end)=>({kind:'read',path,cwd,start,end});
	const patch=line.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m);
	if(cmd==='apply_patch'&&patch)return {kind:'edit',path:patch[1],cwd};
	const slice=line.match(/^tail\s+-n\s*\+(\d+)\s+(.+?)\s*\|\s*head\s+-(?:n\s*)?(\d+)$/);
	if(slice&&words(slice[2]).length===1&&+slice[1]&&+slice[3])return file(words(slice[2])[0],+slice[1],+slice[1]+Number(slice[3])-1);
	const ps=line.match(/^Get-Content\s+(?:(?:-Path|-LiteralPath)\s+)?("[^"]+"|'[^']+'|[^\s|]+)\s*(?:\|\s*Select-Object\s+(?:-Skip\s+(\d+)\s+)?-First|-(?:First|TotalCount|Head))\s+(\d+)$/i);
	if(ps&&+ps[3])return file(words(ps[1])[0],Number(ps[2]||0)+1,Number(ps[2]||0)+Number(ps[3]));
	const awk=line.match(/^awk\s+['"]\s*(?:N|FN)R\s*>=\s*(\d+)\s*&&\s*(?:N|FN)R\s*<=\s*(\d+)\s*['"]\s+(.+)$/);
	if(awk&&words(awk[3]).length===1)return file(words(awk[3])[0],+awk[1],+awk[2]);
	if(/&&|\|\||[;\n]|\$\(/.test(line))return run;
	const numbered=line.match(/^(?:nl(?: -ba)?|cat(?: -n)?)\s+("[^"]+"|'[^']+'|[^\s|]+)\s*\|\s*sed -n ['"]?(\d+),(\d+)p['"]?$/);
	if(numbered)return file(words(numbered[1])[0],Number(numbered[2]),Number(numbered[3]));
	if(/[\x22'][^\x22']*>[^\x22']*[\x22']/.test(line))return run;
	const redirect=line.match(/(?:^|[^2])>>?\s*("[^"]+"|'[^']+'|[^\s&>]+)$/);
	if(redirect){
		const path=words(redirect[1])[0];
		if(path&&!path.startsWith('/dev/'))return {kind:'edit',path,cwd};
	}
	if(/[>|]/.test(line))return run;
	if(cmd==='sed'&&args.some(a=>/^-[a-z]*i|^--in-place/.test(a)))return {kind:'edit',path:plain.at(-1),cwd};
	if(cmd==='sed'&&plain.length===2){
		const range=plain[0].match(/^(\d+)(?:,(\d+))?p$/);
		if(range)return file(plain[1],Number(range[1]),Number(range[2]||range[1]));
	}
	if(['cat','bat','less','more','nl','head','tail','get-content'].includes(cmd)&&plain.length){
		const path=plain.at(-1);
		if(!/^\d+$/.test(path)){
			const from=cmd==='tail'&&line.match(/\s(?:-n\s*|--lines=)\+(\d+)\b/);
			if(from)return file(path,+from[1]);
			const count=cmd==='head'&&!args.some(x=>/^(?:-c|--bytes|--lines=-|-n-)/.test(x))?Number(line.match(/\s(?:-(?:n\s*)?|--lines=)(\d+)\b/)?.[1]||10):0;
			return file(path,count?1:undefined,count||undefined);
		}
	}
	if(['ls','dir','tree','get-childitem'].includes(cmd)||cmd==='rg'&&args.includes('--files'))
		return {kind:'list',path:plain[0]||cwd||'.',cwd};
	if(['rg','grep','egrep','ag','find','fd','select-string'].includes(cmd)){
		const query=cmd==='find'?plain.at(-1):plain[0];
		return {kind:'search',target:query||line};
	}
	if(cmd==='tee'&&plain[0])return {kind:'edit',path:plain[0],cwd};
	if(['pytest','jest','vitest','mocha'].includes(cmd)||/^(?:python(?:3(?:\.\d+)?)? -m (?:pytest|unittest)|(?:npm|pnpm|yarn|cargo|go|bun) (?:run )?test)\b/.test(line))
		return {kind:'test',target:shorten(line)};
	return run;
}
export function describe(a) {
	const name=a.type||a.label;
	if(name==='schedule'||a.label==='schedule'){
		const seconds=a.durationSeconds;
		return {kind:'schedule',target:seconds?(seconds%60?seconds+'초':seconds/60+'분')+' 뒤 다시 확인':'예약된 작업'};
	}
	const path=a.file_path||a.notebook_path||a.path;
	if(name==='Read')return {kind:'read',path,cwd:a.cwd,...readRange(a)};
	if(['Write','Edit','MultiEdit','NotebookEdit','fileChange'].includes(name))
		return {kind:'edit',path:path||a.files?.[0],cwd:a.cwd,...readRange(a),more:(a.files?.length||0)-1};
	if(['Glob','Grep','webSearch','WebSearch'].includes(name))return {kind:'search',target:a.pattern||(!path&&a.label),path,cwd:a.cwd};
	if(name==='LS')return {kind:'list',path,cwd:a.cwd};
	if(!a.command&&/^(run_command|run command)$/.test(a.label||name))return {kind:'run'};
	if(/^(read|view)[_ ]file(?:_range)?$/i.test(name))return {kind:'read',path,cwd:a.cwd,...readRange(a)};
	if(/^(write to file|replace file content|multi replace file content|edit file)$/.test(name))return {kind:'edit',path,...readRange(a)};
	if(a.command||name==='commandExecution'||name==='Bash'||name==='PowerShell'){
		const result=shell(a.command||(name==='commandExecution'?a.label:'')||'',a);
		const first=a.actions?.[0];
		if(first?.type==='read'&&a.actions.length===1&&first.path&&result.kind==='read')result.path=first.path;
		if(!result.target&&!result.path)result.target=a.description||'command';
		return result;
	}
	return {kind:'tool',target:a.label||name};
}
// Tokenize the display string, including adjacent quote fragments emitted by
// Codex for bash -lc. Do not expand variables, substitutions or shell code.
function tokens(source,allowCutoff=false){
	const result=[];
	let quote='',start=-1,value='';
	function flush(end){
		if(start>=0)result.push({value,start,end});
		start=-1;value='';
	}
	for(let i=0;i<source.length;i++){
		const c=source[i];
		if(!quote&&(/[\s]/.test(c)||';&|()<>'.includes(c))){
			flush(i);
			if(c==='\n'||!(/\s/.test(c))){
				const op=['&&','||','>>','<<'].includes(source.slice(i,i+2))?source.slice(i,i+2):c;
				result.push({op,start:i,end:i+op.length});
				i+=op.length-1;
			}
			continue;
		}
		if(start<0)start=i;
		if(c===quote){quote='';continue;}
		if(!quote&&(c==="'"||c==='"')){quote=c;continue;}
		if(c==='\\'&&quote!=="'"&&i+1<source.length){
			const next=source[i+1];
			if(!quote||'\\"$`\n'.includes(next)){
				if(next!=='\n')value+=next;
				i++;continue;
			}
		}
		value+=c;
	}
	if(quote&&!allowCutoff)return [];
	flush(source.length);
	return result;
}
function scriptFor(command){
	// A clipped Codex display string can end inside the outer quoted script.
	// Allow only that outer quote to stay open. Each header is tokenized strictly.
	const words=tokens(command,command.includes('<<'));
	if(words.length===3&&/^(bash|sh|zsh|dash)$/.test(base(words[0].value))&&/^-[a-z]*c$/.test(words[1].value))
		return words[2].value||command;
	if(command.includes('<<')){
		const wrapper=command.match(/^(?:\S*\/)?(?:bash|sh|zsh|dash)\s+-[a-z]*c\s+(['"])([\s\S]*)/);
		if(wrapper&&wrapper[2].split('\n')[0].includes('<<'))return wrapper[2];
	}
	return command;
}
// Old Antigravity sessions report a denied tool as a failed shell command.
export const deniedAction=a=>a.status==='declined'||a.status==='failed'&&
	/^permission check failed for |^user denied permission to /i.test(a.output||'')&&a.exit==null;
const failedAction=a=>['failed','declined','error','interrupted'].includes(a.status)||Number(a.exit)>0;
// Read only literal Python arguments, never execute user code. Treat comments,
// quoted examples and unsupported expressions as opaque.
function pythonFiles(source){
	const files=[],bindings=new Map();
	if(!source||source.length>65536||/'''|"""/.test(source))return files;
	for(const line of source.split('\n')){
		const indent=line.search(/\S/);
		if(indent<0)continue;
		for(const [name,b] of bindings)if(indent<=b.indent)bindings.delete(name);
		const literals=[];
		const code=line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|#.*$/g,v=>{
			if(v[0]==='#')return '';
			literals.push(v.slice(1,-1));
			return '@'+(literals.length-1);
		});
		if(/["']/.test(code))continue;
		const loop=code.match(/^\s*for\s+(\w+)\s+in\s*[\[(]\s*(@\d+(?:\s*,\s*@\d+)*,?)\s*[\])]\s*:/);
		if(loop)bindings.set(loop[1],{indent,paths:loop[2].match(/\d+/g).map(n=>literals[n])});
		for(const m of code.matchAll(/(?<![\w.])(?:(?:pathlib\.)?Path\(\s*(@\d+|\w+)\s*\)\s*\.\s*(read_text|read_bytes|write_text|write_bytes|open)\s*\(|open\(\s*(@\d+|\w+)\s*(?=[,)])\s*,?)/g)){
			const arg=m[1]||m[3];
			const paths=arg[0]==='@'?[literals[Number(arg.slice(1))]]:bindings.get(arg)?.paths||[];
			const mode=code.slice(m.index+m[0].length).match(/^\s*(?:mode\s*=\s*)?@(\d+)/);
			const op=m[2]||'open';
			const write=op.startsWith('write')||op==='open'&&mode&&/^[wxa][bt+]*$/.test(literals[mode[1]]);
			for(const path of paths){
				if(!path||/[\\\0]/.test(path)||path.startsWith('/dev/'))continue;
				const kind=write?'edit':'read';
				if(!files.some(f=>f.kind===kind&&f.path===path))files.push({kind,path});
				if(files.length===32)return files;
			}
		}
	}
	return files;
}
// Keep heredoc payloads out of shell syntax. Only support simple named,
// line-terminated delimiters; never interpret an unfinished payload as Bash.
function hereDocs(source){
	if(!source.includes('<<'))return {script:source,bodies:[]};
	const lines=source.split('\n'),bodies=[],kept=[];
	for(let i=0;i<lines.length;i++){
		const line=lines[i];
		kept.push(line);
		if(!line.includes('<<'))continue;
		const parts=tokens(line);
		for(let j=0;j<parts.length;j++){
			if(parts[j].op!=='<<')continue;
			const marker=parts[++j]?.value;
			if(!marker||!/^[-\w]+$/.test(marker))return;
			const start=i+1;
			while(++i<lines.length&&lines[i].replace(/^\t+/,'')!==marker.replace(/^-/,''));
			// The saved command may stop mid-payload. Retain only the
			// complete header and discard the incomplete body as opaque.
			if(i>=lines.length)return {script:kept.join('\n'),bodies};
			bodies.push(lines.slice(start,i).join('\n'));
		}
	}
	return {script:kept.join('\n'),bodies};
}
// Interpret only a leading directory alias literally assigned in this script.
// No environment lookup, shell evaluation, or inference from another host.
const dirPrefix=/^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(?=\/|$)/;
function aliasPath(path,bindings){
	if(!path||!path.startsWith('$'))return path;
	const match=dirPrefix.exec(path);
	if(!match)return path;
	const dir=bindings.get(match[1]||match[2]);
	return dir?dir+path.slice(match[0].length):path;
}
// Expand only short, explicit Bash alternatives. Real wildcard matches
// depend on the remote filesystem; displaying the pattern must not link it.
const shellPattern=/[*?]|\[[^\[\]]+\]|\{[^{}]*(?:,|\.\.)/;
function displayPaths(path,word,braces){
	if(word==="'"+path+"'"||word==='"'+path+'"')return [path];
	if(!braces||word!==path||path.length>4096||/[*?\[\]$]/.test(path))return;
	const parts=path.split(/(\{[A-Za-z0-9_./-]+(?:,[A-Za-z0-9_./-]+)+\})/);
	if(parts.length<3||parts.length>11)return;
	let paths=[parts[0]];
	for(let i=1;i<parts.length;i+=2){
		const choices=parts[i].slice(1,-1).split(',');
		if(paths.length*choices.length>16)return;
		paths=paths.flatMap(p=>choices.map(c=>p+c+parts[i+1]));
	}
	if(!paths.some(p=>/[{}]/.test(p)))return paths;
}
function shellSteps(a,stdin){

	const doc=hereDocs(scriptFor(a.command).trim().replaceAll('\r\n','\n'));
	if(!doc)return [];
	const {script,bodies}=doc;
	const parts=tokens(script);
	// Never expand shell substitutions or infer which OR branch ran.
	if(/[A-Za-z]:\\/.test(script)||/\$\(|\x60/.test(script))return [];
	if(!parts.length||parts.some(t=>['||','&'].includes(t.op)||t.value?.startsWith('#')))return [];
	if(parts.some(t=>[';','\n'].includes(t.op))&&parts.some(t=>['if','for','while','case','until'].includes(t.value)))return [];
	const steps=[],stack=[];
	const braces=a.type!=='PowerShell'&&!/^(?:\S*\/)?(?:sh|dash)\s+-[a-z]*c\s/.test(a.command);
	let cwd=a.cwd,segment=[],bindings=new Map();
	function consume(){
		if(!segment.length)return;
		const raw=script.slice(segment[0].start,segment.at(-1).end);
		const redirects=[],plain=[],operands=segment;
		let body;
		for(let j=0;j<segment.length;j++){
			const t=segment[j];
			if(['<<','>','>>','<'].includes(t.op)&&segment[j+1]?.value){
				const dest=segment[++j].value;
				if(t.op==='<<'){body=bodies.shift();continue;}
				if(plain.at(-1)?.end===t.start&&/^\d+$/.test(plain.at(-1).value))plain.pop();
				if(!dest.startsWith('/dev/')&&!dest.includes('$'))redirects.push({kind:t.op==='<'?'read':'edit',path:dest,redirect:true});
			}else plain.push(t);
		}
		segment=plain;
		const pipe=segment.findIndex(t=>t.op==='|');
		// Token boundaries, not whitespace, separate a pipeline. Only infer
		// line ranges for direct position-preserving readers.
		const piped=pipe>0&&['du','wc','rg','grep','cat','nl','ls'].includes(base(segment[0].value));
		if(piped)segment=segment.slice(0,pipe);
		const argv=segment.map(t=>t.value);
		const compound=segment.some(t=>t.op);
		segment=[];
		if(argv[0]==='!')argv.shift();
		const cmd=base(argv.shift());
		if(!cmd)return;
		const assignment=raw.match(/^(?:(?:export|readonly)\s+)?([a-zA-Z_]\w*)=(.*)$/);
		if(assignment&&!compound&&plain.length===(/^(export|readonly)\s/.test(raw)?2:1)){
			const [,key,rhs]=assignment;
			const val=plain.at(-1).value.slice(key.length+1);
			const dir=rhs.startsWith("'")||rhs.startsWith('\\')?val:aliasPath(val,bindings);
			bindings.delete(key);
			if(dir&&!/[$*?~\0\r\n{}<>]/.test(dir))bindings.set(key,dir);
			return;
		}
		if(cmd==='unset')for(const key of argv)bindings.delete(key);
		const args=argv.filter(x=>x&&!x.startsWith('-'));
		if(cmd==='cd'&&!compound&&args.length===1){
			const dir=aliasPath(args[0],bindings);
			cwd=dir.startsWith('/')?dir:[cwd,dir].filter(Boolean).join('/');
			return;
		}
		const add=step=>{
			const pattern=step.path&&shellPattern.test(step.path);
			const original=(pattern||step.path?.startsWith('$'))&&operands.find(t=>t.value===step.path);
			if(pattern){
				const word=original&&script.slice(original.start,original.end);
				const paths=displayPaths(step.path,word,braces&&!step.redirect);
				if(!paths){
					const target=step.target?step.target+' in '+step.path:step.path;
					const kind=step.kind==='edit'?'run':'search';
					steps.push({kind,target:kind==='run'?shorten(raw):target,pattern:step.path,cwd,raw});
					return;
				}
				if(paths.length>1){
					for(const path of paths)steps.push({...step,path,cwd,raw});
					return;
				}
			}
			if(step.path&&step.path.startsWith('$')){
				const literal=original&&/^['\\]/.test(script.slice(original.start,original.end));
				if(!literal)step.path=aliasPath(step.path,bindings);
				else step.literal=true;
			}
			steps.push({...step,cwd:step.cwd||cwd,raw});
		};
		const addRedirects=()=>redirects.forEach(add);
		if(!compound&&cmd==='ssh'&&stdin===undefined){
			const remote=[...argv];
			while(remote.length&&remote[0].startsWith('-')){
				if(/^-[piloJFbDLRS]$/.test(remote.shift()))remote.shift();
			}
			const host=remote.shift();
			if(host&&/^[\w.@:-]+$/.test(host)&&remote.length){
				const nested=shellSteps({command:remote.join(' '),status:'completed'},body??'');
				for(const step of nested)steps.push({...step,remoteHost:host});
				if(!nested.length)add({kind:'run',target:'ssh '+host,remoteHost:host});
				addRedirects();return;
			}
		}
		if(!compound&&/^python[\d.]*$/.test(cmd)&&(body!==undefined||stdin||argv[0]==='-c')){
			const source=argv[0]==='-c'?argv[1]:body??stdin;
			const files=pythonFiles(source);
			if(files.length)files.forEach(add);
			else add({kind:'run',target:'Python script'});
			addRedirects();return;
		}
		if(piped&&['cat','nl'].includes(cmd)&&args.length){
			const range={};
			if(args.length===1&&!shellPattern.test(args[0])&&argv.every(arg=>arg===args[0]||['--','-n','-ba'].includes(arg))){
				const filter=plain.slice(pipe+1).map(t=>t.value);
				const head=filter[0]==='head'&&filter.slice(1).join(' ').match(/^(?:-(?:n ?)?|--lines=)(\d+)$/);
				const sed=filter.length===3&&filter[0]==='sed'&&filter[1]==='-n'&&filter[2]?.match(/^(\d+),(\d+)p$/);
				if(filter.length===1&&filter[0]==='head')Object.assign(range,{start:1,end:10});
				if(head&&+head[1]>0)Object.assign(range,{start:1,end:+head[1]});
				if(sed)Object.assign(range,{start:+sed[1],end:+sed[2]});
			}
			for(const path of args)add({kind:'read',path,...range});
			addRedirects();return;
		}
		if(!compound&&cmd==='ls'&&args.length&&!argv.some(arg=>/^(-[ITw]|--(ignore|hide|width|tabsize|format|time-style))$/.test(arg))){
			for(const path of args)add({kind:'list',path});
			addRedirects();return;
		}
		if(redirects.length&&!['wc','du','rg','grep'].includes(cmd)){
			if(!compound&&['cat','wc','head','tail','sort','cut','sha256sum'].includes(cmd))
				for(const path of args.filter(p=>!/^\d+$/.test(p)))add({kind:'read',path});
			addRedirects();return;
		}
		if(!compound&&['wc','sha256sum','md5sum','du','stat'].includes(cmd)&&args.length){
			for(const path of args)add({kind:cmd==='du'?'list':'read',path,lineCount:cmd==='wc'&&argv.includes('-l')});
			addRedirects();
			return;
		}
		if(!compound&&cmd==='sed'&&argv.some(t=>/^-[a-z]*i|^--in-place/.test(t))){
			let expression=false;
			const files=[];
			for(let i=0;i<argv.length;i++){
				const opt=argv[i];
				if(['-e','-f','--expression','--file'].includes(opt)){i++;expression=true;continue;}
				if(/^-[ef].+|^--(expression|file)=/.test(opt)){expression=true;continue;}
				if(opt.startsWith('-'))continue;
				if(!expression){expression=true;continue;}
				if(opt)files.push(opt);
			}
			if(files.length){for(const path of files)add({kind:'edit',path});return;}
		}
		if(!compound&&['grep','rg','egrep','ag'].includes(cmd)&&!argv.includes('--files')){
			const rest=[];
			let query;
			for(let i=0;i<argv.length;i++){
				const opt=argv[i];
				if(['-g','--glob','-t','--type','-A','-B','-C','-m','--max-count'].includes(opt)){i++;continue;}
				if(['-e','--regexp'].includes(opt)){query=argv[++i];continue;}
				if(!opt.startsWith('-'))rest.push(opt);
			}
			query??=rest.shift();
			if(query){add({kind:'search',target:query,path:rest[0],more:rest.length-1});addRedirects();return;}
		}
		if(!compound&&['head','tail'].includes(cmd)&&argv.length===3&&argv[1]==='-n'&&/^\d+$/.test(argv[2])){
			add(shell(cmd+' -n '+argv[2]+' '+JSON.stringify(argv[0]),{cwd}));return;
		}
		if(!compound&&['cat','bat','nl','less','more'].includes(cmd)&&args.length){
			for(const path of args)add({kind:'read',path});
			return;
		}
		if(redirects.length){addRedirects();return;}
		const step=shell(raw,{cwd});
		if(step.kind==='run'&&!compound&&/^(python[\d.]*|node|ruby|bash|sh)$/.test(cmd)&&argv[0]&&!argv[0].startsWith('-'))
			add({kind:'run',target:cmd+' '+base(argv[0])+(argv.length>1?' '+argv.slice(1).join(' '):''),script:argv[0]});
		else add(step);
	}
	for(const t of parts){
		if(t.op==='('){consume();stack.push({cwd,bindings});bindings=new Map(bindings);continue;}
		if(t.op===')'){if(!stack.length)return [];consume();({cwd,bindings}=stack.pop());continue;}
		if(['&&',';','\n'].includes(t.op)){consume();continue;}
		segment.push(t);
	}
	consume();
	if(stack.length||steps.length>32)return [];
	if(steps.length>1){
		// A plain failed AND chain has no per-command execution records.
		if(failedAction(a)&&!steps.some(s=>s.remoteHost)&&!parts.some(t=>[';','\n','<<','>','>>','<'].includes(t.op)))return [];
		if(['inProgress','started','running'].includes(a.status))return steps.slice(0,1);
	}
	return steps;
}
function splitFileActions(actions){
	return actions.flatMap(a=>{
		if(a.type!=='fileChange'||deniedAction(a))return [a];
		const patches=new Map((a.filePatches||[]).map(p=>[p.path,p]));
		const paths=[...new Set([...(a.files||[]),...patches.keys()].filter(x=>typeof x==='string'&&x))];
		if(!paths.length||paths.length===1&&!patches.size)return [a];
		if(failedAction(a))return [a];
		return paths.map((path,i)=>({...a,id:a.id+':file:'+i,path,files:[path],
			patch:paths.length===1?a.patch:undefined,...patches.get(path),output:i?null:a.output}));
	});
}
function commandSteps(a){
	if(!['commandExecution','Bash','PowerShell'].includes(a.type))return [];
	const parsed=a.command?shellSteps(a):[];
	if(parsed.length===1&&parsed[0].pattern&&!parsed[0].remoteHost&&!failedAction(a)&&
		Array.isArray(a.actions)&&a.actions.length&&a.actions.length<=32&&
		a.actions.every(item=>item.type==='read'&&item.path&&!shellPattern.test(item.path))){
		return a.actions.map(item=>({kind:'read',path:item.path,cwd:parsed[0].cwd,...readRange(item)}));
	}
	if(parsed.some(step=>step.kind!=='run'||step.remoteHost)||failedAction(a))return parsed;
	// Prefer explicit read/search metadata when shell syntax is opaque.
	const reported=[];
	for(const item of Array.isArray(a.actions)?a.actions:[]){
		if(item.type==='read'&&item.path)reported.push({kind:'read',path:item.path,cwd:a.cwd,...readRange(item)});
		else if(item.type==='listFiles'&&item.path)reported.push({kind:'list',path:item.path,cwd:a.cwd});
		else if(item.type==='search'&&item.query)reported.push({kind:'search',path:item.path,target:item.query,cwd:a.cwd});
		else return parsed;
	}
	return reported.length?reported:parsed;
}
export function expandActions(actions,changes,root){
	const rows=[];
	for(const a of splitFileActions(actions)){
		if(deniedAction(a)){rows.push({event:a,step:describe(a)});continue;}
		const parsed=commandSteps(a);
		if(failedAction(a)&&parsed.length&&(parsed.length>1||parsed[0].remoteHost||a.command.includes('<<')||/[<>]/.test(a.command))){
			for(const [i,step] of parsed.entries()){
				if(!step.path)continue;
				const file=!step.remoteHost&&relative(step.path,step.cwd,root);
				const edit=step.kind==='edit';
				const confirmed=edit&&file&&changes.some(c=>c.file===file&&!c.deleted);
				if(edit&&!confirmed){
					// A later wc -l proves this target existed, not that its
					// content changed. Keep the neutral verb after acceptance.
					if(!file||!step.redirect||!parsed.slice(i+1).some(s=>s.lineCount&&!s.remoteHost&&s.path===step.path&&s.cwd===step.cwd))continue;
					if(!String(a.output||'').split(/\r?\n/).some(line=>line.trim().match(/^[0-9]+\s+(.+)$/)?.[1]===step.path))continue;
				}
				rows.push({event:{slot:a.slot,id:a.id+':inferred:'+i,command:step.raw===a.command?undefined:step.raw,status:confirmed?'completed':'unknown'},step});
			}
			rows.push({event:a,step:{kind:'run',target:a.description||'Shell command'}});
			continue;
		}
		if(!parsed.length){rows.push({event:a,step:describe(a)});continue;}
		const multi=parsed.length>1;
		parsed.forEach((step,index)=>{
			const last=index===parsed.length-1;
			if(!multi&&step.kind==='run'&&a.description)step.target=a.description;
			if(!step.remoteHost&&['read','search'].includes(step.kind)){
				// A CLI may supply a canonical path even when the command used a variable.
				const reported=Array.isArray(a.actions)&&a.actions.filter(item=>
					item.type===step.kind&&typeof item.path==='string'&&!item.path.includes('$')&&!shellPattern.test(item.path)&&
					(!step.path||base(item.path)===base(step.path)));
				if(reported?.length===1&&(!step.path||step.path.startsWith('$')||!multi&&step.kind==='read'))
					step.path=reported[0].path;
				if(step.kind==='read'&&reported?.length===1&&!step.start)Object.assign(step,readRange(reported[0]));
			}
			if(!multi)readOutput(step,a);
			const event=multi?{...a,id:a.id+':'+index,sourceId:a.id,command:step.raw===a.command?undefined:step.raw,output:last?a.output:null,
				exit:last?a.exit:null,fullCommand:last?a.command:null}:a;
			rows.push({event,step});
		});
	}
	// A script or failed chain can still write files. Only promote edits
	// backed by a real checkpoint, never by a path mentioned in stdout.
	const edited=new Set(rows.filter(r=>!r.step.remoteHost&&!failedAction(r.event)&&r.step.kind==='edit'&&r.step.path).map(r=>relative(r.step.path,r.step.cwd,root)));
	const commands=actions.filter(a=>a.command&&!deniedAction(a));
	if(commands.length){
		const mentions=new Set(),names=new Map();
		for(const {command,cwd} of commands){
			for(const token of command.replaceAll('\\','/').split(/[\s"'(),;|<>&=:`\[\]{}]+/)){
				if(!/\.(?:py[iw]?|[cm]?[jt]sx?|[a-z]*sh|ps1|rb|go|rs|java|[ch](?:pp|xx|c)?|cs|php|swift|kt|lua|vue|svelte|html?|s?css|sql)$/i.test(token))continue;
				mentions.add(relative(token,cwd,root));
				mentions.add(token.replace(/^\.\//,''));
			}
		}
		for(const c of changes)names.set(base(c.file),(names.get(base(c.file))||0)+1);
		for(const c of changes){
			if(edited.has(c.file)||c.deleted||/\.(log|jsonl)$/i.test(c.file))continue;
			if(!c.patch&&!mentions.has(c.file)&&!(names.get(base(c.file))===1&&mentions.has(base(c.file))))continue;
			rows.push({event:{id:'checkpoint:'+c.file,status:'completed'},step:{kind:'edit',path:c.file}});
		}
	}
	return rows;
}
const labels={
	schedule:['예약 완료','예약 대기 중','예약','code'],
	read:['Analyzed','Analyzing','Analyze','file'],edit:['Edited','Editing','Edit','file'],
	list:['Listed','Listing','List','folder'],search:['Searched','Searching','Search','search'],
	test:['Ran tests','Testing','Test','code'],run:['Ran','Running','Run','code'],tool:['Used','Using','Use','code']
};
function relative(path,cwd,root){
	const norm=s=>s.replaceAll('\\','/').replace(/\/$/,'');
	const absolute=s=>/^(\/|[A-Za-z]:\/)/.test(s);
	let value=norm(path);root=norm(root);
	if(!absolute(value)&&cwd)value=norm(cwd)+'/'+value;
	if(absolute(value)){
		const a=/^[a-z]:/i.test(root)?value.toLowerCase():value;
		if(!a.startsWith((/^[a-z]:/i.test(root)?root.toLowerCase():root)+'/'))return;
		value=value.slice(root.length+1);
	}
	if(/[$*?~\0]/.test(value))return;
	const parts=[];
	for(const part of value.split('/')){
		if(!part||part==='.')continue;
		if(part==='..'){
			if(!parts.length)return;
			parts.pop();
		}else parts.push(part);
	}
	return parts.join('/');
}
// A missing assignment is common in resumed history. Match the entire
// known suffix only on a click, never by running the command or scanning on render.
export function activityLocation(step,event,root){
	if(typeof step.path!=='string'||!step.path||step.remoteHost)return;
	if((step.raw||event.command)&&shellPattern.test(step.cwd||''))return;
	if(!step.raw&&event.command&&shellPattern.test(step.path))return;
	let path=step.path.replaceAll('\\','/');
	const range=path.match(/(?:#L|:)(\d+)(?::(\d+)|-L?(\d+))?$/i);
	if(range)path=path.slice(0,-range[0].length);
	const line=Number(step.start||range?.[1])||0;
	const end=Number(step.end||range?.[3])||0;
	const column=Number(range?.[2])||1;
	const local=relative(path,step.cwd,root);
	let location;
	if(local)location={file:local};
	else if(['read','search'].includes(step.kind)&&!step.literal){
		const suffix=path.replace(dirPrefix,'').replace(/^\/+/,'').replace(/^\.\//,'');
		if(dirPrefix.test(path)&&suffix&&!/[$*?~\0{}:]/.test(suffix)&&!suffix.split('/').includes('..'))
			location={file:suffix,lookup:true};
		else if(/^\/(?!\/)|^[A-Za-z]:\//.test(path)&&!/[~$*?\0]/.test(path)&&
			!path.split('/').includes('..')&&/\.[\w-]+$/.test(path))
			location={file:path,outside:true};
	}
	if(!location)return;
	let start=line;
	if(!line&&step.kind==='search'&&typeof event.output==='string'&&!(step.more>0)){
		// grep -C prints context as 120-text and actual matches as 121:text.
		for(const row of event.output.slice(0,65536).split('\n')){
			const hit=row.match(/^(?:(.+?):)?(\d{1,8}):/);
			if(hit&&(!hit[1]||base(hit[1])===base(path))){start=Number(hit[2]);break;}
		}
	}
	return {...location,start,end,column};
}
function aggregate(items){
	const names={read:'분석',edit:'수정',list:'목록',search:'검색',run:'실행',test:'테스트',schedule:'예약',tool:'도구'};
	const counts=new Map();
	for(const step of items)counts.set(step.kind,(counts.get(step.kind)||0)+1);
	return [...counts].map(([kind,count])=>(names[kind]||'도구')+' '+count).join(' · ');
}
// Hunk headers include context. Track only contiguous changes on the new
// side of a file; a deletion has no selectable text in the current editor.
export function editRanges(patch){
	const ranges=[];
	let line=0,first=0;
	function flush(){
		if(first)ranges.push({start:first,end:line-1});
		first=0;
	}
	for(const row of patch.split('\n')){
		if(row.startsWith('@@')){
			flush();
			line=Number(row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)?.[1])||0;
		}else if(line&&row.startsWith('+')){
			first||=line;
			line++;
		}else if(line&&row.startsWith(' ')){
			flush();line++;
		}else if(row.startsWith('diff --git ')){flush();line=0;}
	}
	flush();
	return ranges;
}
function stats(patch){
	let added=0,removed=0;
	for(const line of patch.split('\n')){
		if(line.startsWith('+'))added++;
		if(line.startsWith('-'))removed++;
	}
	return {added,removed};
}
export function previews(t,root){
	const files=new Map();
	for(const a of splitFileActions(Object.values(t.activities||{}))){
		if(!a.patch||a.status!=='completed')continue;
		const step=describe(a);
		if(step.kind!=='edit'||!step.path)continue;
		const file=relative(step.path,step.cwd,root);
		if(!file||t.changes.some(c=>c.file===file&&c.patch))continue;
		const list=files.get(file)||[];
		list.push(a);
		files.set(file,list);
	}
	return files;
}
function drawPatch(parent,a,local,{el,diffRows}){
	const lines=a.patch.split('\n');
	if(a.positioned&&local){
		diffRows(el('pre','',parent),local,lines);
	}else{
		if(a.previewKind)el('small','작성 내용 · 이전 파일과의 비교 원본 없음',parent);
		const pre=el('pre','',parent);pre.className='editSnippet';
		for(const line of lines.slice(0,1500)){
			if(line.startsWith('@@'))continue;
			const row=el('div',line,pre);
			row.className=line.startsWith('+')?'insert':line.startsWith('-')?'delete':'context';
		}
	}
	if(a.truncated||lines.length>1500&&!a.positioned)el('small','일부만 표시됨',parent);
}
export function previewCard(parent,files,ui){
	if(!files.size)return;
	const {el,icon,lineStats}=ui;
	const card=el('details','',parent);card.className='edits activityReview';
	const heading=el('summary','',card);
	el('span','수정 기록 '+files.size+'개',heading);
	const items=[...files.values()].flat();
	if(!items.some(a=>a.truncated||a.previewKind)){
		const count=el('span','',heading);
		lineStats(count,items.map(a=>stats(a.patch)));
		count.title='수정 단계별 추가·삭제 줄 수 합계';
	}
	icon(heading,'chevron');
	el('span','변경 보기',heading).className='reviewButton';
	card.ontoggle=()=>{
		if(!card.open||card.childElementCount>1)return;
		for(const [file,changes] of files){
			const body=el('div','',card);
			el('strong',file,body);
			changes.forEach((a,i)=>{
				el('small',a.previewKind?'작성 내용':(i+1)+' / '+changes.length+' · 수정 내역',body);
				drawPatch(body,a,file,ui);
			});
		}
	};
}
function duration(ms){
	const seconds=Math.max(1,Math.round(ms/1000));
	return seconds<60?seconds+'s':Math.floor(seconds/60)+'m'+(seconds%60?' '+seconds%60+'s':'');
}
function workerRows(workers,t,wrap,old,working,{el,icon}){
	const requested=t.prompt?.match(/^\[Subagents: (\d+)\]/)?.[1];
	if(!workers.length&&(!requested||working||t.error||t.stopped))return;
	const panel=el('section','',wrap);panel.className='workerList';
	const count=workers.filter(w=>w.status==='completed').length;
	const title=el('div',workers.length?'Subagents · '+count+' / '+workers.length+' 완료':'서브에이전트 실행 기록 없음',panel);
	title.className='workerCount';
	if(requested&&Number(requested)>workers.length)el('small','요청 '+requested+'개 · CLI에서 확인된 작업 '+workers.length+'개',panel);
	const opened=new Set([...old?.querySelectorAll('.workerList details[open]')||[]].map(n=>n.dataset.worker));
	for(const w of workers){
		const row=el('details','',panel);row.dataset.worker=w.id;row.open=opened.has(w.id);
		const head=el('summary','',row);icon(head,'account');
		el('span',w.label||w.role||'Agent',head).title=w.label||'Agent';
		const state=el('small',({completed:'완료',failed:'실패',interrupted:'중단',stopped:'중단'})[w.status]||(working?'실행 중':t.stopped?'중단':'완료 미확인'),head);
		state.dataset.state=w.status;
		icon(head,'chevron');
		if(w.role)el('small',w.role,row);
		if(w.prompt)el('p',w.prompt,row);
		if(w.output)el('pre',w.output,row);
	}
}
// Offsets are UTF-16 indices into the single Markdown answer. Only adjacent
// calls share a fold. A reply or an accepted follow-up always ends that fold.
export function transcriptRows(t,answer,root,cache){
	const rows=[],calls=[];
	const marks=Object.values(t.activities||{}).map(action=>({textOffset:action.textOffset,order:action.order,action}));
	for(const [i,text] of (t.followups||[]).entries())marks.push({text,...t.followupPositions?.[i]});
	for(const summary of t.summaries||[])if(summary.text)marks.push({summary,textOffset:summary.textOffset,order:summary.order});
	const at=m=>Math.max(0,Math.min(answer.length,m.textOffset||0));
	marks.sort((a,b)=>at(a)-at(b)||(a.order||0)-(b.order||0));
	let start=0;
	function flush(end){
		const text=answer.slice(start,end).replace(/^\n+|\n+$/g,'');
		if(text.trim())rows.push({kind:'text',start,text});
		start=end;
	}
	for(const mark of marks){
		if(at(mark)>start)flush(at(mark));
		if(mark.summary){
			rows.push({kind:'summary',summary:mark.summary});
			continue;
		}
		if(!mark.action){
			rows.push({kind:'question',text:mark.text});
			continue;
		}
		let row=rows.at(-1);
		if(row?.kind!=='work'){
			row={kind:'work',key:mark.action.id,actions:[],expanded:[]};
			rows.push(row);
			calls.push(row);
		}
		row.actions.push(mark.action);
	}
	flush(answer.length);
	if(!calls.length)rows.unshift({kind:'work',key:'default'});
	else{
		// Attribute the turn-wide checkpoint just once, after all explicit edits.
		if(cache){
			const signature=JSON.stringify([root,calls.map(row=>row.actions),t.changes?.map(c=>[c.file,c.deleted,!!c.patch])]);
			if(cache.signature===signature){
				calls.forEach((row,i)=>row.expanded=cache.groups[i]);
				return rows;
			}
			cache.signature=signature;
			cache.groups=calls.map(row=>row.expanded);
		}
		const actions=calls.flatMap((row,slot)=>row.actions.map(a=>({...a,slot})));
		const last=actions.findLast(a=>a.command&&!deniedAction(a))?.slot??calls.length-1;
		for(const item of expandActions(actions.filter(a=>a.type!=='subagent'),t.changes||[],root))
			calls[item.event.slot??last].expanded.push(item);
	}
	return rows;
}
export function timeline(t,wrap,old,working,ui){
	const {el,icon,openSource,root,lineStats}=ui;
	let events=Object.values(t.activities||{});
	const workers=events.filter(a=>a.type==='subagent');
	workerRows(workers,t,wrap,old,working,ui);
	events=events.filter(a=>a.type!=='subagent');
	if(!events.length&&!workers.length)events=(t.tools||[]).map((label,i)=>({id:String(i),type:label,label}));
	if(!events.length)return;
	const rows=ui.expanded??expandActions(events,t.changes||[],root);
	events=rows.map(r=>r.event);
	const steps=rows.map(r=>r.step);
	const previous=old?.querySelector('.events');
	if(!events.length)return;
	const group=el('div','',wrap);
	group.className='events';
	const failed=failedAction;
	const denied=events.filter(deniedAction).length;
	const failures=events.filter(a=>failed(a)&&!(a.status==='interrupted'&&(a.type==='schedule'||a.label==='schedule'))).length-denied;
	const waiting=working&&Object.keys(t.approvals||{}).length;
	const elapsed=(t.finishedAt||0)-t.time;
	const live=a=>working&&!failed(a)&&!['completed','success','unknown'].includes(a.status);
	const latestLive=events.findLastIndex(live);
	const active=steps[latestLive];
	// One disclosure per uninterrupted block. The actual running command
	// appears only in its own row. Keep manual choices across live updates.
	const nested=el('details','',group);
	nested.className='eventList';
	const prior=previous?.querySelector('.eventList');
	const focused=prior?.querySelector('[data-action][open]')||prior?.matches(':focus-within');
	const automatic=!!(active||waiting||events.length<=6||failures&&events.length<=14);
	nested.open=prior?.manual||focused?prior.open:automatic;
	nested.manual=prior?.manual;
	const sub=el('summary','',nested);
	sub.addEventListener('click',()=>{nested.manual=true;});
	if(events.length===1&&!waiting&&!denied&&!failures&&active)group.classList.add('singleLive');
	const primary=!wrap.classList.contains('secondaryWork');
	const title=waiting?'승인 대기 중':!working&&elapsed>0&&primary?'작업 '+duration(elapsed):events.length+'단계';
	const summary=aggregate(steps);
	el('span',title,sub).className='eventTime';
	const counts=el('span',summary,sub);
	counts.className='eventCount';
	sub.title=title+' · '+summary;
	const edited=[...new Set(steps.filter((step,i)=>step.kind==='edit'&&step.path&&!failed(events[i])).map(step=>step.path))];
	if(edited.length){
		const hint=el('span',base(edited[0])+(edited.length>1?' +'+(edited.length-1):''),sub);
		hint.className='eventFileHint';
		hint.title=edited.join('\n');
	}
	if(failures)el('span',failures+' failed',sub).className='eventError';
	if(denied)el('span','권한 거부 '+denied+'건',sub).className='eventDenied';
	icon(sub,'chevron');
	const opened=new Map(Array.from(previous?.querySelectorAll('[data-action][open]')||[],node=>[node.dataset.action,node]));
	events.forEach((a,i)=>{
		const step=steps[i], [past,present,verb,symbol]=labels[step.kind];
		const running=live(a);
		const row=el('details','',nested);
		// When a finished shell pipeline expands into steps, keep its combined
		// output open if the reader was watching the single live command.
		const watching=!!a.fullCommand&&opened.has(String(a.sourceId));
		row.dataset.kind=step.kind;
		row.dataset.action=a.id;row.open=watching||opened.has(String(a.id));
		const summary=el('summary','',row);
		if(step.kind==='schedule'&&a.status==='interrupted')el('span','예약 중단',summary).className='eventVerb';
		else if(deniedAction(a))el('span','실행 안 함',summary).className='eventDenied';
		else if(failed(a))el('span','Failed · '+verb,summary).className='eventError';
		else el('span',a.status==='unknown'?verb:running?present:past,summary).className=running?'eventLive':'eventVerb';
		const path=step.path;
		const location=activityLocation(step,a,root);
		const local=location&&!location.lookup&&!location.outside?location.file:undefined;
		if(step.kind==='search'&&path&&step.target)el('span',shorten(step.target)+' in',summary).className='eventQuery';
		const target=el(location?'button':'span','',summary);
		target.className='eventTarget';
		if(path?.endsWith('.py'))target.classList.add('pythonFile');
		else if(path)icon(target,symbol);
		const label=path?base(location?.file||path)||path:step.target||(running?'상세 정보 대기 중':'상세 기록 없음');
		const display=el('span',shorten(label),target);
		display.title=path||step.target||label;
		const change=step.kind==='edit'&&local&&t.changes?.find(c=>c.file===local&&c.patch);
		const preview=a.patch&&a.status==='completed'?a:change?{patch:change.patch,positioned:true}:null;
		const patch=preview?.positioned?preview.patch:change?.patch;
		const ranges=patch&&!failed(a)?editRanges(patch):[];
		const start=ranges[0]?.start||location?.start||step.start,end=ranges[0]?.end||location?.end||step.end;
		function jump(range){
			const dest={...location,start:range.start,end:range.end||range.start};
			if(dest.outside||dest.lookup)return ui.openActivityPath(dest);
			return openSource(dest.file,dest.start||0,dest.column,[],false,dest.end);
		}
		if(start){
			const range=el('span','#L'+start+(end>start?'-'+end:''),target);
			range.className='eventLines';
			range.title=end>start?start+'–'+end+'행 · '+(end-start+1)+'줄':start+'행';
		}
		if(step.remoteHost){
			const host=el('span','SSH · '+step.remoteHost,summary);
			host.className='eventCwd';host.title=[step.remoteHost,step.cwd,path].filter(Boolean).join(' / ');
		}
		const parent=local?.includes('/')?local.slice(0,local.lastIndexOf('/')):'';
		if(parent&&step.kind!=='search'){
			const folder=el('span',parent.split('/').slice(-2).join('/')+'/',summary);folder.className='eventFolder';folder.title=local;
		}
		if(step.kind==='run'&&step.cwd&&step.cwd!==root&&!step.remoteHost){
			const cwd=el('span',step.cwd,summary);
			cwd.className='eventCwd eventDirectory';
			cwd.title=step.cwd;
		}
		if(step.more>0)el('span','+'+step.more,target);
		if(location){
			target.type='button';
			target.title=(location.outside?'다른 폴더에서 열기 · ':location.lookup?'작업 폴더에서 찾기 · ':'열기 · ')+location.file+(start?':'+start+(end>start?'-'+end:''):'');
			display.removeAttribute('title');
			target.setAttribute('aria-label',target.title);
			target.onclick=e=>{
				e.preventDefault();e.stopPropagation();
				jump({start,end});
			};
		}
		if(location&&ranges.length>1){
			const group=el('span','',summary);
			group.className='extraRanges';
			for(const range of ranges.slice(1)){
				const link=el('button','#L'+range.start+(range.end>range.start?'-'+range.end:''),group);
				link.className='eventLines';
				link.type='button';
				link.title=location.file+' · '+range.start+'–'+range.end+'행 선택';
				link.onclick=e=>{e.preventDefault();e.stopPropagation();jump(range);};
			}
		}
		if(preview&&!failed(a)){
			if(!preview.previewKind&&!preview.truncated)lineStats(el('span','',summary),[stats(preview.patch)]);
			if(change&&!a.patch)row.title='체크포인트 기준 파일 전체 변경';
			if(running)el('small','예정',summary);
			row.ontoggle=()=>{
				if(!row.open||row.querySelector('.eventDiff'))return;
				const diff=el('div','',row);diff.className='eventDiff';summary.after(diff);
				drawPatch(diff,preview,local,ui);
			};
			if(row.open)row.ontoggle();
		}else if(step.kind==='edit'&&!failed(a)&&!running){
			const hint=el('small','수정 전 원본이 저장되지 않았습니다.',row);
			if((!working&&a.file_path||a.path&&String(a.id).startsWith('agy:'))&&a.status==='completed')
				row.ontoggle=()=>{if(row.open)ui.recoverEdits(hint);};
		}
		icon(summary,'chevron');
		// Compound commands can contribute dozens of rows with the same
		// large output. Build the text nodes only when the reader asks.
		function details(){
			const raw=a.command||a.files?.join('\n')||[path,a.pattern].filter(Boolean).join('\n');
			if(step.kind==='schedule')el('small',running?'CLI가 타이머를 설정했습니다. 대기 중에도 메시지를 대기열에 추가할 수 있습니다.':
				a.status==='interrupted'?'예약을 기다리는 도중 중지 신호를 받았습니다.':'예약 대기가 끝났습니다.',row);
			else if(!raw&&!a.output&&!preview)el('small',running?'CLI에서 실행 정보를 기다리고 있습니다.':'이 단계에는 도구 이름만 저장되어 있습니다.',row);
			if(raw&&(!preview||a.command||failed(a)))el('pre',raw,row);
			if(a.command&&step.cwd)el('small',step.cwd,row).className='activityDirectory';
			if(a.fullCommand){
				const original=el('details','',row);original.className='originalCommand';
				original.open=watching||!!opened.get(String(a.id))?.querySelector('.originalCommand[open]');
				el('summary','전체 명령 및 통합 출력',original);
				el('pre',a.fullCommand,original);
				if(a.output)el('pre',a.output,original).className='eventOutput';
			}
			if(deniedAction(a))el('small','권한이 거부되어 이 작업을 실행하지 않았습니다.',row).className='eventDenied';
			else if(a.output&&!a.fullCommand)el('pre',a.output,row).className='eventOutput';
			if(a.exit!=null)el('span','Exit '+a.exit,row).className='eventExit';
		}
		if(running||row.open||failed(a))details();
		else{
			const onToggle=row.ontoggle;
			row.ontoggle=()=>{
				if(!row.open)return;
				row.ontoggle=onToggle;
				details();
				onToggle?.();
			};
		}
	});
}
