import {useState} from "react";
import {workflowId,component,workflows,type Format,type Workflow} from "../lib/workflows";
import {Modal} from "./ui";
import {Download,ArrowUpRight} from "lucide-react";
function Sample({w,sw,use}:{w:Workflow;sw:boolean;use:()=>void}){
  const [a,A]=useState(""),[b,B]=useState(""),[q,Q]=useState("");
  const [rows,set]=useState<{a:string;b:string;stage:number}[]>([]);
  const [fmt,format]=useState<Format>("React");
  const expense=w[2]==="Amount in TZS";
  const stage=w.slice(3,6);
  const filename=fmt==="Next.js"?"page.jsx":fmt==="Expo"?"App.js":"App.jsx";
  function download(){
    const url=URL.createObjectURL(new Blob([component(w,fmt)],{type:"text/plain"}));
    const link=document.createElement("a");link.href=url;link.download=filename;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <div className="kw-sample">
    <p>{sw?"Jaribio la muda. Tumia taarifa za mfano pekee.":"Session demo. Use sample data only."}</p>
    <form onSubmit={e=>{e.preventDefault();if(!a.trim()||!b.trim())return;set(old=>[...old,{a:a.trim(),b:b.trim(),stage:0}]);A("");B("")}}>
      <input aria-label={w[1]} placeholder={w[1]} required maxLength={120} value={a} onChange={e=>A(e.target.value)}/>
      <input aria-label={w[2]} placeholder={w[2]} required maxLength={120} inputMode={expense?"numeric":"text"} pattern={expense?"[1-9][0-9]{0,11}":undefined} value={b} onChange={e=>B(e.target.value)}/>
      <button>{sw?"Ongeza":"Add"}</button>
    </form>
    {expense&&<strong>{rows.filter(r=>r.stage>0).reduce((s,r)=>s+Number(r.b),0).toLocaleString()} TZS</strong>}
    {rows.length>0&&<input placeholder={sw?"Tafuta":"Search"} aria-label="Search records" value={q} onChange={e=>Q(e.target.value)}/>}
    {rows.map((r,i)=>(r.a+" "+r.b).toLowerCase().includes(q.toLowerCase())&&<div className="kw-row" key={i}>
      <span>{r.a} · {r.b}</span><select aria-label="Status" value={r.stage} onChange={e=>set(rows.map((x,k)=>k===i?{...x,stage:Number(e.target.value)}:x))}>{stage.map((s,n)=><option key={s} value={n}>{s}</option>)}</select>
    </div>)}
    <hr/>
    <p>{sw?"Pakua component ya kuanzia. Inahitaji project ya framework husika. Haina database.":"Download a starter component for an existing framework project. In-memory data only."}</p>
    <div className="kw-row"><select aria-label="Framework" value={fmt} onChange={e=>format(e.target.value as Format)}><option>React</option><option>Next.js</option><option>Expo</option></select>
    <button onClick={download}><Download size={16}/> {filename}</button></div>
    <button onClick={use}>{sw?"Tumia template":"Use template"} <ArrowUpRight size={16}/></button>
  </div>
}
export default function WorkflowGallery({sw,choose,search}:{sw:boolean;choose:(idea:string)=>void;search:string}){
  const [w,open]=useState<Workflow>();
  const items=workflows.filter(x=>x.join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  if(!items.length)return null;
  return <section className="kw-section">
    <h2>{sw?"Jaribu kazi moja":"Try a workflow"}</h2>
    <p>{sw?"Nakili mfumo wa rekodi. Database inategemea kifurushi chako.":"Copy a record tracker to your projects. Database storage depends on your plan."}</p>
    <div className="kw-list">{items.map(x=><button key={x[0]} onClick={()=>open(x)}><strong>{x[0]} <ArrowUpRight size={16}/></strong><span>{x[3]} → {x[5]}</span></button>)}</div>
    {w&&<Modal open title={w[0]} onClose={()=>open(undefined)}><Sample w={w} sw={sw} use={()=>{choose(workflowId(w));open(undefined)}}/></Modal>}
  </section>
}
