// One catalog for completion, keyboard dispatch and the searchable help page.
// Aliases remain usable without taking another slot in the menu.
const groups=[
	['도구',[
		['skills','스킬 찾기 · 프로젝트 스킬 만들기','code','skill','new [이름]'],
		['mcp','서버 연결 정보 · 등록 및 관리','server','','add [이름] [URL]'],
		['plugins','설치한 플러그인과 마켓 탐색','plus','plugin','install [이름]'],
	]],
	['대화',[
		['new','현재 대화를 남기고 새로 시작','plus','clear'],
		['resume','이 폴더의 CLI 대화 이어가기','history'],
		['history','프로젝트와 이전 대화 찾기','search'],
		['projects','프로젝트 목록 열기','folder','project'],
		['rename','현재 대화 이름 바꾸기','rename'],
		['split','채팅 영역을 두 열로 나누기 · 합치기','collapse'],
		['ps','실행 중인 대화로 이동','queue','running'],
		['stop','현재 응답 중지','stop'],
		['copy','마지막 답변 복사','copy'],
	]],
	['에이전트',[
		['agent','사용할 CLI 바꾸기','account','switch'],
		['accounts','계정 선택 및 등록','account','account'],
		['login','현재 계정 로그인','unlock'],
		['model','모델 선택','model'],
		['effort','추론 강도 선택','effort'],
		['fast','응답 속도 선택','tier'],
		['permissions','파일 및 명령 실행 권한','shield','approvals'],
		['usage','사용량과 남은 한도','effort','cost'],
		['status','세션 · 모델 · 컨텍스트 상태','eye'],
	]],
	['작업',[
		['plan','읽기 전용 계획 요청 작성','file','','목표'],
		['review','변경 사항 리뷰 요청 작성','eye','','검토 범위'],
		['subagent','서브에이전트 작업 나누기','trees','','개수 작업'],
		['changes','파일 변경 내용 비교','diff','diff'],
		['context','현재 파일 또는 선택 영역 첨부','attach','ide'],
		['mention','파일 이름으로 찾아 첨부','search'],
		['init','프로젝트 지침 작성 요청 준비','file'],
		['memory','봇 메모리 편집','file'],
		['remember','봇 메모리 추가','plus','','기억할 내용'],
	]],
	['환경',[
		['ports','전달된 포트와 로컬 주소 보기','server'],
		['terminal','터미널로 이동','code'],
		['theme','편집기 색 테마 변경','eye'],
		['help','현재 에이전트의 명령어 안내','search','?'],
	]]
];
const catalog=groups.flatMap(([group,items])=>items.map(([name,description,icon,alias='',hint=''])=>
	({name,group,description,icon,alias,hint})));
export const byToken=new Map(catalog.flatMap(item=>[item.name,item.alias].filter(Boolean).map(token=>['/'+token,item])));
export function visibleCommands({agent,bot,fast,peer,busy,selected}){
	return catalog.filter(({name})=>{
		if(name==='subagent')return agent!=='agy';
		if(name==='memory'||name==='remember')return bot;
		if(name==='fast')return fast;
		if(name==='split')return !peer;
		if(name==='stop')return busy;
		if(name==='rename')return !!selected;
		return true;
	});
}
export const skillToken=(agent,name)=>(agent==='codex'?'$':'/')+name;
export const skillSource=source=>({user:'개인',project:'프로젝트',plugin:'플러그인',system:'기본'})[source]||'CLI';
const lower=value=>String(value??'').toLowerCase();
function rank(item,query){
	if(!query)return 1;
	const name=lower(item.name),alias=lower(item.alias);
	if(name===query||alias===query)return 10;
	if(name.startsWith(query))return 8;
	if(alias.startsWith(query))return 7;
	if(name.includes(query)||alias.includes(query))return 6;
	if(lower(item.description).includes(query)||lower(item.group).includes(query))return 3;
	return 0;
}
export function matches(commands,skills,query,onlySkills=false){
	const rows=onlySkills?[]:commands.slice();
	for(const item of skills){
		if(!item.name||item.enabled===false)continue;
		rows.push({...item,skill:true,icon:'code',group:'스킬',hint:item.argumentHint,description:item.description||skillSource(item.source)+' 스킬'});
	}
	const q=lower(query).trim();
	if(q)return rows.map(row=>[row,rank(row,q)]).filter(pair=>pair[1]).sort((a,b)=>b[1]-a[1]).map(pair=>pair[0]).slice(0,48);
	if(onlySkills)return rows.slice(0,48);
	// Keep skills discoverable without burying commands under a huge catalog.
	return [...commands.slice(0,3),...rows.slice(commands.length,commands.length+3),...commands.slice(3)];
}

