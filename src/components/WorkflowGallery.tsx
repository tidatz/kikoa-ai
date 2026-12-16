import {useState} from "react";
import {Link} from "react-router";
import {workflowId,workflows,type Workflow} from "../lib/workflows";
import {Modal} from "./ui";
import {ArrowUpRight} from "lucide-react";
export default function WorkflowGallery({sw,choose,search,copyLocked,copyLabel,copyReady}:{sw:boolean;choose:(id:string)=>void;search:string;copyLocked:boolean;copyLabel:string;copyReady:boolean}){
 const [w,open]=useState<Workflow>();
 const items=workflows.filter(x=>x.join(" ").toLowerCase().includes(search.trim().toLowerCase()));
 if(!items.length)return null;
 return <section className="kw-section">
  <h2>{sw?"Mifumo ya kusimamia rekodi":"Record management systems"}</h2>
  <p>{sw?"Kila template ina hifadhi binafsi ya rekodi. Inahitaji kifurushi chenye database na usanidi wa Supabase.":"Each template includes private record storage. Requires a plan with database access and Supabase setup."}</p>
  <div className="kw-list">{items.map(x=><button key={x[0]} onClick={()=>open(x)}><strong>{x[0]} <ArrowUpRight size={16}/></strong><span>{x[3]} → {x[5]}</span></button>)}</div>
  {w&&<Modal open title={w[0]} onClose={()=>open(undefined)}><div className="kw-sample">
   <p>{sw?"Sehemu za rekodi":"Record fields"}: {w[1]} · {w[2]}</p>
   <p>{sw?"Hatua":"Stages"}: {w.slice(3,6).join(" → ")}</p>
   <p>{sw?"Unganisha Supabase na tumia migration kabla ya kuhifadhi rekodi halisi.":"Connect Supabase and apply the migration before storing live records."}</p>
   {copyLocked?<Link to="/pricing">{sw?"Angalia vifurushi vyenye database":"View plans with database access"}</Link>:<button disabled={!copyReady} onClick={()=>{choose(workflowId(w));open(undefined)}}>{copyLabel} <ArrowUpRight size={16}/></button>}
  </div></Modal>}
 </section>
}
