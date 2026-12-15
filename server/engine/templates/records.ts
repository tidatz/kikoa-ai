import {workflowId,type Workflow} from "../../../src/lib/workflows.ts";

export const recordsPath="supabase/migrations/0001_records.sql";
export const recordsSql=`begin;
create table if not exists public.kikoa_private_records(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  flow text not null check (length(flow) between 1 and 64),
  title text not null check (length(trim(title)) between 1 and 120),
  detail text not null check (length(trim(detail)) between 1 and 120),
  stage smallint not null default 0 check (stage between 0 and 2),
  created_at timestamptz not null default now(),
  check (flow <> 'flow-expense-log' or detail ~ '^[1-9][0-9]{0,11}$')
);
alter table public.kikoa_private_records enable row level security;
revoke all on public.kikoa_private_records from public,anon,authenticated;
grant select,insert(id,flow,title,detail),update(stage) on public.kikoa_private_records to authenticated;
drop policy if exists private_records_owner on public.kikoa_private_records;
create policy private_records_owner on public.kikoa_private_records for all to authenticated
 using(owner_id=auth.uid()) with check(owner_id=auth.uid());
create index if not exists private_records_recent on public.kikoa_private_records(owner_id,flow,created_at desc);
commit;`;

export function recordsBlueprint(w:Workflow,features:readonly string[]){
 const backend=features.includes("database"),key=workflowId(w);
 const techProfile=backend?"static-supabase":"static-web";
 const [name,first,second]=w,stages=w.slice(3,6);
 const expense=key==="flow-expense-log";
 const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}</title><style>
