/** Gallery uses in-memory data. A copied project only uses its own configured database. */
export function barazaPage(demo = false) {
  return `<!doctype html>
<html lang="sw"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Baraza · Jamii</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f5f1;color:#17382e;font:16px/1.5 system-ui}
main{max-width:650px;margin:auto;padding:22px 16px}header,nav,form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
header{justify-content:space-between}h1{font-size:30px;letter-spacing:-1.6px;margin:0}small{color:#50645b;overflow-wrap:anywhere}
button,input,textarea{font:inherit;padding:11px 14px;border:1px solid #c6d3c8;border-radius:12px;max-width:100%}
button{background:white;color:inherit;cursor:pointer;font-weight:600}button[aria-pressed=true],button[type=submit]{background:#135844;color:white}
button:disabled{opacity:.5}input,textarea{flex:1 1 200px;min-width:0}textarea{width:100%;resize:vertical}
nav{margin:20px 0}article,form{background:white;border:1px solid #d9e2da;border-radius:18px;padding:16px;margin:12px 0}
article p{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}#notice{color:#854522}#identity{display:block;margin:10px 0}
[hidden]{display:none}#peer{width:100%}#more{margin-bottom:20px}
body{background:#eff3f7;color:#122c32}main{max-width:740px}
header{padding:18px 22px;background:#093d41;border-radius:22px;color:#fff}
h1:before{content:"";display:inline-block;width:23px;height:21px;border-radius:60% 60% 60% 0;background:#96e8bc;margin-right:11px}
#notice{font-size:14px;line-height:1.5}#identity:empty{display:none}
nav{border-bottom:1px solid #c3d4d8;margin-bottom:14px;gap:6px}
nav button{border:0;background:transparent;border-bottom:3px solid transparent;border-radius:0;padding:12px 10px;font-size:14px}
nav button[aria-pressed=true]{background:transparent;color:#07524b;border-color:#078576}
article,form{border:1px solid #d4e2e6;box-shadow:0 3px 12px #1e414906}
article small{display:flex;align-items:center;gap:9px;font-weight:600;color:#356163}
article small:before{content:"";border-radius:50%;width:28px;height:28px;flex:none;background:linear-gradient(145deg,#92d8c5,#477b87)}
#send textarea{background:#f3f7f8;border:1px solid transparent}
button[type=submit]{background:#0a635c}
@media(max-width:480px){#send button{width:100%}#send textarea{flex-basis:100%}nav{gap:0}}
</style></head><body><main><header><h1>Baraza</h1><button id="out" hidden>Toka</button></header>
<small id="identity"></small><p role="status" id="notice">${demo ? "Mfano tu · Ujumbe unabaki hapa hadi ufunge." : "Inaunganisha… Ikiwa inakwama, hakiki muunganisho wa Supabase."}</p>
<form id="auth" hidden><input type="email" autocomplete="email" aria-label="Barua pepe" placeholder="Barua pepe" required>
<input type="password" autocomplete="current-password" aria-label="Nenosiri" minlength="8" placeholder="Nenosiri" required>
<button type="submit">Ingia</button><button type="submit" value="join">Jisajili</button></form>
<section id="room" ${demo?"":"hidden"}><nav><button id="feed" aria-pressed="true">Jamii</button><button id="dm" aria-pressed="false">Ujumbe binafsi</button></nav>
<input id="peer" aria-label="Kitambulisho cha mpokeaji" hidden placeholder="Bandika kitambulisho cha mpokeaji">
<form id="send"><textarea maxlength="2000" rows="2" aria-label="Ujumbe" required placeholder="Shiriki wazo lako…"></textarea><button type="submit">Chapisha</button></form>
<div id="list"></div><button id="more" hidden>Onyesha zaidi</button></section></main>
${demo ? '<script type="module">'+barazaClient(true)+'</script>' : '<script type="module" src="./baraza.js"></script>'}</body></html>`;
}

