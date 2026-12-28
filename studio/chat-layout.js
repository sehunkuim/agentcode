// A second chat owns its own conversation and socket, but uses the existing editor.
export function chatLayout(context) {
 const {$,peer,active}=context;
 $('agents').querySelector('header strong')?.remove();

 const toggle=document.createElement('button');
 toggle.id='splitChat';
 toggle.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="1.5" y="2" width="13" height="12" rx="1.5"/><path d="M8 2v12"/></svg>';
 $('more').before(toggle);
 if(peer){
  toggle.title='Split chat';
  toggle.setAttribute('aria-label',toggle.title);
  toggle.onclick=()=>peer.expand();
  peer.updateLayout=solo=>{
   toggle.hidden=!solo;
   $('closeChat').title=solo?'Hide chat':'Hide second chat';
   $('closeChat').setAttribute('aria-label',$('closeChat').title);
  };
  peer.updateLayout(peer.solo());
  return;
 }
 const dock=document.createElement('div');
 dock.id='chatDock';
 $('agents').before(dock);
 dock.append($('agents'));
 // Preserve the old non-bot split key. A bot may share its SSH folder
 // with a normal workspace, but has an independent chat layout.
 const scope=JSON.stringify([active.host,active.root,...(context.slot.botId?[context.slot.botId]:[])]);
 const key='dual:'+scope;
 const pref=name=>name+':'+scope;
 function size(name,fallback){
  // Old installations only have a global size. Never write a workspace
  // drag back to that default, or it will also move other workspaces.
  const value=Number(localStorage.getItem(pref(name))??localStorage.getItem(name));
  return Number.isFinite(value)&&value>0?value:fallback;
 }
 const sash=document.createElement('div');
 sash.id='chatSash';
 sash.setAttribute('role','separator');
 sash.setAttribute('aria-label','Resize chats');
 sash.tabIndex=0;
 const frame=document.createElement('iframe');
 frame.id='secondChat';
 frame.title='Second conversation';
 let expanded=false,secondaryOnly=false;
 sash.setAttribute('aria-orientation','vertical');
 function theme(){
  const root=frame.contentDocument?.documentElement;
  if(!root)return;
  const from=document.documentElement.style;
  for(const name of Array.from(root.style)){
   if(name.startsWith('--studio-')&&!from.getPropertyValue(name))root.style.removeProperty(name);
  }
  for(const name of from){
   if(name.startsWith('--studio-')||name==='color-scheme')root.style.setProperty(name,from.getPropertyValue(name));
  }
  const win=frame.contentWindow;
  win.dispatchEvent(new win.Event('studioTheme'));
 }
 window.addEventListener('studioTheme',theme);
 let resizing=false,notifying=false;
 function resize(){
  if(resizing||notifying)return;
  const width=expanded?size('dualWidth',Math.min(1060,Math.max(700,innerWidth*.52)))
                      :size('width',Math.min(680,Math.max(350,innerWidth*.32)));
  dock.style.width=width+'px';
  if(expanded)ratio(size('chatX',.5));
 }
 function notifyEditor(){
  notifying=true;
  try{window.dispatchEvent(new Event('resize'));}finally{notifying=false;}
 }
 const paneMin=270,sashWidth=6;
 function ratio(value,save=false,length=dock.clientWidth-sashWidth){
  const min=Math.min(.5,paneMin/Math.max(1,length));
  const v=Math.max(min,Math.min(1-min,value));
  if(save)localStorage[pref('chatX')]=v;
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
   if(done.fraction!=null)localStorage[pref('chatX')]=done.fraction;
   if(outer){
    localStorage[pref(expanded?'dualWidth':'width')]=done.applied;
    notifyEditor();
   }
  }
  handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=finish;
 }
 bindDrag($('split'),true);
 bindDrag(sash,false);
 function show(on,persist=true,solo=false){
  expanded=on;
  secondaryOnly=solo;
  if(persist)localStorage[key]=solo?'secondary':String(on);
  if((on||solo)&&!frame.isConnected){
   frame.chatPeer={...context,solo:()=>secondaryOnly,expand:()=>show(true),
    collapse:()=>secondaryOnly?context.hide():show(false),
    reveal:()=>{context.reveal();if(!secondaryOnly)show(true)},ready:()=>{
    theme();frame.dataset.ready='true';
    if((expanded||secondaryOnly)&&context.slot.controller.isActive(context.slot))frame.contentDocument.getElementById('draft').focus();
   }};
   frame.src='/?chat-pane';
   dock.append(sash,frame);
  }
  dock.classList.toggle('dual',on);
  dock.classList.toggle('secondaryOnly',solo);
  toggle.title=on?'Hide second chat':'Split chat';
  toggle.setAttribute('aria-label',toggle.title);
  toggle.setAttribute('aria-pressed',String(on));
  $('agents').style.display=solo?'none':'';
  if(solo)context.closeProjects?.();
  frame.hidden=!on&&!solo;
  sash.hidden=!on;
  frame.chatPeer?.updateLayout?.(solo);
  if(on||solo)frame.chatPeer?.acknowledge?.();
  else frame.chatPeer?.closeProjects?.();
  resize();
  if(persist)notifyEditor();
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
 // A prewarmed SSH frame only creates its second socket on first use.
 // Mounting it collapsed must not clear the user's saved split.
 function restore(){
  const saved=localStorage[key];
  show(saved==='true',false,saved==='secondary');
 }
 if(context.slot.background)show(false,false);else restore();
 return {dock,resize,notifyEditor,restore,
  solo:()=>secondaryOnly,
  revealPrimary(){if(secondaryOnly)show(true)},
  focusSecondary(){frame.contentDocument?.getElementById('draft')?.focus({preventScroll:true})},
  closePrimary(){
   if(!expanded)return false;
   show(false,true,true);
   this.focusSecondary();
   return true;
  },
  protectedState:()=>frame.chatPeer?.protectedState?.()||false};
}
