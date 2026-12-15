import { shopStyles,shopHero } from "../../../src/lib/starter-art.ts";
import { createHash, randomBytes } from "node:crypto";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** This SQL stays private. A verified email alone is insufficient when Auth auto-confirms signups. */
export function templateStaffSql(ownerEmail: string) {
  const email = ownerEmail.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("A valid project-owner email is required for this template.");
  const code = randomBytes(24).toString("hex");
  const digest = createHash("sha256").update(code).digest("hex");
  return `
-- PRIVATE OWNER SETUP CODE: ${code}
-- Sign in with the confirmed Supabase Auth account for ${email.replace(/[\r\n]/g, "")}.
-- Enter this code once in the owner setup field. Never publish this migration.
create table if not exists public.kikoa_template_owner (
  singleton boolean primary key default true check(singleton),
  email text not null, setup_token_hash text
);
create table if not exists public.kikoa_staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check(role in ('owner','member')),
  created_at timestamptz not null default now()
);
create unique index if not exists kikoa_single_owner on public.kikoa_staff(role) where role='owner';
alter table public.kikoa_template_owner enable row level security;
alter table public.kikoa_staff enable row level security;
do $policy$ begin
  if not exists(select 1 from pg_policies where schemaname='public' and tablename='kikoa_template_owner' and policyname='kikoa_owner_database_admin') then
    create policy kikoa_owner_database_admin on public.kikoa_template_owner to postgres using(true) with check(true);
  end if;
  if not exists(select 1 from pg_policies where schemaname='public' and tablename='kikoa_staff' and policyname='kikoa_staff_database_admin') then
    create policy kikoa_staff_database_admin on public.kikoa_staff to postgres using(true) with check(true);
  end if;
end $policy$;
revoke all on public.kikoa_template_owner, public.kikoa_staff from public, anon, authenticated;
revoke all(singleton,email,setup_token_hash) on public.kikoa_template_owner from public, anon, authenticated;
revoke all(user_id,role,created_at) on public.kikoa_staff from public, anon, authenticated;
insert into public.kikoa_template_owner(singleton,email,setup_token_hash)
values(true,'${email.replaceAll("'", "''")}','${digest}') on conflict(singleton) do nothing;

create or replace function public.kikoa_is_staff() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.kikoa_staff s join auth.users u on u.id=s.user_id
    where s.user_id=auth.uid() and u.email_confirmed_at is not null);
$$;
revoke all on function public.kikoa_is_staff() from public, anon;
grant execute on function public.kikoa_is_staff() to authenticated;

create or replace function public.kikoa_claim_owner(p_setup_token text) returns boolean
language plpgsql security definer set search_path='' as $$
declare expected public.kikoa_template_owner%rowtype; uid uuid := auth.uid(); actual_email text;
begin
  if uid is null then raise exception 'Sign in first' using errcode='42501'; end if;
  select lower(email) into actual_email from auth.users where id=uid and email_confirmed_at is not null;
  select * into expected from public.kikoa_template_owner where singleton for update;
  if actual_email is null or actual_email is distinct from expected.email then
    raise exception 'Owner setup was not authorized' using errcode='42501';
  end if;
  if exists(select 1 from public.kikoa_staff where user_id=uid and role='owner') then return true; end if;
  if expected.setup_token_hash is null or p_setup_token is null or length(p_setup_token)<>48
    or encode(sha256(convert_to(p_setup_token,'UTF8')),'hex') is distinct from expected.setup_token_hash
    or exists(select 1 from public.kikoa_staff where role='owner') then
    raise exception 'Owner setup was not authorized' using errcode='42501';
  end if;
  insert into public.kikoa_staff(user_id,role) values(uid,'owner');
  update public.kikoa_template_owner set setup_token_hash=null where singleton;
  return true;
end;
$$;
revoke all on function public.kikoa_claim_owner(text) from public, anon;
grant execute on function public.kikoa_claim_owner(text) to authenticated;
`;
}