*{box-sizing:border-box;min-width:0}body{margin:0;color:#142440;background:#f4f6fb;font:16px/1.5 system-ui}
main{width:min(100%,960px);padding:clamp(16px,4vw,42px);margin:auto}
header{background:#142440;color:white;padding:24px;border-radius:20px}header small{color:#95e7cd}
h1{letter-spacing:-.04em;margin:6px 0;font-size:clamp(30px,5vw,48px)}
section,article,form{display:flex;align-items:end;gap:14px;flex-wrap:wrap;background:white;padding:18px;border:1px solid #dee4f0;border-radius:15px;margin:12px 0}
label,article span{display:grid;gap:6px;flex:1 1 190px;overflow-wrap:anywhere}
button,input,select{font:inherit;min-height:46px;padding:10px;border:1px solid #bcc9d9;border-radius:10px;max-width:100%}
button{background:#18594e;color:white;cursor:pointer;padding-inline:20px}
button:disabled{opacity:.55}#summary{font-weight:650;color:#165951}#notice{overflow-wrap:anywhere}
[hidden]{display:none!important}@media(max-width:540px){button,label,article select{width:100%}}
</style></head><body><main><header><small>${backend?"Private workspace":"Preview · temporary data"}</small><h1>${name}</h1></header>
<p id="notice" role="status">${backend?"Connect your Supabase database and apply the migration before signing in.":"Use sample data only. Reloading clears this preview."}</p>
${backend?'<form id="login" hidden><label>Email<input type="email" autocomplete="username" required></label><label>Password<input type="password" autocomplete="current-password" minlength="8" required></label><button>Sign in</button><button value="register">Create account</button></form><button hidden id="logout">Sign out</button>':""}
<div id="workspace" ${backend?"hidden":""}>
<form id="create"><label>${first}<input required maxlength="120"></label><label>${second}<input required maxlength="120" ${expense?'inputmode="numeric" pattern="[1-9][0-9]{0,11}"':second==="Visit date"?'type="date"':""}></label><button>Add</button></form>
<section><label>Search<input id="query" type="search"></label><label>Stage<select id="filter"><option value="">All stages</option>${stages.map((s,i)=>'<option value="'+i+'">'+s+'</option>').join("")}</select></label>
<button id="refresh">Refresh</button></section>
<p id="summary" role="status"></p><div id="rows"></div></div></main>`;
 const client=`${backend?'import {SUPABASE_URL,SUPABASE_ANON_KEY} from "./kikoa.config.js";':""}
const el=id=>document.getElementById(id);
const stages=${JSON.stringify(stages)},flow=${JSON.stringify(key)};
const note=message=>el("notice").textContent=message;
let db=null,rows=[],uid=null,epoch=0,busy=false;
function render(){
 const q=el("query").value.toLowerCase(),stage=el("filter").value;
 const visible=rows.filter(r=>(stage===""||Number(stage)===r.stage)&&(r.title+" "+r.detail).toLowerCase().includes(q));
 el("summary").textContent=visible.length+" records"+(flow==="flow-expense-log"?" · Spent TSh "+visible.filter(r=>r.stage>0).reduce((n,r)=>n+Number(r.detail),0).toLocaleString("en-TZ"):"");
 el("rows").replaceChildren(...visible.map(r=>{
   const card=document.createElement("article"),label=document.createElement("span"),select=document.createElement("select");
   label.textContent=r.title+" · "+r.detail;
   select.setAttribute("aria-label","Stage for "+r.title);
   stages.forEach((s,i)=>select.add(new Option(s,String(i))));
   select.value=String(r.stage);select.disabled=busy;
   select.onchange=()=>run(async current=>{
     const next=Number(select.value);
     if(db){
       const result=await db.from("kikoa_private_records").update({stage:next}).eq("id",r.id).eq("stage",r.stage).eq("owner_id",uid).select("id").single();
       if(result.error)throw Error("Record changed or unavailable. Refresh and retry.");
     }
     if(current===epoch)r.stage=next;
   });
   card.append(label,select);return card;
 }));
}
async function run(action){
 if(busy)return;
 const current=epoch;busy=true;
 el("create").querySelector("button").disabled=true;
 el("refresh").disabled=true;
 try{if(db)note("");await action(current)}
 catch{if(current===epoch)note("Could not complete this action. Refresh to check the latest records.")}
 finally{busy=false;el("create").querySelector("button").disabled=false;el("refresh").disabled=false;render()}
}
async function load(current){
 if(!db)return;
 const result=await db.from("kikoa_private_records").select("id,title,detail,stage").eq("owner_id",uid).eq("flow",flow).order("created_at",{ascending:false}).limit(500);
 if(result.error)throw result.error;
 if(current===epoch){rows=result.data;if(rows.length===500)note("Showing latest 500 records.")}
}
el("create").onsubmit=e=>{
 e.preventDefault();
 const form=e.currentTarget;
 const row={id:crypto.randomUUID(),title:form.elements[0].value.trim(),detail:form.elements[1].value.trim(),flow};
 if(!row.title||!row.detail)return;
 run(async current=>{
   if(db){
     const result=await db.from("kikoa_private_records").insert(row).select("id,title,detail,stage").single();
     if(result.error)throw result.error;
   }
   if(current===epoch){rows.unshift({...row,stage:0});form.reset()}
 });
};
el("query").oninput=render;el("filter").onchange=render;
el("refresh").onclick=()=>run(load);
render();
${backend?`
if(SUPABASE_URL&&SUPABASE_ANON_KEY){
 const {createClient}=await import("https://esm.sh/@supabase/supabase-js@2");
 db=createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{auth:{persistSession:false,detectSessionInUrl:false}});
 const login=el("login");
 db.auth.onAuthStateChange((event,session)=>{
   const next=session?.user?.id||null;
   login.hidden=!!next;el("workspace").hidden=el("logout").hidden=!next;
   if(uid===next)return;
   uid=next;epoch++;rows=[];el("create").reset();el("query").value="";el("filter").value="";render();
   if(uid)setTimeout(()=>run(load),0);else note("Signed out.");
 });
 login.hidden=false;note("Sign in to view your own records.");
 login.onsubmit=async e=>{
   e.preventDefault();
   const method=e.submitter?.value==="register"?"signUp":"signInWithPassword";
   const {data,error}=await db.auth[method]({email:login.elements[0].value.trim(),password:login.elements[1].value});
   login.reset();
   if(error)note("Unable to sign in or register. Check credentials and email confirmation.");
   else if(!data.session)note("Check your email to confirm your account, then sign in.");
 };
 el("logout").onclick=async()=>{const {error}=await db.auth.signOut({scope:"local"});if(error)note("Could not sign out. Close this tab.")};
}`:""}`;
 const files:Record<string,string>=backend?{"index.html":html+'<script type="module" src="./records.js"></script></body></html>',"records.js":client,[recordsPath]:recordsSql}:{"index.html":html+'<script>'+client+'</script></body></html>'};
 return {files,techProfile,settings:{starter:{id:"records",flow:key,version:1,backend:backend?"private-records":"none"}},
   requirements:{pages:[{name,path:"index.html"}],fields:[first,second],stages},
   architecture:{techProfile,database:{required:backend}},
   message:name+" copied. "+(backend?"Connect a dedicated development Supabase project and apply 0001_records.sql. Each account sees only its own records. Sign in again after reload.":"Temporary preview only. A database-enabled plan is required for durable records.")};
}
