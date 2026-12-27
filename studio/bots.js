// Credentials belong to the CLI on the target machine. Store only opaque IDs and display names here.
const read = (key) => JSON.parse(localStorage.getItem(key) || '[]');
const save = (key, rows) => localStorage.setItem(key, JSON.stringify(rows));
const bots = () => read('agentcode.bots');
const accounts = () => read('agentcode.accounts');
const paneKey = window.frameElement?.chatPeer?'secondary:':'';
const accountKey = (host, agent) => paneKey+JSON.stringify(['activeProfile', host, agent]);
const profiles = (host, agent) => accounts().filter(a => a.host === host && a.agent === agent);
const getProfile = (host, agent) => profiles(host, agent).find(a => a.id === localStorage.getItem(accountKey(host,agent)));
const supports = id => ['codex','claude','agy'].includes(id);
const same = (w, b) => w.host === b.host && w.root === b.root;
const presets = [
	['Review', 'Reviewer', '변경된 코드를 검토하고 버그, 회귀 위험, 빠진 테스트를 찾아 주세요. 파일과 줄 번호를 붙여 영향이 큰 순서대로 보고하세요. 요청하기 전에는 코드를 수정하지 마세요.'],
	['Debug', 'Debugger', '재현 방법과 실패하는 테스트부터 확인하세요. 관찰한 사실과 가설을 구분하고, 원인을 찾으면 최소한으로 수정한 뒤 같은 조건에서 다시 검증하세요.'],
	['Tests', 'Tester', '프로젝트의 기존 테스트 환경을 사용하세요. 정상 동작, 경계 조건, 실패 사례를 검증하고 실행한 명령과 결과를 알려 주세요.']
];
function revision(previous, next, source) {
	const history = previous?.history || [];
	if (!previous || previous.memory === next.memory) return history;
	return [{at:Date.now(), source, text:previous.memory || ''}, ...history].slice(0, 8);
}