export function barazaClient(demo = false) {
  return (demo ? "const db=null, demo=true, table=null;" : `
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./kikoa.config.js";
const demo=false, table="baraza_entries";
const db=SUPABASE_URL && SUPABASE_ANON_KEY
  ? (await import("https://esm.sh/@supabase/supabase-js@2")).createClient(SUPABASE_URL,SUPABASE_ANON_KEY)
  : null;`) + `
const $=id=>document.getElementById(id);
const note=t=>$("notice").textContent=t;
const box=document.querySelector("textarea");
const sample="00000000-0000-4000-8000-000000000002";
const rows=demo?[{sender:sample,recipient:null,body:"Karibu Baraza! Unajenga nini wiki hii?",created_at:new Date()}]:[];
let uid="",direct=false,epoch=0,limit=30,busy=false,loading=0;
const valid=id=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
function target(){return direct?$("peer").value.trim().toLowerCase():null}
function reset(){
  epoch++;limit=30;$("list").replaceChildren();$("more").hidden=true;
  if(!demo)note("");
}
async function refresh(){
  const peer=target();
  if(!uid || (direct && (!valid(peer)||peer===uid)))return;
  const stamp=++epoch;loading=stamp;
  try{
    let data;
    if(demo)data=rows.filter(r=>r.recipient===peer).slice(0,limit+1);
    else{
      let q=db.from(table).select("id,sender,recipient,body,created_at");
      q=direct?q.or("and(sender.eq."+uid+",recipient.eq."+peer+"),and(sender.eq."+peer+",recipient.eq."+uid+")"):q.is("recipient",null);
      const result=await q.order("created_at",{ascending:false}).order("id",{ascending:false}).limit(limit+1);
      if(result.error)throw result.error;
      data=result.data;
    }
    if(stamp!==epoch)return;
    const cards=data.slice(0,limit).map(r=>{
      const card=document.createElement("article"),label=document.createElement("small"),body=document.createElement("p");
      label.textContent=(r.sender===uid?"Mimi":demo?"Amani · Mfano":r.sender)+" · "+new Date(r.created_at).toLocaleString("sw-TZ");
      body.textContent=r.body;card.append(label,body);return card;
    });
    $("list").replaceChildren(...(cards.length?cards:["Hakuna ujumbe bado."]));
    $("more").hidden=data.length<=limit;
    if($("notice").textContent.startsWith("Imeshindwa kusoma"))note("");
  }catch{if(stamp===epoch)note("Imeshindwa kusoma. Hakiki mtandao na migration ya Baraza.");}
  finally{if(loading===stamp)loading=0}
}
function mode(value){
  if(value===direct&&!$("room").hidden&&box.value)return;
  reset();direct=value;box.value="";$("peer").hidden=!direct;
  $("feed").setAttribute("aria-pressed",String(!direct));$("dm").setAttribute("aria-pressed",String(direct));
  box.placeholder=direct?"Andika ujumbe binafsi…":"Shiriki wazo lako…";
  $("send").querySelector("button").textContent=direct?"Tuma":"Chapisha";
  if(direct&&demo)$("peer").value=sample;
  void refresh();
}
// Reload through the scoped query. Never render a channel payload directly.
let channel=null,live=false,timer,dirty=false;
function requestUpdate(){
  dirty=true;
  clearTimeout(timer);
  timer=setTimeout(()=>{
    if(!uid||document.hidden)return;
    if(loading||busy){requestUpdate();return}
    dirty=false;
    void refresh();
  },250);
}
function subscribe(){
  const previous=channel;
  channel=null;live=false;dirty=false;clearTimeout(timer);
  if(previous)void db.removeChannel(previous).catch(()=>{});
  if(!uid||!db)return;
  try {
    const current=db.channel("baraza-"+uid);
    channel=current;
    current.on("postgres_changes",{event:"INSERT",schema:"public",table},()=>{
      if(channel===current)requestUpdate();
    }).subscribe(status=>{
      if(channel!==current)return;
      live=status==="SUBSCRIBED";
      if(live)requestUpdate();
    });
  }catch{live=false}
}
function session(id){
  uid=id||"";$("room").hidden=!uid;$("auth").hidden=!!uid||demo||!db;$("out").hidden=!uid||demo;
  $("identity").textContent=uid&&!demo?"Kitambulisho changu · "+uid:"";
  box.value="";$("peer").value="";$("auth").reset();mode(false);
  if(!demo)setTimeout(subscribe,0);
}
$("feed").onclick=()=>mode(false);$("dm").onclick=()=>mode(true);
$("peer").oninput=()=>{reset();void refresh()};
$("more").onclick=()=>{limit+=30;void refresh()};
$("send").onsubmit=async e=>{
  e.preventDefault();
  const peer=target(),body=box.value.trim(),sender=uid;
  if(!sender||!body||busy)return;
  if(direct&&(!valid(peer)||peer===uid))return note("Weka kitambulisho sahihi cha mtu mwingine.");
  busy=true;const button=$("send").querySelector("button");button.disabled=true;
  try{
    const row={sender,recipient:peer,body};
    if(demo)rows.unshift({...row,created_at:new Date()});
    else{const result=await db.from(table).insert(row);if(result.error)throw result.error}
    if(uid===sender&&target()===peer){
      if(box.value.trim()===body)box.value="";
      if(!demo)note("");
      await refresh();
    }
  }catch{if(uid===sender)note("Ujumbe haujathibitishwa. Hakiki kabla ya kutuma tena.")}
  finally{busy=false;button.disabled=false}
};
$("auth").onsubmit=async e=>{
  e.preventDefault();
  const [email,password]=e.target.querySelectorAll("input");
  const join=e.submitter?.value==="join";
  try{
    const result=await db.auth[join?"signUp":"signInWithPassword"]({email:email.value.trim(),password:password.value});
    if(result.error)throw result.error;
    if(!result.data.session)note("Angalia barua pepe ili kuthibitisha akaunti.");
  }catch{note("Imeshindwa kuingia au kusajili. Hakiki taarifa zako.")}
  finally{password.value=""}
};
$("out").onclick=async()=>{try{if((await db.auth.signOut()).error)throw Error()}catch{note("Imeshindwa kutoka. Jaribu tena.")}};
if(demo)session("00000000-0000-4000-8000-000000000001");
else if(!db)note("Unganisha Supabase katika Databases na weka migration ya Baraza.");
else{
  db.auth.onAuthStateChange((event,s)=>{if(event==="INITIAL_SESSION"||(s?.user.id||"")!==uid)session(s?.user.id)});
  document.addEventListener("visibilitychange",()=>{if(uid&&!document.hidden)requestUpdate()});
  window.addEventListener("online",()=>{if(uid)requestUpdate()});
  let ticks=0;
  setInterval(()=>{
    ticks++;
    if(uid&&!document.hidden&&!busy&&!loading&&(!live||dirty||ticks%6===0))void refresh();
  },5000);
}`;
}
