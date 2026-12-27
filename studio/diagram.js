// Mermaid needs a layout engine. Keep untrusted chart text and all SVG/CSS
// inside an opaque-origin sandbox. The workbench receives only an image.
function sandboxRenderer(){
 const nonce=document.currentScript.nonce;
 window.addEventListener('message',event=>{
  if(event.source!==parent||!event.ports[0])return;
  const port=event.ports[0];
  const library=document.createElement('script');
  library.nonce=nonce;
  library.textContent=event.data;
  document.head.append(library);
  library.remove();
  port.onmessage=async({data:{source,dark}})=>{
   try{
    const text=dark?'#e4eaf1':'#26344a';
    const surface=dark?'#21252b':'#fafbfd';
    mermaid.initialize({
     startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,
     maxTextSize:50000,maxEdges:500,theme:'base',darkMode:dark,htmlLabels:true,
     secure:['secure','securityLevel','startOnLoad','maxTextSize','maxEdges','suppressErrorRendering','themeCSS','dompurifyConfig','htmlLabels'],
     fontFamily:'Segoe UI, Malgun Gothic, sans-serif',
     themeVariables:{
      darkMode:dark,background:surface,textColor:text,primaryTextColor:text,
      primaryColor:dark?'#233d54':'#e1efff',primaryBorderColor:dark?'#77b8e4':'#4274a3',
      secondaryColor:dark?'#253e38':'#e0f3ef',secondaryTextColor:text,
      tertiaryColor:dark?'#37304a':'#f0ebff',tertiaryTextColor:text,
      lineColor:dark?'#a0afbe':'#56677c',edgeLabelBackground:surface
     }
    });
    const result=await mermaid.render('agentDiagram',source);
    const template=document.createElement('template');
    template.innerHTML=result.svg;
    const svg=template.content.querySelector('svg');
    const {width,height}=svg.viewBox.baseVal;
    if(!(width>0&&height>0&&width<100000&&height<100000))throw Error();
    svg.setAttribute('width',String(width));
    svg.setAttribute('height',String(height));
    svg.style.removeProperty('max-width');
    svg.querySelectorAll('script,iframe,object,embed,form,image,img,video,audio,link,meta').forEach(n=>n.remove());
    for(const node of [svg,...svg.querySelectorAll('*')]){
     for(const attr of [...node.attributes]){
      if(/^on/i.test(attr.name)||(/^(href|src)$/i.test(attr.localName)&&!attr.value.startsWith('#')))node.removeAttributeNode(attr);
     }
    }
    port.postMessage({svg:new XMLSerializer().serializeToString(svg),width,height});
   }catch{port.postMessage({error:true});}
  };
 },{once:true});
}

