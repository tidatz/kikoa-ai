import {templateStaffSql} from "./templates/shared.ts";

// Only new, owner-bound copies include these operations. The anonymous booking RPC stays unchanged.
export const deskSql=(email:string)=>templateStaffSql(email)+`
create table if not exists public.zuri_decisions(
 request_id uuid primary key references public.zuri_booking_requests(request_id),
 decision text not null check(decision in ('confirmed','declined','cancelled')),
 changed_at timestamptz not null default now()
);
alter table public.zuri_decisions enable row level security;
revoke all on public.zuri_decisions from public, anon, authenticated;
drop policy if exists desk_admin on public.zuri_decisions;
create policy desk_admin on public.zuri_decisions to postgres using(true) with check(true);

create or replace function public.zuri_desk(p_offset integer default 0)
returns table(id uuid, arrival date, departure date, guests smallint,room text,contact text,state text)
language plpgsql security definer set search_path='' as $$
begin
 if not public.kikoa_is_staff() then raise exception 'Staff only' using errcode='42501';end if;
 return query select b.request_id,b.arrival,b.departure,b.guests,b.room,b.contact,coalesce(d.decision,'pending')
 from public.zuri_booking_requests b left join public.zuri_decisions d on b.request_id=d.request_id
 order by b.created_at desc,b.request_id limit 25 offset greatest(0,p_offset);
end;$$;
create or replace function public.zuri_decide(p_id uuid,p_expected text,p_next text)
returns boolean language plpgsql security definer set search_path='' as $$
declare b public.zuri_booking_requests%rowtype; prior text;
begin
 if not public.kikoa_is_staff() then raise exception 'Staff only' using errcode='42501';end if;
 select * into strict b from public.zuri_booking_requests where request_id=p_id for update;
 perform pg_catalog.pg_advisory_xact_lock(1988073109,case when b.room='garden' then 2 else 3 end);
 select decision into prior from public.zuri_decisions where request_id=p_id;
 prior:=coalesce(prior,'pending');
 if prior is distinct from p_expected or p_next is null or not
 ((prior='pending' and p_next in ('confirmed','declined')) or (prior='confirmed' and p_next='cancelled'))
 then raise exception 'Refresh the booking status';end if;
 if p_next='confirmed' and exists(
  select 1 from public.zuri_booking_requests x join public.zuri_decisions d using(request_id)
  where x.room=b.room and d.decision='confirmed' and x.arrival<b.departure and b.arrival<x.departure
 ) then raise exception 'Room already confirmed for these dates';end if;
 insert into public.zuri_decisions(request_id,decision) values(p_id,p_next)
 on conflict(request_id) do update set decision=excluded.decision,changed_at=now();
 return true;
end;$$;
revoke all on function public.zuri_desk(integer),public.zuri_decide(uuid,text,text) from public,anon;
grant execute on function public.zuri_desk(integer),public.zuri_decide(uuid,text,text) to authenticated;
`;

export const deskHtml=`<details id="desk"><summary>Property staff · Reservations</summary>
<p>One Garden Room and one Ocean Suite. Confirming reserves those dates. Contact guests separately.</p>
<form id="staff"><label>Email<input type="email" required autocomplete="username"></label>
<label>Password<input type="password" minlength="8" required autocomplete="current-password"></label>
<label>First owner setup code<input type="password" maxlength="48" autocomplete="off"></label>
<button disabled aria-describedby="desk-note">Sign in</button><button disabled aria-describedby="desk-note" value="join">Register</button></form>
<p role="status" id="desk-note">Connect Supabase to use the staff desk.</p>
<button type="button" id="desk-retry" hidden>Retry loading staff desk</button>
<div hidden id="staff-tools"><button id="desk-refresh">Refresh</button> <button id="signout">Sign out</button>
<div id="reservations" class="list"></div>
<button id="prev">Previous</button> <button id="next">Next</button></div></details>`;

