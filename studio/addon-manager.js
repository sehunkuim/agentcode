// Catalog entries are suggestions only. Nothing is installed or connected
// until the user confirms the exact CLI target in the manager.
const templates=[
	['microsoft-learn','Microsoft Learn','Microsoft 개발 문서','https://learn.microsoft.com/api/mcp'],
	['context7','Context7','라이브러리별 문서와 예제','https://mcp.context7.com/mcp'],
	['figma','Figma','디자인과 컴포넌트','https://mcp.figma.com/mcp'],
	['linear','Linear','이슈와 프로젝트','https://mcp.linear.app/mcp'],
	['notion','Notion','워크스페이스와 페이지','https://mcp.notion.com/mcp'],
].map(([name,title,description,url])=>({name,title,description,url,transport:'http'}));
const scopeNames={user:'사용자',project:'프로젝트',local:'이 폴더',unknown:'범위 미확인'};
function details(item){
	const auth={OAuth:'OAuth',BearerToken:'토큰',NotLoggedIn:'로그인 필요',notLoggedIn:'로그인 필요',not_logged_in:'로그인 필요',oauth:'OAuth',bearerToken:'토큰',bearer_token:'토큰'};
	return [item.scope&&scopeNames[item.scope],item.transport?.toUpperCase(),item.origin||item.command,auth[item.authStatus]].filter(Boolean);
}
const key=x=>x.name+(x.source&&!x.name.includes('@')?'@'+x.source:'');
const normalize=x=>String(x||'').trim().toLowerCase();

export function request(url,scope,addon){
	return new Promise((resolve,reject)=>{
		const ws=new WebSocket(url);
		const timer=setTimeout(()=>end(null,'CLI 응답이 늦어지고 있습니다. 다시 설치하기 전에 목록을 새로고침하세요.'),92000);
		function end(data,error){
			clearTimeout(timer);ws.onclose=ws.onopen=ws.onmessage=null;ws.close();
			if(error)reject(Error(error));else resolve(data);
		}
		ws.onclose=()=>end(null,'CLI에 연결하지 못했습니다. 계정과 SSH 연결을 확인하세요.');
		ws.onopen=()=>ws.send(JSON.stringify({...scope,op:'addons',addon}));
		ws.onmessage=e=>{
			const m=JSON.parse(e.data);
			if(m.addons||m.error||m.warning)end(m.addons,m.error||m.warning);
		};
	});
}

