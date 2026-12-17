import { providerError, unavailable } from "../http.ts";
import { userSecret } from "./integrations.ts";

/**
 * Supabase Management API adapter (initial managed PostgreSQL provider).
 * Uses the customer's own personal access token; databases are created in their account.
 * Service-role keys and passwords are stored encrypted and never sent to the browser.
 */
const API = "https://api.supabase.com/v1";

async function sb(userId: string, path: string, init: RequestInit = {}) {
  const s = await userSecret(userId, "supabase");
  if (!s) throw unavailable("Connect Supabase (personal access token) in Settings → Integrations to provision databases.");
  const res = await fetch(`${API}${path}`, {
    ...init, headers: { authorization: `Bearer ${s.secret.token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = { message: text }; }
  if (!res.ok) throw providerError("Supabase", res.status, json?.message ?? json?.error);
  return json;
}

export const supabase = {
  organizations: (userId: string) => sb(userId, "/organizations"),
  createProject: (userId: string, body: { name: string; organization_id: string; region: string; db_pass: string }) =>
    sb(userId, "/projects", { method: "POST", body: JSON.stringify(body) }),
  getProject: (userId: string, ref: string) => sb(userId, `/projects/${ref}`),
  apiKeys: (userId: string, ref: string) => sb(userId, `/projects/${ref}/api-keys`),
  maskedApiKeys: (userId: string, ref: string) => sb(userId, `/projects/${ref}/api-keys?reveal=false`),
  query: (userId: string, ref: string, query: string) => sb(userId, `/projects/${ref}/database/query`, { method: "POST", body: JSON.stringify({ query }) }),
  queryReadOnly: (userId: string, ref: string, query: string) => sb(userId, `/projects/${ref}/database/query`, { method: "POST", body: JSON.stringify({ query, read_only: true }) }),
  backups: (userId: string, ref: string) => sb(userId, `/projects/${ref}/database/backups`),
  health: (userId: string, ref: string) => sb(userId, `/projects/${ref}/health?services=db&services=rest&services=auth`),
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