export function templateHtml(input: { id: string; title: string; subtitle: string; content: string; publicContent?: string }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(input.title)}</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f4f3ef;color:#18332c;font:16px/1.6 system-ui,sans-serif}header,main,footer{max-width:1120px;margin:auto;padding:28px 24px}header{display:flex;align-items:center;justify-content:space-between;gap:24px}h1{font-size:clamp(2rem,5vw,3.6rem);line-height:1.12;letter-spacing:-.045em;margin:8px 0 20px}h2{line-height:1.25;margin-top:0}p{max-width:75ch}a{color:#07664a}button,input,select,textarea{font:inherit}input,select,textarea{width:100%;padding:10px 12px;border:1px solid #aab9b1;border-radius:8px;background:white;color:#18332c}textarea{min-height:90px}label{display:block;font-weight:600;margin-bottom:12px}button{border:0;border-radius:8px;padding:10px 17px;background:#145b45;color:white;cursor:pointer}button.secondary{background:#e2ebe5;color:#18332c}button:disabled{opacity:.5;cursor:not-allowed}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,a:focus-visible{outline:3px solid #d27823;outline-offset:3px}section,.panel,article{background:#fff;border:1px solid #dce3dc;border-radius:14px;padding:24px;margin:20px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:20px}.row,.actions{display:flex;align-items:center;flex-wrap:wrap;gap:12px}.muted,small{color:#526c5f}.badge{display:inline-block;border-radius:100px;background:#e2ebe5;padding:3px 10px}.table-wrap{max-width:100%;overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:12px;border-bottom:1px solid #dce3dc;vertical-align:top;overflow-wrap:anywhere}th{font-size:.85em;color:#526c5f}fieldset{border:0;padding:0;margin:0;min-width:0}#template-status{padding:14px 18px;border-radius:8px;background:#e2ebe5;min-height:50px;overflow-wrap:anywhere}#template-status[data-error=true]{background:#ffe3df;color:#78291a}[hidden]{display:none!important}.auth-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px}footer{color:#526c5f;font-size:.88rem}@media(max-width:600px){header,main,footer{padding:20px 16px}section,.panel,article{padding:18px}th,td{padding:9px}.row>button{flex:1}}.two-column,.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:20px}.metrics strong{display:block;font-size:1.65rem}.record-list article{padding:16px}.record-list h3{margin-top:0}.record-list button{margin:4px 8px 4px 0}
body{--brand:#0b625c;--tint:#e4f3ef;background:#f5f7fa;color:#132b35;overflow-wrap:anywhere}
body[data-template=soko]{--brand:#77391e;--tint:#f5e5d7;background:#fffbf5;color:#342219}
body[data-template=relay]{--brand:#2154aa;--tint:#e3edff}
body[data-template=flowdesk]{--brand:#5443b0;--tint:#eeeaff}
body[data-template=payline]{--brand:#125d7c;--tint:#e1f0f9}
header{padding-block:18px;border-bottom:1px solid #16213c17;gap:10px}
header strong{font-size:clamp(18px,3vw,24px);letter-spacing:-.04em}
header strong:before{content:"";display:inline-block;background:var(--brand);width:15px;height:15px;border-radius:5px 0;margin-right:8px}
header button{font-size:14px;flex-shrink:0}
button{background:var(--brand)}button.secondary,.badge,#template-status{background:var(--tint);color:var(--brand)}
section,.panel,article{box-shadow:0 4px 20px #142e4906;border-color:#1828431c}
.metrics strong{color:var(--brand);letter-spacing:-.035em}
:where(label,input,select,textarea,button,article,section,.grid>*){min-width:0;max-width:100%}
details summary{cursor:pointer;color:var(--brand);padding:10px 0}
#staff-login .row{margin-top:16px}
${input.id==="soko"?shopStyles:""}
</style></head>
<body data-template="${escapeHtml(input.id)}"><header><strong>${escapeHtml(input.title)}</strong><button id="staff-access" type="button" class="secondary">Staff access</button></header><main>${input.id==="soko"?shopHero(false,"Furniture for slower living."):"<h1>"+escapeHtml(input.title)+"</h1>"}<p>${escapeHtml(input.subtitle)}</p><p id="template-status" role="status" aria-live="polite">Checking database connection…</p>
<fieldset id="template-fields" disabled><div id="public-content">${input.publicContent ?? ""}</div>
<section id="staff-auth"><h2>Staff access</h2><p>Use your confirmed account for this workspace. New accounts receive no staff permissions automatically.</p><form id="staff-login"><div class="auth-grid"><label>Email<input id="staff-email" name="email" type="email" maxlength="254" autocomplete="username" required></label><label>Password<input id="staff-password" name="password" type="password" minlength="8" maxlength="128" autocomplete="current-password" required></label></div><details><summary>First owner setup</summary><p>Copy the one-time owner setup code from the private migration in your KIKOA project. Only the configured owner can use it.</p><label>Owner setup code<input id="staff-setup-code" autocomplete="off" maxlength="48"></label></details><div class="row"><button type="submit">Sign in</button><button id="staff-signup" type="button" class="secondary">Create account</button></div></form><div id="staff-session" hidden><p id="staff-identity"></p><button id="staff-logout" type="button" class="secondary">Sign out</button></div></section>
<div id="staff-content" hidden>${input.content}</div></fieldset></main><footer>Workspace data is saved in its connected database. Staff sessions last for this page only.</footer><script type="module" src="./app.js"></script></body></html>`;
}

export const TEMPLATE_CORE = String.raw`import { SUPABASE_URL, SUPABASE_ANON_KEY } from './kikoa.config.js';
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));return value;}
export function savedRequestId(action){const fragment=new URLSearchParams(location.hash.slice(1));const id=fragment.get('kikoa_request:'+action)||(fragment.get('kikoa_action')===action?fragment.get('kikoa_request'):null);return id&&uuidPattern.test(id)?id:null;}
export function clearRequestId(action){const fragment=new URLSearchParams(location.hash.slice(1));fragment.delete('kikoa_request:'+action);fragment.delete('kikoa_fingerprint:'+action);if(fragment.get('kikoa_action')===action){fragment.delete('kikoa_request');fragment.delete('kikoa_fingerprint');fragment.delete('kikoa_action');}location.replace('#'+fragment.toString());}
export async function requestId(action,payload){
  const fragment=new URLSearchParams(location.hash.slice(1));
  const old=savedRequestId(action);const id=old||crypto.randomUUID();
  const encoded=JSON.stringify([SUPABASE_URL,document.body.dataset.template,action,id,canonical(payload)]);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(encoded)))).map(x=>x.toString(16).padStart(2,'0')).join('');
  if(id===old&&(fragment.get('kikoa_fingerprint:'+action)||(fragment.get('kikoa_action')===action?fragment.get('kikoa_fingerprint'):null))===hash)return id;
  const fresh=crypto.randomUUID();const source=JSON.stringify([SUPABASE_URL,document.body.dataset.template,action,fresh,canonical(payload)]);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source)))).map(x=>x.toString(16).padStart(2,'0')).join('');
  const current=new URLSearchParams(location.hash.slice(1));current.set('kikoa_request:'+action,fresh);current.set('kikoa_fingerprint:'+action,digest);current.set('kikoa_request',fresh);current.set('kikoa_fingerprint',digest);current.set('kikoa_action',action);location.replace('#'+current.toString());return fresh;
}
export function createTemplateApp(options={}){
  let auth=null,busy=false,configured=false,refreshing=null;
  const status=document.querySelector('#template-status'),fields=document.querySelector('#template-fields');
  const login=document.querySelector('#staff-login'),staff=document.querySelector('#staff-content'),sessionPanel=document.querySelector('#staff-session');
  function message(text,isError=false){status.textContent=String(text);status.dataset.error=String(isError);}
  function clearSession(){auth=null;staff.hidden=true;sessionPanel.hidden=true;login.hidden=false;options.onLogout?.();}
  async function raw(path,init={}){
    if(!configured)throw new Error('Connect and migrate this workspace database before using the app.');
    const response=await fetch(SUPABASE_URL+path,{...init,headers:{apikey:SUPABASE_ANON_KEY,'content-type':'application/json',...init.headers},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
    let data=null;try{data=await response.json();}catch{if(response.status!==204)throw new Error('The server returned an invalid response. Retry the same action safely.');}
    if(!response.ok){if(response.status===401)clearSession();const code=data?.code;
      if(code==='42501'||response.status===403)throw new Error('This account is not authorized for that action.');
      if(code==='23505'||code==='40001'||code==='P0001'||code==='22023')throw new Error(typeof data?.message==='string'?data.message.slice(0,240):'The record changed. Refresh and try again.');
      throw new Error(response.status===401?'Sign in again to continue.':response.status===429?'Too many requests. Wait and retry.':'The request was not completed. Check the fields and retry.');}
    return data;
  }
  async function token(){
    if(!auth)throw new Error('Sign in with an authorized staff account.');
    if(Date.now()>auth.expiresAt-30000){
      if(!refreshing)refreshing=raw('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:JSON.stringify({refresh_token:auth.refresh_token})}).then(setAuth).catch(error=>{clearSession();throw error;}).finally(()=>{refreshing=null;});
      await refreshing;
    }
    return auth.access_token;
  }
  function setAuth(value){if(!value||typeof value.access_token!=='string'||typeof value.refresh_token!=='string'||!value.user?.id)throw new Error('Sign-in response could not be verified.');auth={...value,expiresAt:Date.now()+Math.max(30,Number(value.expires_in)||3600)*1000};}
  async function rpc(name,args={},settings={}){
    if(!/^[a-z][a-z0-9_]*$/.test(name))throw new Error('Invalid operation.');
    return raw('/rest/v1/rpc/'+name,{method:'POST',body:JSON.stringify(args),headers:settings.public?{}:{authorization:'Bearer '+await token()}});
  }
  async function list(path){if(!/^[a-z][a-z0-9_]*(?:\?[^#]*)?$/.test(path))throw new Error('Invalid data path.');return raw('/rest/v1/'+path,{headers:{authorization:'Bearer '+await token()}});}
  async function run(work){
    if(busy)return;busy=true;const buttons=[...document.querySelectorAll('button')].map(el=>[el,el.disabled]);buttons.forEach(([el])=>el.disabled=true);
    try{return await work();}catch(error){message(error instanceof Error?error.message:'The request was not completed. Retry safely.',true);}finally{busy=false;buttons.forEach(([el,disabled])=>el.disabled=disabled);}
  }
  async function activate(value){
    setAuth(value);const code=document.querySelector('#staff-setup-code').value.trim();
    try{if(code)await rpc('kikoa_claim_owner',{p_setup_token:code});if(await rpc('kikoa_is_staff')!==true)throw new Error('This account has no staff permission. Ask the workspace owner to grant access.');}
    catch(error){clearSession();throw error;}
    document.querySelector('#staff-password').value='';document.querySelector('#staff-setup-code').value='';login.hidden=true;staff.hidden=false;sessionPanel.hidden=false;
    document.querySelector('#staff-identity').textContent='Signed in as '+(value.user.email||'staff');message('Signed in.');await options.onReady?.();
  }
  document.querySelector('#staff-access').addEventListener('click',()=>document.querySelector('#staff-auth').scrollIntoView({block:'start',behavior:'smooth'}));
  login.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const email=document.querySelector('#staff-email').value.trim().toLowerCase(),password=document.querySelector('#staff-password').value;await activate(await raw('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email,password})}));});});
  document.querySelector('#staff-signup').addEventListener('click',()=>run(async()=>{
    if(!login.reportValidity())return;const email=document.querySelector('#staff-email').value.trim().toLowerCase(),password=document.querySelector('#staff-password').value;
    const result=await raw('/auth/v1/signup',{method:'POST',body:JSON.stringify({email,password})});
    if(result?.access_token)await activate(result);else{document.querySelector('#staff-password').value='';message('Check your email to confirm the account, then sign in here. Staff access still requires owner setup or an invitation.');}
  }));
  document.querySelector('#staff-logout').addEventListener('click',()=>run(async()=>{const access=auth?.access_token;clearSession();if(access)await raw('/auth/v1/logout',{method:'POST',headers:{authorization:'Bearer '+access}});message('Signed out.');}));
  const app={rpc,list,message,run,session:()=>auth?{user:auth.user}:null,ready:null};
  app.ready=Promise.resolve().then(async()=>{
    configured=typeof SUPABASE_URL==='string'&&typeof SUPABASE_ANON_KEY==='string'&&!!SUPABASE_ANON_KEY;
    if(configured){try{const url=new URL(SUPABASE_URL);configured=(url.protocol==='https:'||(['127.0.0.1','localhost'].includes(url.hostname)&&url.protocol==='http:'))&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/';}catch{configured=false;}}
    if(!configured){message('This workspace is not ready yet. Connect its database and apply the template migration in KIKOA.',true);return;}
    fields.disabled=false;message('Database connected. Sign in for staff access.');try{await options.onPublicReady?.();}catch(error){message(error.message,true);}
  });return app;
}
`;