export const deskClient=`
async function openDesk(moduleUrl){
 const get=id=>document.getElementById(id), form=get("staff"), tools=get("staff-tools"), list=get("reservations");
 const report=value=>get("desk-note").textContent=value;
 form.querySelectorAll("button").forEach(b=>b.disabled=true);
 const {createClient}=await import(moduleUrl);
 const db=createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{auth:{persistSession:false,detectSessionInUrl:false}});
 let offset=0,loading=false;
 form.querySelectorAll("button").forEach(b=>b.disabled=false);
 report("Sign in with your confirmed staff account.");
 async function work(action){
   if(loading)return;
   loading=true;
   try{await action()}catch{report("Unable to complete the action. Verify access and refresh reservations.")}
   finally{loading=false}
 }
 async function loadDesk(){
   list.replaceChildren();
   const {data,error}=await db.rpc("zuri_desk",{p_offset:offset});
   if(error){tools.hidden=true;form.hidden=false;await db.auth.signOut({scope:"local"});throw error}
   form.hidden=true;tools.hidden=false;
   report(data.length?("Requests "+(offset+1)+"–"+(offset+data.length)):"No requests on this page.");
   get("prev").disabled=!offset;get("next").disabled=data.length<25;
   for(const row of data){
     const card=document.createElement("article");
     for(const value of [row.room+" · "+row.state,row.arrival+" → "+row.departure,row.guests+" guests",row.contact]){
       const line=document.createElement("strong");line.textContent=value;card.append(line);
     }
     const reference=document.createElement("small");
     reference.textContent="Reference: "+row.id;card.append(reference);
     for(const choice of row.state==="pending"?["confirmed","declined"]:row.state==="confirmed"?["cancelled"]:[]){
       const button=document.createElement("button");
       button.textContent=({confirmed:"Confirm stay",declined:"Decline request",cancelled:"Cancel reservation"})[choice];
       button.onclick=()=>work(async()=>{
         if(!confirm(button.textContent+" · "+row.arrival+"?"))return;
         const res=await db.rpc("zuri_decide",{p_id:row.id,p_expected:row.state,p_next:choice});
         await loadDesk();
         if(res.error||res.data!==true)report("Change not verified. Check overlaps and current status.");
       });
       card.append(button);
     }
     list.append(card);
   }
 }
 form.onsubmit=e=>{
   e.preventDefault();
   const joining=e.submitter?.value==="join";
   work(async()=>{
     const token=form.elements[2].value.trim();
     const credentials={email:form.elements[0].value.trim(),password:form.elements[1].value};
     form.reset();
     const {data,error}=await db.auth[joining?"signUp":"signInWithPassword"](credentials);
     if(error)throw error;
     if(!data.session){report("Check your email and sign in after confirmation.");return}
     if(token){
       const claim=await db.rpc("kikoa_claim_owner",{p_setup_token:token});
       if(claim.error){await db.auth.signOut({scope:"local"});throw claim.error}
     }
     offset=0;await loadDesk();
   });
 };
 get("desk-refresh").onclick=()=>work(loadDesk);
 get("prev").onclick=()=>work(async()=>{offset=Math.max(0,offset-25);await loadDesk()});
 get("next").onclick=()=>work(async()=>{offset+=25;await loadDesk()});
 get("signout").onclick=()=>work(async()=>{
   tools.hidden=true;list.replaceChildren();form.hidden=false;report("Signed out of desk.");
   await db.auth.signOut({scope:"local"});
 });
}
if(typeof document!=="undefined" && document.querySelector("#desk")){
 const desk=document.querySelector("#desk"), retry=document.querySelector("#desk-retry"), note=document.querySelector("#desk-note");
 const sdk="https://esm.sh/@supabase/supabase-js@2";
 let attempts=0, loading=false, initialized=false;
 async function loadStaffTools(){
   if(!desk.open||loading||initialized||attempts>=2||!SUPABASE_URL||!SUPABASE_ANON_KEY)return;
   loading=true;retry.hidden=true;desk.setAttribute("aria-busy","true");
   note.textContent="Loading staff desk…";
   try{
     // A failed module URL may be cached for this document. Give one explicit retry a fresh URL.
     await openDesk(attempts++===0?sdk:sdk+"?target=es2022");
     initialized=true;
   }catch{
     retry.hidden=attempts>=2;
     note.textContent=retry.hidden
       ?"Staff desk could not load. Reload this page to try again."
       :"Staff desk could not load. Check your connection and retry. No sign-in was attempted.";
   }finally{loading=false;desk.removeAttribute("aria-busy")}
 }
 desk.addEventListener("toggle",()=>{if(attempts===0)loadStaffTools()});
 retry.addEventListener("click",loadStaffTools);
 if(desk.open)loadStaffTools();
}
`;
