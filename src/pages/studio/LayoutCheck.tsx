import {useEffect,useState} from "react";
import {api} from "../../lib/api";
import {pieces} from "../../lib/visual";

// Only inert, allowlisted layout nodes are reconstructed. No project scripts, URLs or form submissions.
const allowed=new Set("main nav header footer article aside section div form fieldset legend h1 h2 h3 h4 h5 h6 p a span small strong em b i label input textarea select option button table thead tbody tr th td ul ol li picture img hr br figure figcaption blockquote details summary".split(" "));
const attrs=new Set("class id style width height type placeholder for role aria-label aria-labelledby hidden alt".split(" "));
function render(doc:Document,source:string,css:string) {
  const template=document.createElement("template");
  const labels=pieces(source);
  if(labels.length>2500)throw Error("Too many items for the layout view.");
  let tagged=source;
  const marker="data-k"+crypto.randomUUID().replaceAll("-","");
  let cursor=0;
  tagged=labels.map((p,i)=>{
    const k=p.start+1+p.tag.length;
    const segment=source.slice(cursor,k)+" "+marker+'="'+i+'"';
    cursor=k;
    return segment;
  }).join("")+source.slice(cursor);
  template.innerHTML=tagged;
  const body=doc.body;
  body.replaceChildren();
  let count=0;
  function copy(from:Node,to:HTMLElement,depth:number){
    if(depth>60 || ++count>7000)throw Error("Page too complex for a layout check.");
    if(from.nodeType===3){to.append(doc.createTextNode(from.textContent??""));return}
    if(!(from instanceof HTMLElement))return;
    if(from.localName==="style"){
      const s=doc.createElement("style");s.textContent=from.textContent;to.append(s);return;
    }
    if(!allowed.has(from.localName))return;
    const child=doc.createElement(from.localName);
    for(const a of from.attributes)if(attrs.has(a.name)||a.name===marker)child.setAttribute(a.name,a.value);
    if(child.localName==="form")child.addEventListener("submit",e=>e.preventDefault());
    to.append(child);
    for(const n of from.childNodes)copy(n,child,depth+1);
  }
  const style=doc.createElement("style");
  style.textContent=css+"\n*{animation:none!important;transition:none!important}["+marker+"]{cursor:pointer!important}["+marker+"]:hover{outline:2px solid #7359ff!important}";
  body.append(style);
  for(const n of template.content.childNodes)copy(n,body,0);
  return marker;
}
const shell='<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><body></body>';
export default function LayoutCheck({source,path,id,paths,choose}:{source:string;path:string;id:string;paths:string[];choose:(i:number)=>void}){
 const [frame,attach]=useState<HTMLIFrameElement|null>(null);
 const [report,show]=useState("");
 const [loaded,ready]=useState(false);
 const [marker,setMarker]=useState("");
 useEffect(()=>{
   if(!frame||!loaded)return;
   const c=new AbortController();
   const run=async()=>{
     const doc=frame.contentDocument;if(!doc)return;
     const cssPaths=paths.filter(p=>p.endsWith(".css") && (source.includes(p)||source.includes(p.split("/").at(-1)!))).slice(0,3);
     const css=await Promise.all(cssPaths.map(p=>api.get<{content:string}>("/projects/"+id+"/files/content?path="+encodeURIComponent(p),c.signal)));
     if(c.signal.aborted)return;
     const attr=render(doc,source,css.map(x=>x.content).join("\n"));
     setMarker(attr);
     const notes:string[]=[];
     const previous=frame.style.cssText;
     try {
       frame.style.maxWidth="none";
       for(const w of [360,768,1280]){
         frame.style.width=w+"px";
         const measured=frame.offsetWidth;
         const root=doc.documentElement;
         notes.push(w+"px "+(measured!==w || root.clientWidth!==w?"unverified":root.scrollWidth>w?"overflow":"fits"));
       }
     } finally {
       frame.style.cssText=previous;
     }
     const unnamed=Array.from(doc.querySelectorAll("button,a,input,textarea,select")).filter(x=>!x.textContent?.trim()&&!x.getAttribute("aria-label")&&!x.getAttribute("aria-labelledby")&&!(x as HTMLInputElement).labels?.length&&x.getAttribute("type")!=="hidden").length;
     show(notes.join(" · ")+(unnamed?" · "+unnamed+" controls need label review":""));
   };
   run().catch(e=>{if(!c.signal.aborted)show(e.message)});
   return ()=>c.abort();
 },[frame,loaded,source,path,id,paths]);
 useEffect(()=>{
   const doc=frame?.contentDocument;if(!doc||!marker)return;
   const click=(e:MouseEvent)=>{
     e.preventDefault();
     const el=(e.target as Element)?.closest?.("["+marker+"]");
     if(el)choose(Number(el.getAttribute(marker)));
   };
   doc.addEventListener("click",click,true);
   return ()=>doc.removeEventListener("click",click,true);
 },[frame,marker,choose]);
 return <details open className="kv-layout"><summary>Page layout · {report||"Checking…"}</summary>
   <p>Tap text in the saved layout to select it. Only local styles and static markup are checked. Scripts, external media and form submissions are off.</p>
   <iframe title="Safe layout" sandbox="allow-same-origin" srcDoc={shell} ref={attach} onLoad={()=>ready(true)} style={{width:"100%",height:260,background:"white",borderRadius:10}}/>
 </details>
}