export function createBotShelf({$,active,hosts,agent,agents,dialog,ask,icon,el,button,notice,open,choose,lastWorkspace,api,
	accountEntries,initial,canSwitch,accountBusy=()=>false,changed,login,showChat,removedHosts,socketUrl,exitBot}) {
	const shelf = el('section','',$('targets'));
	shelf.id = 'botShelf';
	shelf.setAttribute('aria-label','Bots');
	el('div','BOTS',shelf).className='botLabel';
	const list = el('div','',shelf);
	list.id = 'botList';
	const add = button(shelf,'',()=>edit(),'New bot');
	add.id = 'addBot';
	icon(add,'plus');
	add.setAttribute('aria-label','New bot');
	const accountButton=button(agent.parentElement,'',()=>manage(),'Accounts');
	accountButton.type='button';
	accountButton.id='accounts';
	accountButton.setAttribute('aria-label','Accounts');
	icon(accountButton,'account');
	agent.after(accountButton);
	const workspace=el('div','',$('agents'));workspace.id='botWorkspace';
	$('transcript').before(workspace);
	const hues=['#64b5f6','#f29b68','#58c8aa','#be98ed','#f4c65d','#ef8ea9'];
	const tint=(node,b)=>node.style.setProperty('--bot-hue',hues[b.color]||hues[0]);
	const chip=button($('place').parentElement,'',()=>current?edit(current):manage());
	chip.id='identity';
	$('place').before(chip);
	let current=bots().find(b=>b.id===initial && same(active,b));
	let normalAgent=agent.value;
	if(current)agent.value=current.agent;
	let profile=current?current.account:getProfile(active.host,agent.value)?.id;

	function scope(){ return {bot:current?.id,account:profile}; }
	// Unscoped rows in "All servers" belong to the default CLI profile.
	// Do not attach them to a bot or custom account left active in another tab.
	function useProjectHistory(row){
		if(!same(active,row)||(row.bot||null)!==(initial||null)||!Object.hasOwn(agents,row.agent))return null;
		const bot=row.bot&&bots().find(b=>b.id===row.bot&&same(active,b)&&b.agent===row.agent&&b.account===row.account);
		if((row.bot&&!bot)||(row.account&&!profiles(active.host,row.agent).some(a=>a.id===row.account)))return null;
		if(current?.id===row.bot&&profile===row.account&&agent.value===row.agent)return false;
		if(!bot)return row.account?setProfile():useDefaultHistory(row.agent);
		if(!current)normalAgent=agent.value;
		current=bot;
		agent.value=row.agent;
		profile=row.account;
		render();
		return true;
		function setProfile(){
			current=null;
			normalAgent=agent.value=row.agent;
			profile=row.account;
			localStorage[accountKey(active.host,row.agent)]=profile;
			localStorage[paneKey+'agent']=row.agent;
			render();
			return true;
		}
	}
	function useDefaultHistory(provider){
		if(!current && !profile && agent.value===provider)return false;
		current=null;
		profile=undefined;
		normalAgent=agent.value=provider;
		localStorage[accountKey(active.host,provider)]='';
		localStorage[paneKey+'agent']=provider;
		render();
		return true;
	}
	const settings=b=>({name:b.name,role:b.role||'',instructions:b.instructions||'',memory:b.memory||''});
	async function syncHome(before,after){
		if(before.home)await api('botUpdate',{host:before.host,root:before.root,bot:before.id,before:settings(before),after:settings(after)});
	}
	async function context(){
		if(!current)return;
		const b=bots().find(b=>b.id===current.id);
		if(!b)throw Error('삭제된 봇입니다. 일반 채팅으로 돌아가세요.');
		if(b.home){
			const {value}=await api('botContext',{host:b.host,root:b.root,bot:b.id});
			return ['Bot: '+b.name,'SOUL.md',value.soul.slice(0,2200),'memory.md',value.memory.slice(0,4040),'Detailed notes in memory/.'].join('\n');
		}
		return ['Bot: '+b.name,b.role&&'Role: '+b.role,b.instructions,b.memory && 'Memory:\n'+b.memory].filter(Boolean).join('\n');
	}
	function render(){
		paint();
		const label=profile?profiles(active.host,agent.value).find(a=>a.id===profile)?.name || 'Unknown account':'Default';
		chip.hidden=!current&&!profile;
		chip.textContent=[current?.name,profile&&label].filter(Boolean).join(' · ');
		chip.title=current?'Edit bot · '+current.name:'Accounts · '+label;
		accountButton.hidden=!providers.includes(agent.value);
		accountButton.title=agents[agent.value]+' · '+label+' / '+active.host;
		agent.disabled=!!current;
		workspace.replaceChildren();workspace.hidden=!current;
		if(current){
			const info=button(workspace,'',()=>edit(current),'봇 설정 · '+current.host+' / '+current.root);
			info.className='botInfo';tint(info,current);
			el('b',Array.from(current.name)[0].toUpperCase(),info);
			const body=el('span','',info);
			el('strong',current.name+(current.role?'  ·  '+current.role:''),body);
			el('small',(current.host==='Local'?'Local':'SSH · '+current.host)+'  ·  '+current.root,body);
			const leave=button(workspace,'',()=>activate(null),'일반 채팅으로 돌아가기');
			leave.setAttribute('aria-label',leave.title);icon(leave,'closeChat');
		}
		list.replaceChildren();
		for(const b of bots()){
			const account = profiles(b.host,b.agent).find(a=>a.id===b.account);
			const unavailable = !hosts.includes(b.host);
			const hint=[b.name,b.role||'',b.host+' / '+b.root,agents[b.agent]+' · '+(account?.name||'Default'),unavailable?'Server unavailable':'Right-click to edit'].join('\n');
			const item=button(list,'',()=>{
				if(current?.id===b.id)activate(null);
				else if(unavailable)return notice('SSH 서버를 복원하거나 봇 설정에서 다른 서버로 복제하세요.');
				else open({host:b.host,root:b.root},null,null,b.id);
			},hint);
			item.dataset.bot=b.id;
			item.dataset.unavailable=String(unavailable);
			item.dataset.active=String(current?.id===b.id);
			item.setAttribute('aria-pressed',item.dataset.active);
			item.setAttribute('aria-label',b.name+' · '+b.host);
			item.oncontextmenu=e=>{e.preventDefault();edit(b)};
			const badge=el('b',Array.from(b.name)[0].toUpperCase(),item);
			badge.dataset.provider=b.agent;tint(badge,b);
			logo(badge,b.agent);
			el('span',b.name,item);
		}
	}
	function activate(id){
		if(!id&&current&&exitBot)return exitBot();
		if(id===current?.id){showChat();return;}
		const next=id?bots().find(b=>b.id===id&&same(active,b)):null;
		if(id&&!next)return notice('이 작업공간에 연결된 봇을 찾을 수 없습니다.');
		if(!canSwitch())return;
		if(!current)normalAgent=agent.value;
		current=next;
		agent.value=current?.agent||normalAgent;
		profile=current?current.account:getProfile(active.host,agent.value)?.id;
		render();changed();showChat();
	}
	function providerChanged(){
		normalAgent=agent.value;
		profile=getProfile(active.host,agent.value)?.id;
		render();
	}
	async function addAccount(host,provider,feedback=notice){
		const name=await ask('계정 추가', '계정을 구분할 이름만 입력하세요. 비밀번호나 토큰은 입력하지 마세요.', '추가', {scope: agents[provider]+' · '+host, input:'계정 이름', limit:32});
		if(!name)return;
		if(profiles(host,provider).some(a=>a.name===name)){
			feedback('이미 사용 중인 계정 이름입니다. 기존 계정의 Sign in으로 로그인하세요.');
			return;
		}
		const row={host,agent:provider,name,id:crypto.randomUUID()};
		save('agentcode.accounts',[...accounts(),row]);
		return row.id;
	}
	const strip=$('accountStrip');
	const info=new Map(), checking=new Set(), queue=[];
	let probes=0;
	const providers=['codex','claude','agy'];
	const selectedId=provider=>provider===agent.value?profile:getProfile(active.host,provider)?.id;
	const usageKey=(provider,id)=>JSON.stringify(['accountUsage',active.host,provider,id||'default']);
	function snapshot(provider,id){
		const key=usageKey(provider,id);
		const data=info.get(key)||{};
		const quota=read(key).filter(q=>q.reset?q.reset*1000>Date.now():Date.now()-q.at<300000);
		return {...data,quota,checking:checking.has(key)};
	}
	function report(provider,id,data){
		if(!providers.includes(provider))return;
		const key=usageKey(provider,id);
		const old=info.get(key)||{};
		const identity=data.identity||old.identity;
		const switched=identity?.signedIn===false||old.identity?.label&&data.identity?.label&&old.identity.label!==data.identity.label;
		const bucket=q=>JSON.stringify([q.group,q.minutes]);
		const rows=new Map((switched||provider==='agy'?[]:snapshot(provider,id).quota).map(q=>[bucket(q),q]));
		for(const q of data.quota||[]){
			if(!Number.isFinite(q.used)||!Number.isFinite(q.minutes))continue;
			const at=q.at||Date.now();
			if(rows.get(bucket(q))?.at>at)continue;
			rows.set(bucket(q),{group:q.group,minutes:q.minutes,used:q.used,reset:q.reset,at});
		}
		info.set(key,{identity,checked:Date.now()});
		const value=[...rows.values()].sort((a,b)=>a.minutes-b.minutes);
		if(JSON.stringify(value)!==localStorage.getItem(key))save(key,value);
		paint();
	}
	function inspect(provider,id,force=false){
		const url=socketUrl(provider,id);
		const key=usageKey(provider,id);
		if(!url||checking.has(key)||(!force&&Date.now()-(info.get(key)?.checked||0)<90000))return;
		checking.add(key);
		queue.push(()=>probe(url,provider,id,key,force));
		pump();
	}
	function pump(){
		while(probes<2&&queue.length){probes++;queue.shift()();}
	}
	function probe(url,provider,id,key,force){
		// Use an independent connection: inspecting an inactive profile must
		// never change the agent, model list, permissions or chat selection.
		const ws=new WebSocket(url);
		const timer=setTimeout(()=>ws.close(),27000);
		ws.onopen=()=>ws.send(JSON.stringify({...active,agent:provider,account:id,op:'catalog',reload:force}));
		ws.onmessage=e=>{
			const data=JSON.parse(e.data);
			if(data.catalog)report(provider,id,data.catalog);
			else info.set(key,{...info.get(key),failed:true,checked:Date.now()});
			ws.close();
		};
		ws.onclose=()=>{clearTimeout(timer);checking.delete(key);probes--;pump();paint();};
	}
	const left=q=>Math.max(0,Math.min(100,Math.round(100-q.used)));
	const period=q=>q.minutes===10080?'7d':q.minutes%60===0?q.minutes/60+'h':q.minutes+'m';
	const summary=q=>period(q)+' '+left(q)+'%';
	function logo(parent,provider){
		const img=el('img','',parent);img.alt='';img.src=window.agentIcons[provider];
	}
	function paint(){
		for(const b of strip.querySelectorAll('[data-provider]')){
			const provider=b.dataset.provider,id=selectedId(provider);
			const {identity,quota}=snapshot(provider,id);
			const name=profiles(active.host,provider).find(a=>a.id===id)?.name||identity?.label||'Default';
			const q=quota.reduce((a,v)=>!a||left(v)<left(a)?v:a,null);
			b.querySelector('progress').hidden=!q;
			b.querySelector('progress').value=q?left(q):0;
			b.querySelector('b').textContent=name;
			b.querySelector('small').textContent=q?summary(q):identity?.signedIn===false?'로그인':'—';
			b.title=[agents[provider],active.host,name,...quota.map(v=>[v.group,summary(v)+' 남음'].filter(Boolean).join(' '))].join(' · ');
			b.setAttribute('aria-label',b.title);
			b.dataset.selected=String(agent.value===provider);
			b.dataset.low=String(!!q&&left(q)<=15);
		}
		for(const meter of document.querySelectorAll('#accountPanel .accountMeter')){
			const {quota,checking,failed,identity}=snapshot(meter.dataset.provider,meter.dataset.id||undefined);
			meter.replaceChildren();
			const text=[identity?.label,identity?.plan].filter(Boolean).join(' · ');
			if(text)el('small',text,meter);
			if(!quota.length)el('small',checking?'확인 중…':failed?'조회 불가':identity?.signedIn===false?'로그인 필요':meter.dataset.provider==='agy'?'사용량 정보 없음 · CLI 설치 및 로그인 상태를 확인하세요.':meter.dataset.provider==='claude'?'사용량 확인 전 · Claude 응답 후 갱신':'사용량 확인 전',meter);
			for(const q of quota){
				if(q.group)el('small',q.group,meter);
				const line=el('span','',meter);line.className='accountWindow';
				el('span',period(q),line);
				const gauge=el('progress','',line);gauge.max=100;gauge.value=left(q);
				gauge.setAttribute('aria-label',summary(q)+' 남음');
				el('b',left(q)+'%',line);
				if(q.reset)el('time',new Date(q.reset*1000).toLocaleString([],{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}),line);
			}
		}
	}
	function accountState(pane,reveal){
		const provider=agent.value;
		const {identity,quota}=snapshot(provider,profile);
		const name=profiles(active.host,provider).find(a=>a.id===profile)?.name;
		return {...active,pane,provider,bot:current?.name,id:profile,
			name:name||identity?.label||'Default',identity,usage:quota.map(summary),
			show(){
				reveal();
				manage();
			}};
	}
	function overview(){
		const group=el('div','',dialog('사용 중인 CLI 계정'));
		group.className='botPanel';group.id='accountPanel';
		let previous;
		for(const state of accountEntries()){
			const {host,root,pane,provider,name,identity,bot,usage}=state;
			const location=host+'  /  '+root;
			if(previous!==location){
				const heading=el('div',location,group);heading.className='accountLocation';heading.title=location;
				previous=location;
			}
			const row=button(group,'',()=>{$('popup').close();state.select();},location+' · Chat '+pane);
			row.className='accountRoute';row.dataset.pane=pane;
			logo(row,provider);
			const body=el('div','',row);
			el('strong',agents[provider]+' · '+name,body);
			el('small',['Chat '+pane,bot,identity?.label!==name&&identity?.label,identity?.plan,
				identity?.signedIn===false?'로그인 필요':usage.length?usage.join(' · ')+' 남음':null].filter(Boolean).join(' · '),body);
			el('span',bot||!supports(provider)?'열기':'계정 변경',row);
		}
	}
	const overviewButton=button(strip,'',overview,'사용 중인 CLI 계정');
	overviewButton.id='allAccounts';
	icon(overviewButton,'account');el('span','Accounts',overviewButton);
	for(const provider of providers){
		const b=button(strip,'',()=>manage(provider));
		b.dataset.provider=provider;
		logo(b,provider);
		el('span',provider==='claude'?'Claude':agents[provider],b);
		el('b','',b);
		const gauge=el('progress','',b);gauge.max=100;gauge.setAttribute('aria-hidden','true');
		el('small','',b);
	}
	window.addEventListener('storage',e=>{if(e.key?.startsWith('["accountUsage",'))paint();});
	setInterval(()=>{
		if(document.hidden||!strip.offsetWidth)return;
		paint();
		const id=selectedId('agy'),last=info.get(usageKey('agy',id));
		if(last?.identity?.signedIn&&Date.now()-last.checked>=300000)inspect('agy',id,true);
	},60000);
	function manage(provider=agent.value,message=''){
		if(!providers.includes(provider))provider=agent.value;
		const panel=dialog('계정 및 사용량  ·  '+active.host);
		const group=el('div','',panel);
		group.className='botPanel';group.id='accountPanel';
		const tabs=el('div','',group);tabs.className='accountTabs';
		for(const p of providers){
			const tab=button(tabs,agents[p],()=>manage(p));tab.setAttribute('aria-pressed',String(provider===p));
		}
		const all=[{name:provider==='agy'?'Antigravity CLI':'Default'},...profiles(active.host,provider)];
		const refresh=button(tabs,'새로고침',()=>{for(const a of all)inspect(provider,a.id,true);paint();});
		refresh.title='이 서버의 계정별 사용량 갱신';
		const status=el('small','',group);
		status.setAttribute('role','status');status.hidden=true;
		function feedback(text){
			status.textContent=text;status.hidden=false;
			status.scrollIntoView({block:'nearest'});
		}
		function allowAccountChange(){
			if(!accountBusy()&&canSwitch('account'))return true;
			feedback('진행 중인 요청이 끝나면 계정을 전환하거나 현재 계정에 다시 로그인할 수 있습니다.');
			return false;
		}
		function signInProfile(id){
			const account=profiles(active.host,provider).find(a=>a.id===id);
			if(!account)return;
			$('popup').close();
			login({provider,account:id,name:account.name,onSuccess:()=>inspect(provider,id,true)});
		}
		function pick(id){
			if(id!==profile||provider!==agent.value){
				if(!allowAccountChange())return false;
				if(current){notice('봇에 고정된 계정입니다. 봇을 닫은 후 전환하세요.');return false;}
				profile=id;agent.value=provider;normalAgent=provider;
				localStorage[paneKey+'agent']=provider;
				localStorage[accountKey(active.host,provider)]=id||'';
				render();changed(true,true);
			}
			$('popup').close();showChat();return true;
		}
		for(const a of all){
			const row=el('div','',group);
			row.className='accountCard';
			const chosen=selectedId(provider)===a.id;
			row.dataset.chosen=String(chosen);
			const activeHere=chosen&&agent.value===provider;
			row.dataset.active=String(activeHere);
			const top=el('div','',row);top.className='accountHead';
			const b=button(top,'',()=>pick(a.id));
			logo(b,provider);el('strong',a.name,b);
			el('small',activeHere?'사용 중':'전환',b);
			b.setAttribute('aria-pressed',String(activeHere));
			b.title=agents[provider]+' · '+a.name;
			row.onclick=e=>{
				if(!b.disabled&&!e.target.closest('button')&&!window.getSelection()?.toString())pick(a.id);
			};
			b.disabled=!!current&&(provider!==agent.value||!chosen);
			row.classList.toggle('switchable',!b.disabled);
			if(!current||!b.disabled)button(top,'Sign in',()=>{
				if(provider==='agy'&&a.id&&!activeHere)return signInProfile(a.id);
				if(!allowAccountChange())return;
				if(pick(a.id))login();
			});
			if(a.id&&!current){
				button(top,'이름 변경',async()=>{
					const name=await ask('계정 이름 변경','표시할 이름을 입력하세요.','저장',{input:a.name,limit:32});
					if(!name)return;
					if(profiles(active.host,provider).some(x=>x.id!==a.id&&x.name===name))return notice('이미 사용 중인 이름입니다.');
					save('agentcode.accounts',accounts().map(x=>x.id===a.id?{...x,name}:x));render();manage(provider);
				});
				button(top,'제거',async()=>{
					if(accountEntries().some(s=>s.id===a.id))return notice('열려 있는 채팅에서 사용 중인 계정입니다.');
					if(bots().some(b=>b.account===a.id))return notice('이 계정을 사용하는 봇이 있습니다.');
					if(profile===a.id&&!allowAccountChange())return;
					if(!await ask('계정을 목록에서 제거할까요?', '서버의 CLI 인증 폴더는 유지됩니다.', '제거', {scope:a.name, warning:true}))return;
					save('agentcode.accounts',accounts().filter(p=>p.id!==a.id));
					localStorage.removeItem(usageKey(provider,a.id));
					if(chosen)localStorage.removeItem(accountKey(active.host,provider));
					if(profile===a.id)pick(undefined);
					manage(provider);
				});
			}
			const meter=el('div','',row);meter.className='accountMeter';meter.dataset.provider=provider;meter.dataset.id=a.id||'';
			inspect(provider,a.id);
		}
		if(current)button(group,'Exit bot',()=>{$('popup').close();activate(null)});
		else if(supports(provider))button(group,'+ Add account',async()=>{
			const id=await addAccount(active.host,provider,feedback);
			if(!id||!group.isConnected)return;
			if(provider==='agy')return signInProfile(id);
			if(accountBusy())return manage(provider,'계정을 추가했습니다. 현재 작업이 끝나면 새 계정에서 Sign in을 눌러 주세요.');
			if(pick(id))manage(provider);
		}).id='addAccount';
		if(provider==='agy')el('small','Antigravity CLI는 서버 기본 계정입니다. 계정을 추가해도 현재 대화의 계정은 유지됩니다. 인증 정보는 서버의 계정별 폴더에 파일로 저장됩니다.',group);
		else el('small','잔여 한도와 갱신 시각입니다. 새 계정은 Sign in으로 로그인하세요. 인증 정보는 해당 서버의 CLI에 저장됩니다.',group);
		paint();
		if(message)feedback(message);
	}
	function edit(original,values){
		const b=values||original||{...active,root:'',agent:agent.value,account:profile};
		const form=el('div','',dialog(original?'Edit bot  ·  '+original.name:'New bot'));
		form.id='botForm';form.className='botPanel';
		const field=(label,id,tag='input',value='',max=48)=>{
			const group=el('div','',form);
			group.className='botField';
			el('label',label,group).htmlFor=id;
			const n=el(tag,'',group);
			n.id=id;n.value=value||'';if(tag!=='select')n.maxLength=max;
			return n;
		};
		const top=el('div','',form);top.className='botPresets';
		let color=b.color||0;
		const avatar=button(top,'',()=>{color=(color+1)%hues.length;tint(avatar,{color});},'아바타 색상 바꾸기');
		avatar.id='botAvatar';tint(avatar,{color});
		const name=field('이름','botName','input',b.name,28);
		name.placeholder='예: API 리뷰어';
		top.append(name.parentElement);
		name.oninput=()=>{avatar.textContent=Array.from(name.value.trim())[0]?.toUpperCase()||'+';};
		name.oninput();
		const role=field('역할','botRole','input',b.role,96);
		role.placeholder='예: 백엔드 개발자, 실험 결과 분석가';
		const host=field('실행 환경','botHost','select');
		for(const h of new Set([...hosts,b.host]))if(!removedHosts.has(h)||h===b.host)host.add(new Option(h==='Local'?'Local · 내 컴퓨터':'SSH · '+h,h));
		host.value=b.host;
		const root=field('작업 폴더','botRoot','input',b.root,2048);
		const browse=button(root.parentElement,'Browse…',()=>{
			const popup=$('popup');
			const restore=()=>{if(!popup.open)edit(original,draft());};
			popup.addEventListener('close',restore,{once:true});
			choose(host.value,root.value,path=>{
				popup.removeEventListener('close',restore);
				edit(original,{...draft(),root:path||root.value,autoHome:!path&&autoHome});
			});
		});
		const folderHint=el('small','선택한 폴더에서 채팅을 시작합니다. Browse에서 새 폴더도 만들 수 있습니다.',form);
		folderHint.className='botLocationHint';
		if(original)folderHint.textContent='실행 환경이나 폴더를 바꾸려면 Duplicate로 복제하세요. 기존 대화는 그대로 유지됩니다.';
		const provider=field('에이전트','botAgent','select');
		for(const [key,value] of Object.entries(agents))provider.add(new Option(value,key));
		provider.value=b.agent;
		const brand=el('img','',provider.parentElement);
		brand.alt='';brand.id='botProviderMark';
		const account=field('계정','botAccount','select');
		const newProfile=button(account.parentElement,'+ Add',async()=>{
			const id=await addAccount(host.value,provider.value);
			if(id)populate(id);
		});
		function populate(id){
			brand.src=window.agentIcons[provider.value];brand.dataset.provider=provider.value;
			account.replaceChildren(new Option('Default',''));
			for(const a of profiles(host.value,provider.value))account.add(new Option(a.name,a.id));
			account.value=id||'';
			account.parentElement.hidden=!supports(provider.value);
		}
		populate(b.account);
		provider.onchange=()=>populate(getProfile(host.value,provider.value)?.id);
		let autoHome=!original&&(!b.root||!!b.autoHome),generation=0;
		const customHint=folderHint.textContent;
		root.oninput=()=>{generation++;autoHome=false;folderHint.textContent=customHint;};
		async function prepare(){
			const id=++generation,env=host.value;
			autoHome=true;
			root.value=env==='Local'?'~/agcode':'/agcode';
			folderHint.textContent='봇 작업 폴더를 준비하고 있습니다…';
			commit.disabled=true;
			try{
				const {value}=await api('botBase',{host:env,root:'~'});
				if(id!==generation)return;
				if(!value?.root)throw Error('Unsupported operation');
				root.value=value.root;
				folderHint.textContent=(value.fallback?'/agcode에 쓸 수 없어 홈 폴더를 사용합니다. ':'')+'봇별 하위 폴더에 SOUL.md, memory.md와 memory/를 만듭니다.';
			}catch(e){
				if(id!==generation)return;
				autoHome=false;
				root.value='';
				folderHint.textContent='기본 폴더 준비 실패 · '+e.message+' · 앱을 다시 시작하거나 기존 폴더를 지정하세요.';
			}finally{if(id===generation)commit.disabled=false;}
		}
		root.addEventListener('input',()=>{commit.disabled=false;});
		host.onchange=()=>{
			prepare();
			provider.onchange();
		};
		if(original)for(const n of [host,provider,account,newProfile])n.disabled=true;
		if(original){root.disabled=true;browse.disabled=true;}
		const instructions=field('작업 지침','botInstructions','textarea',b.instructions,2000);
		instructions.placeholder='예: 파일을 수정하기 전에 영향 범위를 설명하고, 수정 후 테스트를 실행하세요.';
		role.parentElement.after(instructions.parentElement);
		if(!original){
			const choices=el('div','',instructions.parentElement);
			choices.className='botTemplates';
			for(const [label,title,content] of presets)button(choices,label,async()=>{
				if(instructions.value.trim()&&!presets.some(p=>p[2]===instructions.value)&&
					!await ask('지침을 교체할까요?', '작성한 지침을 선택한 템플릿으로 바꿉니다.', '교체', {scope:label}))return;
				if(!name.value.trim()||presets.some(p=>p[1]===name.value))name.value=title;
				if(!role.value.trim()||presets.some(p=>p[1]===role.value))role.value=title;
				name.oninput();
				instructions.value=content;
				instructions.focus();
			},content);
		}
		const advanced=el('details','',form);
		advanced.className='botAdvanced';advanced.open=!!b.memory;
		el('summary','메모리 및 변경 이력',advanced);
		const memory=field('메모리','botMemory','textarea',b.memory,4000);
		advanced.append(memory.parentElement);
		memory.placeholder='예: 테스트는 pytest로 실행. /remember 메모 로 추가';
		const count=el('small','',memory.parentElement);
		count.className='botCount';
		memory.oninput=()=>{count.textContent=memory.value.length.toLocaleString()+' / 4,000';};
		memory.oninput();
		if(original?.history?.length){
			const history=el('select','',memory.parentElement);
			history.id='botVersions';
			history.setAttribute('aria-label','Memory history');
			history.add(new Option('Memory history…',''));
			original.history.forEach((row,index)=>history.add(new Option(new Date(row.at).toLocaleString()+' · '+row.source, String(index))));
			history.onchange=async()=>{
				const version=original.history[history.value];
				history.value='';
				if(!version||!await ask('이전 메모리를 불러올까요?',version.text||'(비어 있음)','불러오기',{scope:'저장하면 적용됩니다.'}))return;
				memory.value=version.text;memory.oninput();memory.focus();
			};
		}
		el('small', '지침과 메모리는 이 기기에 저장되며 이 봇의 요청에 포함됩니다. 메모리 변경 이력은 최대 8개까지 보관합니다. 비밀번호와 토큰은 제외하세요.',advanced);
		const error=el('small','',form);error.className='botError';
		error.setAttribute('role','alert');
		const footer=el('div','',form);footer.className='botLine';
		if(original)button(footer,'Delete bot',async()=>{
			if(!await ask('봇을 삭제할까요?', '목록과 앱에 저장된 메모리를 삭제합니다. 작업 폴더와 파일은 유지됩니다.', '삭제', {scope:original.name, warning:true}))return;
			if(current?.id===original.id){if(!canSwitch())return;activate(null);}
			save('agentcode.bots',bots().filter(row=>row.id!==original.id));render();$('popup').close();
		}).className='deleteBot';
		if(original)button(footer,'Duplicate',()=>edit(null,{...draft(),memory:'',autoHome:!!original.home,name:(name.value.trim().slice(0,23)+' copy')}),'지침과 설정을 복제합니다. 대화와 메모리는 새로 시작합니다.');
		if(current&&original?.id===current.id)button(footer,'Exit bot',()=>{$('popup').close();activate(null)});
		function draft(){return {name:name.value.trim(),role:role.value.trim(),color,host:host.value,root:root.value.trim(),agent:provider.value,
			account:account.value||undefined,instructions:instructions.value,memory:memory.value};}
		const commit=button(footer,original?'Save':'Create bot',async()=>{
			const row=draft();
			if(!row.name||!row.host||!row.root){error.textContent='이름, 서버와 폴더를 지정하세요.';return;}
			if(!original&&(!hosts.includes(row.host)||removedHosts.has(row.host))){error.textContent='사용 가능한 서버를 선택하세요.';return;}
			if(row.account&&!profiles(row.host,row.agent).some(a=>a.id===row.account)){error.textContent='다른 계정을 선택하세요.';return;}
			commit.disabled=true;
			try{
				const botId=original?.id||crypto.randomUUID();
				if(!original){
					const {value}=autoHome?
						await api('botCreate',{host:row.host,root:row.root,bot:botId,agent:row.agent,...settings(row)}):
						await api('info',{host:row.host,root:row.root});
					if(!form.isConnected||!$('popup').open)return;
					if(JSON.stringify(row)!==JSON.stringify(draft())){error.textContent='설정이 변경되었습니다. 다시 확인하고 생성하세요.';return;}
					row.root=typeof value==='string'?value:value.root;
				}
				row.id=botId;row.home=original?!!original.home:autoHome;
				const previous=bots().find(o=>o.id===row.id);
				if(original&&JSON.stringify(previous)!==JSON.stringify(original))throw Error('다른 창에서 봇이 변경되었습니다. 설정을 다시 열어 주세요.');
				if(bots().some(o=>o.id!==row.id&&same(o,row)&&o.name===row.name))throw Error('같은 폴더에서 사용 중인 이름입니다. 다른 이름을 지정하세요.');
				if(previous)await syncHome(previous,row);
				row.history=revision(previous,row,'Settings');
				save('agentcode.bots',original?bots().map(o=>o.id===row.id?row:o):[...bots(),row]);
				if(current?.id===row.id)current=row;
				$('popup').close();render();
				if(!original)list.querySelector('[data-bot="'+row.id+'"]').click();
			}catch(e){error.textContent=e.message;}finally{commit.disabled=false;}
		});
		commit.id='saveBot';commit.className='primary';
		if(autoHome)prepare();
		name.focus();
	}
	async function remember(text){
		if(!current){notice('왼쪽 하단에서 봇을 먼저 선택하세요.');return false;}
		const b=bots().find(row=>row.id===current.id);
		if(!b)return false;
		const memory=[b.memory,text.trim()].filter(Boolean).join('\n');
		if(memory.length>4000){notice('메모리 한도 4,000자입니다. /memory 에서 정리하세요.');return false;}
		try{await syncHome(b,{...b,memory});}catch(e){notice(e.message);return false;}
		b.history=revision(b,{memory},'/remember');
		b.memory=memory;
		save('agentcode.bots',bots().map(row=>row.id===b.id?b:row));
		if(current?.id===b.id)current=b;
		notice('메모리를 저장했습니다.');return true;
	}
	window.addEventListener('storage',event=>{
		if(!['agentcode.bots','agentcode.accounts'].includes(event.key))return;
		if(current)current=bots().find(row=>row.id===current.id)||current;
		render();
	});
	render();
	return {activeBot:()=>current,accountState,render,scope,context,activate,providerChanged,useDefaultHistory,useProjectHistory,manage,remember,report,canSwitchChat:canSwitch,
		inspectOther:()=>{for(const p of providers)if(p!==agent.value)inspect(p,selectedId(p));},
		memory:()=>edit(current||undefined)};
}
