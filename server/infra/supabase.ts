import { providerError, unavailable } from "../http.ts";
import { userSecret } from "./integrations.ts";
import { oauthDevelopmentToken } from "./supabase-oauth.ts";

/**
 * Supabase Management API adapter (initial managed PostgreSQL provider).
 * Uses the customer's own personal access token; databases are created in their account.
 * Service-role keys and passwords are stored encrypted and never sent to the browser.
 */
const API = "https://api.supabase.com/v1";

type DatabaseTarget = { projectId:string; environment:string };
export async function managementToken(userId:string, ref:string, target?:DatabaseTarget) {
  if (!/^[a-z0-9]{20}$/.test(ref)) throw unavailable("Invalid Supabase project.");
  if (target?.environment==="development") {
    const oauth=await oauthDevelopmentToken(userId,target.projectId,ref);
    if(oauth)return {token:oauth,scoped:true};
  }
  const s=await userSecret(userId,"supabase");
  if(!s?.secret.token)throw unavailable("Connect Supabase for this environment before continuing.");
  return {token:s.secret.token,scoped:false};
}

async function send(path:string,token:string,init:RequestInit={}) {
  const res=await fetch(`${API}${path}`, {
    ...init,redirect:"error",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},
    signal:AbortSignal.timeout(60000),
  });
  if(!res.ok) {
    // Never surface provider bodies here; raw errors may contain SQL or credentials.
    await res.body?.cancel();
    throw providerError("Supabase",res.status,res.status===401||res.status===403 ? "Check the connection and granted permissions." : undefined);
  }
  return res.json();
}

async function sb(userId:string,path:string,init:RequestInit={}) {
  const s=await userSecret(userId,"supabase");
  if(!s?.secret.token)throw unavailable("Connect Supabase in Settings → Integrations for this action.");
  return send(path,s.secret.token,init);
}

async function existing(userId:string,ref:string,endpoint:"keys"|"query"|"health"|"backups",target?:DatabaseTarget, query?:{query:string;read_only?:boolean}) {
  const credential=await managementToken(userId,ref,target);
  if (credential.scoped && (endpoint==="health" || endpoint==="backups")) throw unavailable("This development grant does not manage backups or service settings.");
  return projectRequest(ref,endpoint,credential.token,query);
}

export function projectRequest(ref:string,endpoint:"keys"|"query"|"health"|"backups",token:string,query?:{query:string;read_only?:boolean}) {
  if(!/^[a-z0-9]{20}$/.test(ref))throw unavailable("Invalid Supabase project.");
  const suffix={keys:"/api-keys?reveal=false",query:"/database/query",health:"/health?services=db&services=rest&services=auth",backups:"/database/backups"}[endpoint];
  return send(`/projects/${ref}${suffix}`,token,query ? {method:"POST", body:JSON.stringify(query)} : {});
}

export const supabase = {
  organizations: (userId: string) => sb(userId, "/organizations"),
  createProject: (userId: string, body: { name: string; organization_id: string; region: string; db_pass: string }) =>
    sb(userId, "/projects", { method: "POST", body: JSON.stringify(body) }),
  getProject: (userId: string, ref: string) => sb(userId, `/projects/${ref}`),
  apiKeys: (userId: string, ref: string) => sb(userId, `/projects/${ref}/api-keys`),
  maskedApiKeys: (userId:string,ref:string,target?:DatabaseTarget) => existing(userId,ref,"keys",target),
  query: (userId:string,ref:string,query:string,target?:DatabaseTarget) => existing(userId,ref,"query",target,{query}),
  queryReadOnly: (userId:string,ref:string,query:string,target?:DatabaseTarget) => existing(userId,ref,"query",target,{query,read_only:true}),
  backups: (userId:string,ref:string,target?:DatabaseTarget) => existing(userId,ref,"backups",target),
  health: (userId:string,ref:string,target?:DatabaseTarget) => existing(userId,ref,"health",target),
};

export const INTROSPECT_SQL = `
select json_build_object(
 'tables', (select coalesce(json_agg(json_build_object('name', c.relname, 'rls', c.relrowsecurity,
   'columns', (select json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'nullable', not a.attnotnull) order by a.attnum)
      from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped),
   'policies', (select coalesce(json_agg(p.polname), '[]') from pg_policy p where p.polrelid = c.oid)
 ) order by c.relname), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'),
 'relationships', (select coalesce(json_agg(json_build_object('table', conrelid::regclass::text, 'references', confrelid::regclass::text, 'definition', pg_get_constraintdef(oid))), '[]') from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace),
 'indexes', (select coalesce(json_agg(json_build_object('table', tablename, 'name', indexname, 'definition', indexdef)), '[]') from pg_indexes where schemaname = 'public')
) as schema`;

export { isDestructive } from "./migration-guard.ts";