let sandbox,queue=Promise.resolve(),timer;
const cache=new Map();
function resetRenderer(){
 clearTimeout(timer);
 sandbox?.port.close();
 sandbox?.frame.remove();
 sandbox=null;
}
async function renderer(){
 if(sandbox)return sandbox;
 const response=await fetch(new URL('./mermaid.min.js',import.meta.url));
 if(!response.ok)throw Error('Mermaid asset unavailable');
 const library=await response.text();
 const frame=document.createElement('iframe');
 frame.sandbox='allow-scripts';
 frame.tabIndex=-1;
 frame.setAttribute('aria-hidden','true');
 frame.style.cssText='position:fixed;left:-3000px;top:0;width:1200px;height:800px;opacity:0;pointer-events:none;border:none';
 const nonce=crypto.randomUUID().replaceAll('-','');
 const policy="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; base-uri 'none'; form-action 'none'";
 frame.srcdoc='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><body><script nonce="'+nonce+'">('+sandboxRenderer.toString()+')()</script>';
 const {port1,port2}=new MessageChannel();
 frame.onload=()=>frame.contentWindow?.postMessage(library,'*',[port2]);
 document.body.append(frame);
 sandbox={frame,port:port1};
 return sandbox;
}
function render(source,dark){
 const key=(dark?'d':'l')+source;
 if(cache.has(key))return cache.get(key);
 const result=queue.then(async()=>{
  clearTimeout(timer);
  const {port}=await renderer();
  return new Promise((resolve,reject)=>{
   timer=setTimeout(()=>{resetRenderer();reject(Error('Mermaid timeout'));},12000);
   port.onmessage=({data})=>{
    clearTimeout(timer);
    timer=setTimeout(resetRenderer,90000);
    port.onmessage=null;
    if(!data.svg||data.svg.length>4000000)reject(Error('Invalid Mermaid drawing'));
    else resolve(data);
   };
   port.postMessage({source,dark});
  });
 });
 queue=result.catch(()=>cache.delete(key));
 cache.set(key,result);
 if(cache.size>8)cache.delete(cache.keys().next().value);
 return result;
}
function isDark(){
 return getComputedStyle(document.documentElement).colorScheme==='dark';
}
function action(parent,title,path,callback){
 const node=document.createElement('button');
 node.type='button'; node.title=title; node.setAttribute('aria-label',title);
 if(path)node.innerHTML='<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
 node.onclick=callback;parent.append(node);
 return node;
}
function viewer(container,url,width,height,full,expand){
 const panel=document.createElement('div');
 panel.className='diagramPanel';
 const bar=document.createElement('div');
 bar.className='diagramBar';
 const area=document.createElement('div');
 area.className='diagramView';area.tabIndex=0;
 area.setAttribute('role','region');area.setAttribute('aria-label','모식도');
 const image=document.createElement('img');
 image.draggable=false; image.alt='Mermaid 모식도';image.src=url;
 // Keep the viewport independent of zoom so the surrounding chat does not
 // reflow. The canvas owns native scrollbars; the SVG only gets a transform.
 const canvas=document.createElement('div');
 canvas.className='diagramCanvas';
 image.style.width=width+'px';
 image.style.height=height+'px';
 canvas.append(image);area.append(canvas);
 let fit=1,min=.15,shown=0,target=1,auto=true,anchor,frame=0,drag;
 let left=0,top=0,viewWidth=0,viewHeight=0,lastLimit;
 const clamp=value=>Math.max(min,Math.min(4,value));
 function schedule(){
  if(!frame)frame=requestAnimationFrame(paint);
 }
 function zoom(factor,event){
  auto=false;
  target=clamp(target*factor);
  anchor=event?{x:event.clientX,y:event.clientY}:null;
  schedule();
 }
 function reset(){
  auto=true;target=fit;anchor=null;
  schedule();
 }
 function paint(){
  frame=0;
  const w=area.clientWidth,h=area.clientHeight;
  if(!w||!h)return;
  if(shown===target&&w===viewWidth&&h===viewHeight&&!auto)return;
  let x=w/2,y=h/2;
  if(anchor){
   const rect=area.getBoundingClientRect();
   x=Math.min(w,Math.max(0,(anchor.x-rect.left)*area.offsetWidth/rect.width));
   y=Math.min(h,Math.max(0,(anchor.y-rect.top)*area.offsetHeight/rect.height));
  }
  const sx=(area.scrollLeft+x-left)/(shown||1);
  const sy=(area.scrollTop+y-top)/(shown||1);
  viewWidth=w;viewHeight=h;shown=target;
  const scaledWidth=width*shown,scaledHeight=height*shown;
  left=Math.max(10,(w-scaledWidth)/2);
  top=Math.max(10,(h-scaledHeight)/2);
  canvas.style.width=Math.ceil(scaledWidth+20)+'px';
  canvas.style.height=Math.ceil(scaledHeight+20)+'px';
  image.style.transform='translate('+left+'px,'+top+'px) scale('+shown+')';
  const label=Math.round(shown*100)+'%';
  if(percent.textContent!==label)percent.textContent=label;
  minus.disabled=shown<=min+.0001;plus.disabled=shown>=4;
  // All geometry reads above precede the writes. No scrollWidth/height readback.
  area.scrollTo(auto?0:left+sx*shown-x,auto?0:top+sy*shown-y);
 }
 function resize(){
  const w=area.clientWidth,h=area.clientHeight;
  if(!w)return;
  const limit=full?h:parseFloat(getComputedStyle(area).maxHeight);
  if(shown&&w===viewWidth&&h===viewHeight&&lastLimit===limit)return;
  lastLimit=limit;
  const vertical=limit>20?(limit-20)/height:1;
  fit=Math.max(.005,Math.min(1,(w-20)/width,full?vertical:Math.max(.65,vertical)));
  min=Math.min(.15,fit);
  if(!full)area.style.height=Math.max(72,Math.ceil(height*fit)+20)+'px';
  if(auto)target=fit;
  else target=clamp(target);
  anchor=null;
  if(!shown)paint();
  else schedule();
 }
 const minus=action(bar,'축소','M4 10h12',()=>zoom(.8));
 const percent=action(bar,'너비에 맞추기','',reset);
 const plus=action(bar,'확대','M4 10h12M10 4v12',()=>zoom(1.25));
 action(bar,full?'전체 화면 닫기':'전체 화면으로 보기',full?'M5 5l10 10M15 5L5 15':'M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5',expand);
 panel.append(bar,area);
 container.replaceChildren(panel);
 panel.addEventListener('wheel',e=>{
  if(!(e.ctrlKey||e.metaKey))return;
  if(e.cancelable)e.preventDefault();
  e.stopPropagation();
  if(!e.deltaY)return;
  const units=e.deltaMode===1?32:e.deltaMode===2?240:1;
  const pixels=Math.max(-320,Math.min(320,e.deltaY*units));
  zoom(Math.exp(-pixels*.0018),e);
 },{passive:false});
 panel.onkeydown=e=>{
  if(!(e.ctrlKey||e.metaKey)||e.altKey||e.isComposing)return;
  if(['+','='].includes(e.key)||e.code==='NumpadAdd')zoom(1.25);
  else if(e.key==='-'||e.code==='NumpadSubtract')zoom(.8);
  else if(e.key==='0'||e.code==='Numpad0')reset();
  else return;
  e.preventDefault();e.stopPropagation();
 };
 area.onpointerdown=e=>{
  if(e.pointerType!=='mouse'||e.button!==0||e.offsetX>=area.clientWidth||e.offsetY>=area.clientHeight)return;
  drag=[e.clientX+area.scrollLeft,e.clientY+area.scrollTop];
  area.setPointerCapture(e.pointerId);
 };
 area.onpointermove=e=>{
  if(drag)area.scrollTo(drag[0]-e.clientX,drag[1]-e.clientY);
 };
 area.onlostpointercapture=()=>drag=null;
 const observer=new ResizeObserver(resize);
 observer.observe(area);
 resize();
 function dispose(){
  observer.disconnect();cancelAnimationFrame(frame);
 }
 dispose.recolor=(next,w,h)=>{
  image.src=next;
  if(width===w&&height===h)return;
  width=w;height=h;
  image.style.width=w+'px';image.style.height=h+'px';
  viewWidth=0;resize();
 };
 return dispose;
}