export function addonManager({kind,initial='',scope,provider,profile,url,cached,dialog,el,button,icon,ask,close,insert,changed}){
	const mcp=kind==='mcp';
	const panel=dialog((mcp?'MCP 서버':'플러그인')+'  ·  '+provider);
	const root=el('div','',panel);root.className='addonManager';
	const scopeRow=el('div','',root);scopeRow.className='addonScope';
	el('span',scope.host+'  /  '+profile,scopeRow).title=scope.root;
	const reload=button(scopeRow,'',()=>load({action:'list'}),'목록 새로고침');
	reload.id='addonRefresh';reload.setAttribute('aria-label',reload.title);icon(reload,'refresh');
	const add=button(scopeRow,mcp?'＋ 서버 직접 등록':'＋ 이름으로 설치',()=>showForm());
	add.id='addonAdd';
	const tools=el('div','',root);tools.className='addonTools';
	const search=el('input','',tools);search.type='search';search.id='inventoryFilter';
	search.placeholder=mcp?'이름 또는 설명으로 찾기':'이름, 설명, 마켓으로 찾기';
	search.setAttribute('aria-label',search.placeholder);
	const filter=el('select','',tools);filter.setAttribute('aria-label','마켓 선택');filter.hidden=true;
	const tabs=el('div','',root);tabs.className='addonTabs';
	const status=el('div','',root);status.className='addonStatus';status.setAttribute('role','status');
	const view=el('div','',root);view.id='inventory';view.dataset.kind=kind;
	const form=el('div','',root);form.className='addonForm';form.hidden=true;
	const note=el('div',mcp?'서버 등록 후 서비스에 따라 별도 로그인이 필요할 수 있습니다.':'플러그인은 현재 계정으로 설치됩니다. 신뢰하는 게시자와 마켓을 확인하세요.',root);
	note.className='addonNote';
	let installed=cached||[],available=[],loading=false,tab='all',limit=40,checking=false;
	const direct=initial.match(mcp?/^add(?:\s+(\S+))?(?:\s+(https?:\/\/\S+))?$/i:/^install(?:\s+(\S+))?$/i);
	const filterAction=initial.match(mcp?/^(list|search|remove)(?:\s+|$)/i:/^(list|search)(?:\s+|$)/i);
	if(filterAction){
		const action=normalize(filterAction[1]);
		tab=action==='search'?'available':'installed';
		if(action==='remove')note.textContent='사용자 설정에서 소유가 확인된 서버만 휴지통 버튼으로 등록 해제할 수 있습니다.';
	}
	if(!direct)search.value=initial.slice(filterAction?.[0].length||0);
	search.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'){e.preventDefault();view.querySelector('.addonItem button:not(:disabled)')?.focus();}};
	const live=()=>root.isConnected&&root.closest('dialog')?.open;
	function report(text,error=false){status.textContent=text||'';status.classList.toggle('error',!!error);}
	function setLoading(value){
		loading=value;reload.disabled=value;add.disabled=value;root.setAttribute('aria-busy',String(value));
		for(const b of form.querySelectorAll('button,input,select,textarea'))b.disabled=value;
	}
	function items(){
		const known=new Set(installed.map(x=>normalize(key(x))));
		return (mcp?templates:available).filter(x=>!known.has(normalize(key(x))));
	}
	function draw(){
		const extra=items(),query=normalize(search.value);
		tabs.replaceChildren();view.replaceChildren();
		for(const [id,title] of [['all','전체'],['installed','등록됨 '+installed.length],['available',(mcp?'추천 ':'설치 가능 ')+extra.length]]){
			const b=button(tabs,title,()=>{tab=id;limit=40;draw();});b.dataset.tab=id;b.setAttribute('aria-pressed',String(tab===id));
		}
		const match=x=>(!filter.value||x.source===filter.value||x.name.endsWith('@'+filter.value))&&
			(!query||normalize([x.name,x.title,x.description,x.source,x.url,...details(x)].join(' ')).includes(query));
		let count=0;
		for(const [id,title,rows] of [['installed','등록됨',installed],['available',mcp?'추천 MCP 서버':'설치 가능',extra]]){
			if(tab!=='all'&&tab!==id)continue;
			const filtered=rows.filter(match);
			if(!filtered.length)continue;
			const group=el('section','',view);
			el('h4',title+' · '+filtered.length,group);
			for(const item of filtered.slice(0,limit)){
				const row=el('div','',group);row.className='addonItem';
				const text=el('div','',row);
				el('strong',item.title||item.name,text);
				if(item.source)el('small',item.source,text);
				if(item.description)el('span',item.description,text).title=item.description;
				if(mcp&&id==='installed'){
					const meta=details(item);
					if(meta.length)el('code',meta.join(' · '),text);
				}
				if(id==='available'&&item.url)el('code',item.url,text);
				if(id==='installed'){
					const enabled=item.enabled!==false;
					const actions=el('aside','',row);
					const use=button(actions,enabled?'채팅에 추가':'비활성',()=>{close();insert((mcp?'MCP 서버 ':'플러그인 ')+item.name+' ');});
					use.disabled=!enabled;
					if(mcp&&item.removable&&item.scope==='user'){
						const remove=button(actions,'',()=>confirm({action:'remove',name:item.name}),item.name+' 등록 해제');
						remove.className='addonRemove';icon(remove,'trash');remove.setAttribute('aria-label',remove.title);
						remove.disabled=loading||checking;
					}
				}else{
					const b=button(row,mcp?'등록':'설치',()=>confirm(mcp?{action:'add',name:item.name,transport:'http',url:item.url}
						:{action:'install',name:item.name,source:item.source}));
					b.className='installAddon';b.disabled=loading||checking;
				}
			}
			count+=filtered.length;
			if(filtered.length>limit)button(group,'더 보기  ·  '+(filtered.length-limit),()=>{
				const y=view.scrollTop;limit+=40;draw();view.scrollTop=y;
			}).className='addonMore';
		}
		if(!count&&!loading)el('div',query||filter.value?'일치하는 항목이 없습니다.':tab==='installed'?'등록된 항목이 없습니다.':
			mcp?'서버 직접 등록을 이용하세요.':'이 CLI에서 표시할 마켓 항목이 없습니다. 이름으로 설치할 수 있습니다.',view).className='addonEmpty';
		else if(!mcp&&tab==='all'&&!loading&&!query&&!extra.length&&installed.length)
			el('div','마켓에 표시할 추가 항목이 없습니다. 이름으로 직접 설치할 수 있습니다.',view).className='addonEmpty';
	}
	function browse(){
		form.hidden=true;tools.hidden=tabs.hidden=view.hidden=false;
		form.replaceChildren();draw();
	}
	function showForm(seed){
		if(loading&&!seed)return;
		report('');form.replaceChildren();form.hidden=false;tools.hidden=tabs.hidden=view.hidden=true;
		function field(title,hint,tag='input'){
			const label=el('label',title,form);
			const input=el(tag,'',label);input.placeholder=hint;input.autocomplete='off';input.spellcheck=false;
			input.setAttribute('aria-label',title);
			return input;
		}
		const name=field(mcp?'서버 이름':'플러그인 이름',mcp?'docs':'plugin@marketplace');
		name.id='addonName';name.value=seed?.[1]||'';
		let transport,url,cmd,args;
		if(mcp){
			transport=field('전송 방식','','select');transport.id='addonTransport';
			transport.add(new Option('HTTP · 원격 주소','http'));transport.add(new Option('stdio · 명령 실행','stdio'));
			url=field('서버 URL','https://example.com/mcp');url.id='addonUrl';url.value=seed?.[2]||'';
			cmd=field('실행 파일','npx');cmd.id='addonCommand';
			args=field('인수 · 한 줄에 하나씩','-y\npackage-name','textarea');args.id='addonArgs';
			transport.onchange=()=>{
				const stdio=transport.value==='stdio';url.parentElement.hidden=stdio;cmd.parentElement.hidden=args.parentElement.hidden=!stdio;
			};transport.onchange();
			el('div','인증 토큰과 비밀번호는 입력하지 마세요. 명령은 선택한 호스트에서 실행됩니다.',form).className='addonNote';
		}
		const actions=el('div','',form);actions.className='addonActions';
		button(actions,'목록으로',()=>{report('');browse();if(direct&&!available.length)load({action:'list'});});
		const apply=button(actions,mcp?'등록 검토':'설치 검토',()=>{
			const n=name.value.trim();
			if(!(mcp?/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,100}$/:/^[\w][\w.-]*(?:@[\w][\w.-]*)?$/).test(n))return report('이름을 확인하세요. 공백이나 명령줄 옵션은 사용할 수 없습니다.',true);
			if(!mcp)return confirm({action:'install',name:n});
			if(transport.value==='http'){
				try{
					const value=new URL(url.value.trim());
					if(!['http:','https:'].includes(value.protocol)||value.username||value.password||value.hash||value.search)throw Error();
					confirm({action:'add',name:n,transport:'http',url:url.value.trim()});
				}catch{report('인증 정보, 쿼리, #이 없는 HTTP 또는 HTTPS 주소를 입력하세요.',true);}
			}else{
				const command=cmd.value.trim();
				if(!command||command[0]==='-')return report('실행 파일 이름이나 경로를 입력하세요.',true);
				confirm({action:'add',name:n,transport:'stdio',command,args:args.value.split(/\r?\n/).filter(Boolean)});
			}
		});
		apply.id='addonApply';name.focus();
	}
	async function confirm(data){
		if(checking||loading)return;
		checking=true;
		const removing=data.action==='remove';
		const title=removing?'이 계정에서 MCP 서버 등록을 해제할까요?':mcp?'MCP 서버를 등록할까요?':'플러그인을 설치할까요?';
		const detail=removing?data.name+' · 현재 CLI 계정의 사용자 설정에서 제거합니다. 같은 계정을 쓰는 다른 폴더에도 적용됩니다.':(data.url||data.command&&JSON.stringify([data.command,...data.args])||key(data))+
			'\n\n'+(data.command?'이 명령은 선택한 호스트에서 코드를 실행할 수 있습니다.':mcp?'연결한 서버에 도구 요청이 전송될 수 있습니다.':'플러그인이 도구를 실행하고 파일에 접근할 수 있습니다.');
		const ok=await ask(title,detail,removing?'등록 해제':mcp?'등록':'설치',{scope:[scope.host,provider,profile,data.name].join(' · '),warning:true});
		checking=false;
		if(ok&&live())load(data);
	}
	async function load(data){
		if(loading)return;
		const writing=data.action!=='list';
		setLoading(true);report(data.action==='remove'?'등록을 해제하고 있습니다…':writing?(mcp?'등록하는 중…':'설치하는 중…'):'현재 계정의 목록을 확인하는 중…');draw();
		try{
			const result=await request(url,scope,{kind,...data});
			if(!live())return;
			if(result.error){report(result.error,true);return;}
			if(Array.isArray(result.installed))installed=result.installed;
			if(Array.isArray(result.available))available=result.available;
			const selected=filter.value;
			const markets=[...new Set([...installed,...available].map(x=>x.source||x.name.split('@')[1]).filter(Boolean))].sort();
			filter.replaceChildren(new Option('모든 마켓',''));
			for(const source of markets)filter.add(new Option(source,source));
			filter.hidden=mcp||!markets.length;
			if(markets.includes(selected))filter.value=selected;
			changed(installed);
			if(writing){
				search.value=filter.value='';tab='all';limit=40;browse();view.scrollTop=0;
			}
			report(result.message||(writing?data.name+' · '+(mcp?'등록 완료':'설치 완료')+' · 다음 CLI 실행부터 반영됩니다.':''));
		}catch(e){if(live())report(e.message,true);}
		finally{if(live()){setLoading(false);draw();}}
	}
	search.oninput=filter.onchange=()=>{limit=40;draw();view.scrollTop=0;};
	if(direct)showForm(direct);
	else{load({action:'list'});search.focus();}
}
