import LayoutCheck from "./LayoutCheck";
import {useEffect,useMemo,useState} from "react";
import {Modal} from "../../components/ui";
import {api} from "../../lib/api";
import {pieces,patchPiece} from "../../lib/visual";
import "./VisualStudio.css";

type Source={content:string;sha:string};
function decode(s:string){
  const t=document.createElement("textarea");
  t.innerHTML=s.replaceAll("<","&lt;");
  return t.value;
}
export default function VisualStudio({id,paths,allFiles,onSaved,onClose}:{id:string;paths:string[];allFiles:string[];onSaved:()=>void;onClose:()=>void}){
  const [path,select]=useState(paths.includes("index.html")?"index.html":paths[0]);
  const [source,setSource]=useState<Source>();
  const [index,pick]=useState(0);
  const [label,type]=useState<string|null>(null);
  const [color,tint]=useState("");
  const [size,scale]=useState(0);
  const [busy,save]=useState(false);
  const [error,fail]=useState("");
  const [revision,reload]=useState(0);
  const parts=useMemo(()=>pieces(source?.content??""),[source]);
  const item=parts[index];
  const dirty=label!==null||!!color||!!size;
  function discard(){return !busy && (!dirty || confirm("Discard your unsaved changes?"))}
  function reset(i:number){pick(i);type(null);tint("");scale(0);fail("")}
  useEffect(()=>{
    const c=new AbortController();
    api.get<Source>("/projects/"+id+"/files/content?path="+encodeURIComponent(path),c.signal)
      .then(f=>{if(!c.signal.aborted)setSource(f)}).catch(e=>{if(!c.signal.aborted)fail(e.message)});
    return ()=>c.abort();
  },[id,path,revision]);
  async function commit(){
    if(!source || !item || busy || !dirty)return;
    save(true);fail("");
    try{
      const content=patchPiece(source.content,item,label,color,size);
      await api.put("/projects/"+id+"/files",{path,content,expectedSha:source.sha});
      onSaved();
    }catch(e){fail((e as Error).message)}finally{save(false)}
  }
  return <Modal open wide onClose={()=>{if(discard())onClose()}} title="Visual editor">
    <div className="kv-editor">
      <select aria-label="Page" disabled={busy} value={path} onChange={e=>{if(discard()){reset(0);setSource(undefined);select(e.target.value)}}}>{paths.map(p=><option key={p}>{p}</option>)}</select>
      <p>Select static text below. This simplified view leaves the rest of your HTML intact.</p>
      {error && <p role="alert">{error} <button disabled={busy} onClick={()=>{if(discard()){reset(0);setSource(undefined);reload(r=>r+1)}}}>Reload file</button></p>}
      {!source && !error && <p role="status">Opening page…</p>}
      {source && !item && <p>No plain text found. Use the code editor for dynamic content.</p>}
      {source && <LayoutCheck id={id} path={path} source={source.content} paths={allFiles} choose={i=>{if(i!==index && parts[i] && discard())reset(i)}}/>}
      {item && <div className="kv-grid">
        <div className="kv-canvas" aria-label="Editable content">
          {parts.map((x,i)=><button key={x.start} disabled={busy} aria-pressed={index===i} data-tag={x.tag} onClick={()=>{if(i!==index && discard())reset(i)}}
            style={index===i?{color:color||undefined,fontSize:size||undefined}:undefined}>{index===i && label!==null?label:decode(x.text)}</button>)}
        </div>
        <div className="kv-properties">
          <label>Text · {item.tag}<textarea maxLength={1200} disabled={busy} rows={3} value={label??decode(item.text)} onChange={e=>type(e.target.value===decode(item.text)?null:e.target.value)}/></label>
          <div><label>Color<input type="color" disabled={busy} value={color||"#242554"} onChange={e=>tint(e.target.value)}/></label>
          <label>Size<select value={size} disabled={busy} onChange={e=>scale(+e.target.value)}>{[0,12,14,16,18,20,24,32,40,48,56,64,72].map(v=><option key={v} value={v}>{v?v+" px":"Original"}</option>)}</select></label></div>
          <p>Saving creates a checkpoint. The published site stays unchanged.</p>
          <div><button disabled={busy||!dirty} onClick={()=>reset(index)}>Reset</button><button disabled={busy||!dirty} onClick={commit}>{busy?"Saving…":"Save edit"}</button></div>
        </div>
      </div>}
    </div>
  </Modal>
}
