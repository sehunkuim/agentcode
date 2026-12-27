// A second chat owns its own conversation and socket, but uses the existing editor.
export function chatLayout(context) {
 const {$,peer,active}=context;
 const title=$('agents').querySelector('header strong');
 if(peer){
  title.textContent='Chat 2';
  $('closeChat').title='Hide second chat';
  $('closeChat').setAttribute('aria-label','Hide second chat');
  return;
 }
 const dock=document.createElement('div');
 dock.id='chatDock';
 $('agents').before(dock);
 dock.append($('agents'));
 const key='dual:'+JSON.stringify([active.host,active.root]);
 const toggle=document.createElement('button');
 toggle.id='splitChat';
 toggle.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="1.5" y="2" width="13" height="12" rx="1.5"/><path d="M8 2v12"/></svg>';
 $('more').before(toggle);
 const sash=document.createElement('div');
 sash.id='chatSash';
 sash.setAttribute('role','separator');
 sash.setAttribute('aria-label','Resize chats');
 sash.tabIndex=0;
 const frame=document.createElement('iframe');
 frame.id='secondChat';
 frame.title='Chat 2';
 let expanded=false;
 sash.setAttribute('aria-orientation','vertical');
 function theme(){
  const root=frame.contentDocument?.documentElement;
  if(!root)return;
  for(const name of document.documentElement.style){
   if(name.startsWith('--studio-')||name==='color-scheme')
    root.style.setProperty(name,document.documentElement.style.getPropertyValue(name));
  }
 }
 window.addEventListener('studioTheme',theme);
 let resizing=false,notifying=false;
 function resize(){
  if(resizing||notifying)return;
  const single=Number(localStorage.width)||Math.min(680,Math.max(350,innerWidth*.32));
  const dual=Number(localStorage.dualWidth)||Math.min(1060,Math.max(700,innerWidth*.52));
  dock.style.width=(expanded?dual:single)+'px';
  if(expanded)ratio(Number(localStorage.chatX)||.5);
 }
 function notifyEditor(){
  notifying=true;
  try{window.dispatchEvent(new Event('resize'));}finally{notifying=false;}
 }
 const paneMin=270,sashWidth=6;
 function ratio(value,save=false,length=dock.clientWidth-sashWidth){
  const min=Math.min(.5,paneMin/Math.max(1,length));
  const v=Math.max(min,Math.min(1-min,value));
  if(save)localStorage.chatX=v;
  dock.style.setProperty('--first',v+'fr');
  dock.style.setProperty('--second',(1-v)+'fr');
  sash.setAttribute('aria-valuenow',Math.round(v*100));
  sash.setAttribute('aria-valuemin',Math.round(min*100));
  sash.setAttribute('aria-valuemax',Math.round((1-min)*100));
  return v;
 }
 // Snapshot geometry at drag start, collapse moves to one update per frame,
 // and persist only the final position. The editor listens to window resize.
 function bindDrag(handle,outer){
  let drag,frameId=0,timer=0;
  handle.onpointerdown=e=>{
   if(e.button!==0||drag||resizing)return;
   e.preventDefault();
   const box=dock.getBoundingClientRect();
   const scale=box.width/Math.max(1,dock.offsetWidth);
   const width=box.width/scale;
   const limit=innerWidth*(expanded ? .82 : .65)/scale;
   const start=outer?width:(sash.getBoundingClientRect().left-box.left)/scale;
   // Only the middle sash should move Chat 2. Pin its rendered width even
   // when a smaller viewport has clamped the saved split.
   const right=outer&&expanded?frame.getBoundingClientRect().width/scale:0;
   const minimum=expanded?Math.min(width,Math.max(590,right+sashWidth+paneMin)):310;
   drag={id:e.pointerId,x:e.clientX,start,width,scale,limit,minimum,right,latest:start,applied:start};
   handle.setPointerCapture(e.pointerId);
   resizing=true;
   dock.classList.add('dragging');
  };
  function flush(){
   frameId=0;
   if(!drag||drag.latest===drag.applied)return;
   drag.applied=drag.latest;
   if(outer){
    dock.style.width=drag.latest+'px';
    if(expanded){
     const length=drag.latest-sashWidth;
     drag.fraction=ratio(1-drag.right/length,false,length);
    }
    clearTimeout(timer);
    timer=setTimeout(notifyEditor,100);
   }else drag.fraction=ratio(drag.latest/(drag.width-sashWidth),false,drag.width-sashWidth);
  }
  handle.onpointermove=e=>{
   if(!drag||drag.id!==e.pointerId)return;
   const delta=(e.clientX-drag.x)/drag.scale;
   drag.latest=outer?Math.min(drag.limit,Math.max(drag.minimum,Math.round(drag.start-delta))):drag.start+delta;
   if(!frameId)frameId=requestAnimationFrame(flush);
  };
  function finish(e){
   if(!drag||drag.id!==e.pointerId)return;
   cancelAnimationFrame(frameId);
   flush();
   clearTimeout(timer);
   const done=drag;
   drag=null;
   resizing=false;
   dock.classList.remove('dragging');
   if(done.fraction!=null)localStorage.chatX=done.fraction;
   if(outer){
    localStorage[expanded?'dualWidth':'width']=done.applied;
    notifyEditor();
   }
  }
  handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=finish;
 }
 bindDrag($('split'),true);
 bindDrag(sash,false);
 function show(on){
  expanded=on;
  localStorage[key]=String(on);
  if(on&&!frame.isConnected){
   frame.chatPeer={...context,collapse:()=>show(false),reveal:()=>{context.reveal();show(true)},ready:()=>{
    theme();frame.dataset.ready='true';
    if(expanded&&context.slot.controller.isActive(context.slot))frame.contentDocument.getElementById('draft').focus();
   }};
   frame.src='/?chat-pane';
   dock.append(sash,frame);
  }
  dock.classList.toggle('dual',on);
  title.textContent=on?'Chat 1':'Chat';
  toggle.title=on?'Hide second chat':'Split chat';
  toggle.setAttribute('aria-label',toggle.title);
  toggle.setAttribute('aria-pressed',String(on));
  frame.hidden=sash.hidden=!on;
  if(on)frame.chatPeer?.acknowledge?.();
  else frame.chatPeer?.closeProjects?.();
  resize();
 }
 toggle.onclick=()=>show(!expanded);
 sash.ondblclick=()=>ratio(.5,true);
 sash.onkeydown=e=>{
  if(e.key==='Home')ratio(.5,true);
  else if(['ArrowLeft','ArrowRight'].includes(e.key))
   ratio(Number(sash.getAttribute('aria-valuenow'))/100+(e.key==='ArrowLeft'?-.05:.05),true);
  else return;
  e.preventDefault();
 };
 window.addEventListener('resize',resize);
 show(!context.slot.background && localStorage[key]==='true');
 return {dock,resize,notifyEditor,restore(){if(!expanded&&localStorage[key]==='true')show(true)},
  protectedState:()=>frame.chatPeer?.protectedState?.()||false};
}
