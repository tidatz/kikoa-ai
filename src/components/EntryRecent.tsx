import { useState } from "react";
import { ArrowUpRight, FolderKanban } from "lucide-react";
import { Link } from "react-router";
import { useApi } from "./ui";
import { ago } from "../lib/api";

type Project = { id: string; name: string; status: string; updatedAt?: string };

export default function EntryRecent({ enabled, sw=false }: { enabled: boolean;sw?:boolean }) {
  const { data, loading, error, reload } = useApi<Project[]>(enabled ? "/projects" : null);
  const [expanded, expand] = useState(false);
  const [search,query]=useState("");
  const [filter,select]=useState("all");
  const labels:Record<string,string>={draft:"Rasimu",planning:"Inapanga",plan_ready:"Mpango tayari",building:"Inajengwa",testing:"Inajaribiwa",ready_for_review:"Tayari kukaguliwa",failed:"Imeshindikana",published:"Imechapishwa"};
  const status=(s:string)=>sw && labels[s] || s.replaceAll("_"," ");
  if (!enabled) return null;
  const all = Array.isArray(data) ? data : [];
  const rows=all.filter(p=>(filter==="all" || p.status===filter) && p.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="k-recent" id="recent" aria-labelledby="k-recent-title">
    <div className="k-recent-head">
      <h2 id="k-recent-title">{sw?"Project zako":"Your projects"} <small>{all.length}</small></h2>
      {rows.length > 4 && <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? (sw?"Onyesha chache":"Show fewer") : (sw?"Ona zote":"View all")}</button>}
    </div>
    {all.length>0 && <div className="kw-tools">
      <input type="search" aria-label={sw?"Tafuta project":"Search projects"} placeholder={sw?"Tafuta project":"Search projects"} value={search} onChange={e=>query(e.target.value)}/>
      <select aria-label={sw?"Hali ya project":"Project status"} value={filter} onChange={e=>select(e.target.value)}>
        <option value="all">{sw?"Hali zote":"All statuses"}</option>
        {[...new Set(all.map(p=>p.status))].sort().map(s=><option value={s} key={s}>{status(s)}</option>)}
      </select>
    </div>}
    {error ? <p className="k-recent-empty" role="alert">{sw?"Project hazijapakiwa.":"Couldn’t load projects."} <button type="button" onClick={() => reload()}>{sw?"Jaribu tena":"Retry"}</button></p>
      : loading && !data ? <p className="k-recent-empty" role="status">{sw?"Inapakia project zako…":"Loading your projects…"}</p>
      : !rows.length ? <p className="k-recent-empty">{all.length?(sw?"Hakuna project inayolingana.":"No matching projects."):(sw?"Project yako ya kwanza itaonekana hapa.":"New projects will appear here after you send your first message.")}</p>
      : <ul className="k-recent-grid">
        {(expanded ? rows : rows.slice(0, 4)).map(p => <li key={p.id}><Link to={`/app/projects/${encodeURIComponent(p.id)}`}>
          <span className="k-recent-icon"><FolderKanban size={18} aria-hidden /></span>
          <span className="k-recent-label"><strong>{p.name}</strong><small>{status(p.status)}{p.updatedAt ? ` · ${ago(p.updatedAt)}` : ""}</small></span>
          <ArrowUpRight size={16} aria-hidden />
        </Link></li>)}
      </ul>}
  </section>;
}
