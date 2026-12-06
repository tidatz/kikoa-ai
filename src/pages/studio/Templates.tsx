import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowUpRight, LayoutTemplate, X } from "lucide-react";
import { api } from "../../lib/api";
import { ENTRY_TEMPLATES, type EntryTemplate } from "../../lib/entry-templates";
import { starterSource } from "../../lib/starter-source";
import "./StudioStarters.css";
export default function Templates() {
 const nav=useNavigate();
 const dialog=useRef<HTMLDialogElement>(null);
 const choice=useRef<{id:string;copyId:string}|null>(null);
 const guard=useRef(false);
 const [kind,setKind]=useState("All");
 const [selected,setSelected]=useState<EntryTemplate|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 function open(template:EntryTemplate){
   setSelected(template);setError("");choice.current={id:template.id,copyId:crypto.randomUUID()};
   dialog.current?.showModal();
 }
 async function copy() {
   if (!choice.current || guard.current) return;
   guard.current=true;setBusy(true);setError("");
   try {
     const {id,copyId}=choice.current;
     const r=await api.post<{project:{id:string}}>(`/starters/${id}/copy`,{copyId});
     nav(`/app/projects/${r.project.id}`);
   } catch(e) {setError(e instanceof Error?e.message:"Could not copy this template.");}
   finally {guard.current=false;setBusy(false);}
 }
 const filtered=ENTRY_TEMPLATES.filter(t=>kind==="All"||t.category===kind);
 return <section className="k-starters">
   <div className="k-starters-title"><LayoutTemplate size={23}/><span>Studio / Templates</span><h1>Start with a real project.</h1><p>Explore a working layout, copy it into your workspace, then tell KIKOA what to change.</p></div>
   <div className="k-starters-tabs" aria-label="Template categories">{["All","Websites","Apps"].map(k=><button key={k} type="button" aria-pressed={k===kind} onClick={()=>setKind(k)}>{k}</button>)}</div>
   <div className="k-starters-grid">{filtered.map(t=><button type="button" key={t.id} className="k-starters-card" onClick={()=>open(t)}>
     <iframe title="" aria-hidden="true" tabIndex={-1} loading="lazy" sandbox="" srcDoc={starterSource(t.id)} />
     <span><strong>{t.name}</strong><small>{t.kind}</small></span><ArrowUpRight size={17} aria-hidden />
   </button>)}</div>
   <dialog ref={dialog} className="k-starters-dialog" aria-labelledby="starter-title" onCancel={e=>{if(busy)e.preventDefault();}} onClose={()=>setSelected(null)}>
     {selected&&<><header><div><h2 id="starter-title">{selected.name}</h2><p>{selected.kind} · Interactive frontend</p></div><button type="button" aria-label="Close" onClick={()=>dialog.current?.close()} disabled={busy}><X size={23}/></button></header>
       <iframe title={selected.name+" live template preview"} sandbox="allow-scripts allow-forms" srcDoc={starterSource(selected.id)} />
       {error&&<p role="alert">{error}</p>}<footer><span>No AI Coins spent copying a starter. AI edits are priced separately.</span><button type="button" disabled={busy} onClick={copy}>{busy?"Copying…":"Use this template"}</button></footer>
     </>}
   </dialog>
 </section>;
}
