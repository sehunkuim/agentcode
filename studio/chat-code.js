// The Markdown renderer supplies decoded text, never executable markup.
const aliases={py:'python',python3:'python',js:'javascript',jsx:'javascriptreact',ts:'typescript',tsx:'typescriptreact',
 sh:'shellscript',bash:'shellscript',zsh:'shellscript',shell:'shellscript',ps1:'powershell',ps:'powershell',
 'c++':'cpp','c#':'csharp',cs:'csharp',rs:'rust',md:'markdown',html5:'html',yml:'yaml',kt:'kotlin',
 rb:'ruby',golang:'go',mmd:'mermaid',text:'plaintext',txt:'plaintext'};
const extensions={python:'py',javascript:'js',javascriptreact:'jsx',typescript:'ts',typescriptreact:'tsx',
 shellscript:'sh',powershell:'ps1',csharp:'cs',rust:'rs',markdown:'md',kotlin:'kt',ruby:'rb',mermaid:'mmd',plaintext:'txt'};
const labels={javascript:'JavaScript',typescript:'TypeScript',javascriptreact:'JSX',typescriptreact:'TSX',
 shellscript:'Shell',powershell:'PowerShell',cpp:'C++',csharp:'C#',html:'HTML',css:'CSS',json:'JSON',sql:'SQL',
 yaml:'YAML',xml:'XML',php:'PHP',toml:'TOML',jsx:'JSX',plaintext:'Text',cuda:'CUDA'};
const looksLikeDiagram=/^(?:\s*%%[^\n]*\n)*\s*(?:(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)\b|(?:sequenceDiagram|classDiagram|erDiagram|stateDiagram(?:-v2)?|mindmap|gantt|gitGraph|journey|timeline|quadrantChart|pie)\s*(?:\n|$))/i;
const lookup=(table,key)=>Object.hasOwn(table,key)?table[key]:null;
function colorize(code,lines,styles){
 if(!styles?.length||!styles.some(tokens=>tokens?.length))return;
 const fragment=document.createDocumentFragment();
 for(let index=0;index<lines.length;index++){
  if(index)fragment.append('\n');
  const line=lines[index],tokens=styles[index];
  if(!tokens?.length){fragment.append(line);continue;}
  if(tokens[0].from>0)fragment.append(line.slice(0,tokens[0].from));
  tokens.forEach(({from,color,style},i)=>{
   const span=document.createElement('span');
   span.style.color=color||'';
   if(style&1)span.style.fontStyle='italic';
   if(style&2)span.style.fontWeight='550';
   span.textContent=line.slice(from,tokens[i+1]?.from);
   fragment.append(span);
  });
 }
 code.replaceChildren(fragment);
}
export function chatCode(pre,settled,{execute,colorsFor,notice,icon}){
 const code=pre.querySelector('code')||pre;
 let text=code.textContent;
 const raw=(pre.dataset.language||code.className.match(/language-([^\s]+)/)?.[1]||'').toLowerCase();
 const language=value=>(!raw||['text','plaintext','diagram'].includes(raw))&&looksLikeDiagram.test(value)?'mermaid':lookup(aliases,raw)||raw||'plaintext';
 const id=language(text);
 const file='snippet.'+(lookup(extensions,id)||id);
 const label=lookup(labels,id)||id[0].toUpperCase()+id.slice(1);
 const panel=document.createElement('div');
 panel.className='chatCode';
 panel.dataset.language=id;
 pre.replaceWith(panel);
 const head=document.createElement('div');
 head.className='snippetTools';
 const caption=document.createElement('span');
 caption.textContent=label;
 caption.className='snippetLanguage';
 head.append(caption);
 panel.append(head,pre);
 function action(title,mark,run,name){
  const button=document.createElement('button');
  button.type='button';button.title=title;button.setAttribute('aria-label',title);
  if(mark)icon(button,mark);
  if(name)button.append(name);
  head.append(button);
  button.onclick=run;
  return button;
 }
 let disposed=false,cleanup,loaded=false,ready=false,showDiagram;
 if(id==='mermaid'){
  const view=document.createElement('div');
  view.className='diagramHost';view.hidden=true;
  panel.append(view);
  let preferred;
  const chart=action('모식도 보기',null,()=>{preferred=true;showDiagram(true)},'도식');
  const source=action('원문 보기',null,()=>{preferred=false;showDiagram(false)},'원문');
  showDiagram=on=>{
   chart.setAttribute('aria-pressed',String(on));
   source.setAttribute('aria-pressed',String(!on));
   pre.hidden=on;view.hidden=!on;
   if(!on||loaded)return;
   loaded=true;
   view.textContent='모식도 준비 중…';
   import('/out/diagram/diagram.js').then(({mountDiagram})=>{
    if(!disposed)cleanup=mountDiagram(view,text);
   }).catch(()=>{if(!disposed)view.textContent='모식도를 불러오지 못했습니다. 원문을 확인해 주세요.'});
  };
  showDiagram(false);
  panel.settle=()=>{if(!ready){ready=true;showDiagram(preferred!==false);}};
 }else{
  const wrap=action('자동 줄 바꿈',null,()=>{
   wrap.setAttribute('aria-pressed',String(pre.classList.toggle('softWrap')));
  },'↵');
  wrap.setAttribute('aria-pressed','false');
  panel.settle=()=>{
   if(ready||id==='plaintext'||text.length>100000)return;
   ready=true;
   const lines=text.split('\n');
   if(lines.length>1800)return;
   let revision=0;
   panel.refreshTokens=()=>{
    const current=++revision;
    colorsFor(file,lines,id).then(styles=>{
     if(!disposed&&current===revision&&!code.contains(window.getSelection()?.anchorNode))colorize(code,lines,styles);
    }).catch(()=>{ /* Keep the original code for unsupported grammars. */ });
   };
   panel.refreshTokens();
  };
 }
 action('편집기에서 열기','rename',async()=>{
  try{await execute('studio.openSnippet',text,id,file);}
  catch{notice('편집기를 열지 못했습니다. 코드를 복사해 주세요.');}
 });
 let copyReset;
 const copy=action('코드 복사','copy',async()=>{
  try{
   await navigator.clipboard.writeText(text);
   clearTimeout(copyReset);copy.replaceChildren();icon(copy,'check');
   copyReset=setTimeout(()=>{copy.replaceChildren();icon(copy,'copy')},1400);
  }catch{notice('클립보드에 복사할 수 없습니다. 코드를 선택해 복사하세요.');}
 });
 // Keep the toolbar, wrap preference and scroll position while a fence grows.
 panel.appendSource=(next,complete)=>{
  if(disposed||loaded||ready||!next.startsWith(text)||language(next)!==id)return false;
  const follow=pre.scrollHeight-pre.clientHeight-pre.scrollTop<=2;
  if(code.childNodes.length===1&&code.firstChild.nodeType===3)code.firstChild.appendData(next.slice(text.length));
  else code.textContent=next;
  text=next;
  if(follow)pre.scrollTop=pre.scrollHeight;
  if(complete)panel.settle();
  return true;
 };
 if(settled)panel.settle();
 panel.dispose=()=>{disposed=true;clearTimeout(copyReset);cleanup?.();};
 return panel;
}