const actions={
	skills:[['list','현재 폴더와 계정의 스킬 보기','code'],['new','프로젝트용 SKILL.md 만들기','plus']],
	mcp:[['list','등록된 서버와 연결 방식 보기','server'],['add','HTTP 또는 stdio 서버 등록','plus'],['search','추천 서버에서 검색','search'],['remove','내가 등록한 서버 관리','trash']],
	plugins:[['list','현재 계정의 플러그인 보기','code'],['search','마켓에서 검색','search'],['install','이름으로 설치','plus']]
};
function parseAction(value){
	const match=value.match(/^(\/\S+) +([^\s]*)$/);
	const command=match&&byToken.get(lower(match[1]));
	return command&&actions[command.name]?{command,query:lower(match[2])}:null;
}
export function canSuggest(value,agent){
	if(value.length>=100)return false;
	return ((value[0]==='/'||value[0]==='$'&&agent==='codex')&&!/[\s/\\]/.test(value.slice(1)))||
		(value[0]==='/'&&!!parseAction(value));
}
export function createCommandMenu({menu,draft,el,button,icon,run,commands,skills,agent,provider,host}){
	let options=[],index=-1,queryValue=null;
	const aliasHint=item=>item.alias?' · /'+item.alias:'';
	function highlight(i,scroll=true){
		if(!options.length)return;
		const old=options[index];if(old){old.dataset.focus='false';old.setAttribute('aria-selected','false');}
		index=(i+options.length)%options.length;
		const row=options[index];row.dataset.focus='true';row.setAttribute('aria-selected','true');
		draft.setAttribute('aria-activedescendant',row.id);
		if(scroll){
			const list=row.parentNode;
			const r=row.getBoundingClientRect(),bounds=list.getBoundingClientRect();
			if(index===0)list.scrollTop=0;
			else if(r.top<bounds.top)list.scrollTop+=r.top-bounds.top;
			else if(r.bottom>bounds.bottom)list.scrollTop+=r.bottom-bounds.bottom;
		}
	}
	function hide(){
		options=[];index=-1;queryValue=null;
		menu.hidden=true;menu.replaceChildren();menu.classList.remove('slashPicker');
		draft.removeAttribute('aria-activedescendant');draft.setAttribute('aria-expanded','false');
	}
	function draw(value){
		const previous=options[index]?.dataset.token;
		const top=menu.querySelector('#slashOptions')?.scrollTop||0;
		hide();
		const onlySkills=value[0]==='$';
		queryValue=value;
		const action=parseAction(value);
		const data=action?actions[action.command.name].filter(([key])=>key.startsWith(action.query))
			.map(([arg,description,icon])=>({command:action.command,arg,description,icon,name:action.command.name+' '+arg}))
			:matches(commands(),skills(),value.slice(1),onlySkills);
		if(!data.length)return;
		menu.classList.add('slashPicker');
		const list=el('div','',menu);list.id='slashOptions';list.setAttribute('role','listbox');
		list.setAttribute('aria-label',provider()+' · '+host);
		let group;
		for(const item of data){
			if(group!==item.group&&value.length===1){
				const head=el('div',item.group,list);head.className='slashGroup';head.setAttribute('role','presentation');
				if(!group)el('span',provider()+'  ·  '+host,head);
				group=item.group;
			}
			const token=item.skill?skillToken(agent(),item.name):'/'+item.name;
			const row=button(list,'',()=>run(item.command||item,item.arg),token+aliasHint(item)+'\n'+item.description);
			if(item.arg)row.classList.add('slashAction');
			row.id='slashOption'+options.length;row.dataset.token=token;
			row.setAttribute('role','option');row.setAttribute('aria-selected','false');row.tabIndex=-1;
			const i=options.length;options.push(row);
			row.onpointermove=()=>{if(index!==i)highlight(i,false);};
			row.onmousedown=e=>e.preventDefault();
			icon(row,item.icon);
			const name=el('span',token,row);name.className='slashToken';
			el('small',item.description,row);
			if(item.skill)el('span',skillSource(item.source),row).className='skillTag';
		}
		const foot=el('div','',menu);foot.className='slashKeys';
		for(const [key,desc] of [['↑↓','선택'],['Tab','완성'],['Enter','실행'],['Esc','닫기']]){
			const pair=el('span','',foot);el('kbd',key,pair);pair.append(desc);
		}
		menu.hidden=false;draft.setAttribute('aria-expanded','true');
		list.scrollTop=previous?top:0;
		const oldIndex=options.findIndex(row=>row.dataset.token===previous);
		highlight(oldIndex>=0?oldIndex:0,false);
	}
	function keydown(e){
		if(!options.length||menu.hidden||e.isComposing||e.keyCode===229)return false;
		if(e.shiftKey||e.ctrlKey||e.metaKey||e.altKey)return false;
		if(!['Escape','Tab','Enter','ArrowDown','ArrowUp','PageDown','PageUp'].includes(e.key))return false;
		e.preventDefault();e.stopPropagation();
		if(e.key==='Escape')hide();
		else if(e.key==='Enter'){if(!e.repeat)options[index].click();}
		else if(e.key==='Tab'){
			const token=options[index].dataset.token;
			if(draft.value===token)options[index].click();
			else {draft.value=token;draft.dispatchEvent(new Event('input'));}
		}else highlight(index+({ArrowDown:1,ArrowUp:-1,PageDown:6,PageUp:-6})[e.key]);
		return true;
	}
	function help(panel){
		const root=el('div','',panel);root.className='slashHelp';
		const field=el('input','',root);field.type='search';field.placeholder='명령어 · 별칭 · 설명 검색';
		field.setAttribute('aria-label',field.placeholder);
		const list=el('div','',root);
		function update(){
			list.replaceChildren();let group='';
			for(const item of matches(commands(),[],field.value.replace(/^\//,''))){
				if(!field.value&&group!==item.group)el('h4',group=item.group,list);
				const row=button(list,'',()=>{panel.closest('dialog').close();run(item);});
				el('code','/'+item.name,row);el('span',item.description,row);
				if(item.hint||item.alias)el('small',[item.alias&&'/'+item.alias,item.hint].filter(Boolean).join(' · '),row);
				row.title='/'+item.name+aliasHint(item);
			}
			if(!list.childElementCount)el('p','일치하는 명령이 없습니다.',list);
		}
		field.oninput=update;field.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'){e.preventDefault();list.querySelector('button')?.click();}};
		update();field.focus();
	}
	function refresh(){
		if(queryValue!==null&&draft.value===queryValue&&document.activeElement===draft)draw(queryValue);
	}
	return {draw,hide,keydown,help,refresh};
}

export function skillManager({info,initial='',dialog,el,button,icon,ask,insert,open,load,save,read}){
	const panel=dialog('스킬  ·  '+info.provider);
	const root=el('div','',panel);root.className='addonManager skillManager';
	const top=el('div','',root);top.className='addonScope';
	const scope=el('span',info.host+'  /  '+info.folder+'  ·  '+info.profile,top);scope.title=info.root;
	const reload=button(top,'',()=>fetchList(true),'목록 새로고침');
	reload.setAttribute('aria-label',reload.title);icon(reload,'refresh');
	const create=button(top,'＋ 프로젝트 스킬',()=>editor(''));create.id='addonAdd';
	const msg=el('div','',root);msg.className='addonStatus';msg.setAttribute('role','status');
	const main=el('div','',root);main.className='skillList';
	const search=el('input','',main);search.id='inventoryFilter';search.type='search';
	search.placeholder='스킬 이름 · 설명 검색';search.setAttribute('aria-label',search.placeholder);
	const tabs=el('div','',main);tabs.className='addonTabs';
	const list=el('div','',main);list.id='inventory';list.dataset.kind='skills';
	const form=el('form','',root);form.className='addonForm';form.hidden=true;
	const footer=el('div',info.agent==='codex'?'사용을 누르면 입력창에 $스킬이름이 들어갑니다.':'사용을 누르면 입력창에 /스킬이름이 들어갑니다.',main);
	footer.className='addonNote';
	let tab='',limit=32,loading=false;
	const live=()=>root.isConnected&&root.closest('dialog')?.open;
	function report(text,error=false){msg.textContent=text;msg.classList.toggle('error',error);}
	function draw(){
		if(!live())return;
		const q=lower(search.value.trim()).replace(/^[$/]/,'');
		const rows=read().filter(item=>lower(item.name+' '+(item.description||'')).includes(q));
		const sources=[...new Set(read().map(x=>x.source||'cli'))];
		if(!sources.includes(tab))tab='';
		tabs.replaceChildren();list.replaceChildren();
		for(const id of ['',...sources]){
			const total=id?rows.filter(x=>(x.source||'cli')===id).length:rows.length;
			const b=button(tabs,(id?skillSource(id):'전체')+' '+total,()=>{tab=id;limit=32;draw();list.scrollTop=0;});
			b.setAttribute('aria-pressed',String(id===tab));
		}
		const visible=tab?rows.filter(x=>(x.source||'cli')===tab):rows;
		if(!visible.length){
			if(!loading&&!msg.classList.contains('error'))el('div',q?'일치하는 스킬이 없습니다.':'이 폴더와 계정에 표시할 스킬이 없습니다. 프로젝트 스킬을 만들어 보세요.',list).className='addonEmpty';
			return;
		}
		for(const item of visible.slice(0,limit)){
			const row=el('div','',list);row.className='addonItem';
			const text=el('div','',row);
			const token=skillToken(info.agent,item.name);
			el('strong',token,text);
			el('small',skillSource(item.source)+(item.legacy?' · 명령어':''),text);
			if(item.argumentHint)el('code',item.argumentHint,text);
			if(item.description){
				const desc=el('span',item.description,text);desc.title=item.description;
			}
			const group=el('aside','',row);
			if(item.path){
				const edit=button(group,'',()=>{panel.closest('dialog').close();open(item.path);},item.path);
				icon(edit,'file');edit.setAttribute('aria-label',item.name+' · '+item.path.split('/').pop()+' 열기');
			}
			const use=button(group,item.enabled===false?'비활성':'사용',()=>{
				panel.closest('dialog').close();insert(token+' ');
			});
			use.disabled=item.enabled===false;use.className='installAddon';
		}
		if(limit<visible.length)button(list,'더 보기 · '+(visible.length-limit),()=>{
			const y=list.scrollTop;limit+=32;draw();list.scrollTop=y;
		}).className='addonMore';
	}
	async function fetchList(force){
		loading=true;reload.disabled=true;
		report('폴더와 계정의 스킬을 확인하고 있습니다…');draw();
		try{await load(force);if(!form.hidden)return;report('');}
		catch(e){if(form.hidden)report(e.message,true);}
		finally{loading=false;reload.disabled=false;draw();}
	}
	function browse(){
		form.hidden=true;form.replaceChildren();main.hidden=false;create.hidden=reload.hidden=false;
		draw();search.focus();
	}
	function editor(seed){
		main.hidden=create.hidden=reload.hidden=true;form.hidden=false;form.replaceChildren();report('');
		function field(label,placeholder,max,area=false){
			const p=el('label',label,form);
			const value=el(area?'textarea':'input','',p);
			value.placeholder=placeholder;value.required=true;value.maxLength=max;value.autocomplete='off';return value;
		}
		const name=field('스킬 이름','예: test-review',64);name.value=seed;name.id='skillName';
		const path=el('code','',form);
		name.oninput=()=>path.textContent=(info.agent==='claude'?'.claude':'.agents')+'/skills/'+(name.value.trim()||'이름')+'/SKILL.md';
		name.oninput();
		const desc=field('언제 사용할까요?','예: 변경한 코드의 테스트가 충분한지 검토할 때',1024);desc.id='skillDescription';
		const body=field('작업 지침','변경된 함수를 찾고 경계값과 예외 처리에 빠진 테스트를 정리하세요.',65536,true);body.id='skillBody';
		const actions=el('div','',form);actions.className='addonActions';
		button(actions,'목록으로',()=>{report('');browse();}).type='button';
		const apply=button(actions,'파일 만들기');apply.type='submit';apply.id='addonApply';
		let saving=false;
		form.onsubmit=async e=>{
			e.preventDefault();if(saving)return;
			const id=name.value.trim();
			if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))return report('이름에는 영문 소문자, 숫자와 단어 사이의 하이픈만 사용하세요.',true);
			if(!desc.value.trim()||!body.value.trim())return report('설명과 작업 지침을 입력하세요.',true);
			if(info.agent!=='codex'&&byToken.has('/'+id))return report('기본 명령과 다른 이름을 사용하세요.',true);
			const data={name:id,description:desc.value.trim(),body:body.value.trim()};
			saving=true;
			try{
				if(!await ask('프로젝트에 스킬을 만들까요?',path.textContent+'\n이 폴더에서 에이전트가 읽을 수 있는 지침 파일을 생성합니다.','만들기',{scope:info.host+' · '+info.root})||!live())return;
				for(const n of form.elements)n.disabled=true;
				report('파일을 만들고 있습니다…');
				const result=await save(data);
				if(!live())return;
				search.value=id;tab='';browse();report(result.message||'프로젝트에 스킬을 만들었습니다.');
			}catch(e){report(e.message,true);}
			finally{saving=false;for(const n of form.elements)n.disabled=false;}
		};
		name.focus();
	}
	search.oninput=()=>{limit=32;draw();list.scrollTop=0;};
	search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();list.querySelector('.installAddon:not(:disabled)')?.click();}};
	const creating=initial.match(/^new(?:\s+(.*))?$/i);
	if(creating)editor(creating[1]||'');
	else{search.value=initial.replace(/^list(?:\s+|$)/i,'');search.focus();fetchList(false);}
}