function styles(doc){
 if(doc.getElementById('agentDiagramStyle'))return;
 const style=doc.createElement('link');
 style.id='agentDiagramStyle';style.rel='stylesheet';style.href=new URL('./diagram.css',import.meta.url).href;
 doc.head.append(style);
}
export function mountDiagram(container,source){
 styles(document);
 let disposed=false,inline,expanded,modal,objectUrl,revision=0;
 const placeholder=document.createElement('div');
 placeholder.className='diagramMessage';placeholder.setAttribute('role','status');
 placeholder.textContent='모식도를 그리는 중…';
 container.replaceChildren(placeholder);
 function close(){
  expanded?.();expanded=null;
  modal?.remove();modal=null;
 }
 let renderedDark,diagramWidth,diagramHeight;
 async function draw(){
  const dark=isDark();
  // A font change or a second event for the same palette must not
  // replace the interactive viewer, close the modal or reset zoom.
  if(renderedDark===dark)return;
  renderedDark=dark;
  const current=++revision;
  try{
   if(!source||source.length>50000)throw Error('Size limit');
   const {svg,width,height}=await render(source,dark);
   if(disposed||current!==revision)return;
   const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
   const probe=new Image();
   probe.src=url;
   try{await probe.decode();}catch(error){URL.revokeObjectURL(url);throw error;}
   if(disposed||current!==revision){URL.revokeObjectURL(url);return;}
   const previous=objectUrl;
   objectUrl=url;diagramWidth=width;diagramHeight=height;
   if(inline){
    inline.recolor(url,width,height);
    expanded?.recolor(url,width,height);
    URL.revokeObjectURL(previous);
    return;
   }
   inline=viewer(container,url,width,height,false,()=>{
    if(modal)return;
    // Chat 2 lives in its own narrow frame. Expand across the entire workbench.
    const doc=window.top.document;
    styles(doc);
    modal=doc.createElement('dialog');
    modal.className='diagramModal';modal.setAttribute('aria-label','Mermaid 모식도');
    doc.body.append(modal);
    modal.onclose=close;
    expanded=viewer(modal,objectUrl,diagramWidth,diagramHeight,true,()=>modal.close());
    modal.showModal();
   });
  }catch{
   if(disposed||current!==revision)return;
   if(inline){renderedDark=undefined;return;}
   placeholder.textContent=source?.length>50000?'도식이 너무 길어 미리보기를 생략했습니다.':'모식도를 그릴 수 없습니다. 원문에서 Mermaid 문법을 확인하세요.';
   container.replaceChildren(placeholder);
  }
 }
 window.addEventListener('studioTheme',draw);
 window.addEventListener('pagehide',close);
 draw();
 return ()=>{
  disposed=true;inline?.();close();
  if(objectUrl)URL.revokeObjectURL(objectUrl);
  window.removeEventListener('studioTheme',draw);
  window.removeEventListener('pagehide',close);
 };
}
