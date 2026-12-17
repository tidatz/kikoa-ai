import { Resolver } from "node:dns/promises";
import tls from "node:tls";
import { providerError, unavailable } from "../http.ts";
import { userSecret } from "./integrations.ts";
import { verifyDomainRecord } from "./dns-verification.ts";

const MULTI_LEVEL_SUFFIXES = ["co.tz", "ac.tz", "or.tz", "go.tz", "ne.tz", "sc.tz", "co.ke", "or.ke", "co.ug", "co.uk", "org.uk", "com.au", "co.za", "com.ng", "co.rw"];

export function apexOf(hostname: string) {
  const parts = hostname.split(".");
  const two = parts.slice(-2).join(".");
  return MULTI_LEVEL_SUFFIXES.includes(two) ? parts.slice(-3).join(".") : two;
}
export const isApex = (h: string) => apexOf(h) === h;

export function validHostname(h: string) {
  return /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/.test(h);
}

/** Hosting targets per provider. Netlify's documented load balancer IP is used for apex domains. */
export function routingTarget(provider: string, siteHost: string) {
  if (provider === "vercel") return { cname: "cname.vercel-dns.com", a: "76.76.21.21" };
  return { cname: siteHost, a: "75.2.60.5" };
}

export function requiredRecords(hostname: string, token: string, target: { cname: string; a: string }) {
  return [
    { type: "TXT", name: `_kikoa-challenge.${hostname}`, value: `kikoa-verify=${token}`, purpose: "ownership", ttl: 3600 },
    isApex(hostname)
      ? { type: "A", name: hostname, value: target.a, purpose: "routing", ttl: 3600 }
      : { type: "CNAME", name: hostname, value: target.cname, purpose: "routing", ttl: 3600 },
  ];
}

const resolver = new Resolver({ timeout: 4000, tries: 2 });
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

export async function inspectDNS(type:string,name:string) {
  try {
    if(type==="TXT")return {available:true,values:(await resolver.resolveTxt(name)).map(r=>r.join(""))};
    if(type==="CNAME")return {available:true,values:(await resolver.resolveCname(name)).map(v=>v.replace(/\.$/,"").toLowerCase())};
    if(type==="A")return {available:true,values:await resolver.resolve4(name)};
    if(type==="AAAA")return {available:true,values:await resolver.resolve6(name)};
  } catch (e) {
    const code=(e as NodeJS.ErrnoException).code;
    // A definitive absent record is not the same as a resolver timeout or SERVFAIL.
    return {available:code==="ENODATA" || code==="ENOTFOUND",values:[]};
  }
  return {available:false,values:[]};
}
export async function observe(type: string, name: string) {
  return (await inspectDNS(type,name)).values;
}
export function verifyRecord(record:{type:string;name:string;value:string}) {
  return verifyDomainRecord(record,inspectDNS);
}

export function checkTls(hostname: string): Promise<{ status: "active" | "failed" | "pending"; validTo?: string; error?: string }> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: hostname, servername: hostname, port: 443, rejectUnauthorized: true, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      resolve({ status: socket.authorized ? "active" : "failed", validTo: cert?.valid_to });
    });
    socket.on("error", (e) => resolve({ status: "pending", error: e.message }));
    socket.on("timeout", () => { socket.destroy(); resolve({ status: "pending", error: "TLS handshake timed out" }); });
  });
}

/* ---------------------------------------------------------------- Cloudflare DNS adapter */

async function cf(userId: string, path: string, init: RequestInit = {}) {
  const s = await userSecret(userId, "cloudflare");
  if (!s) throw unavailable("Connect Cloudflare (a token scoped to Zone:DNS:Edit for your zone) in Settings → Integrations.");
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init, redirect:"error", headers: { authorization: `Bearer ${s.secret.token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) throw providerError("Cloudflare", res.status, json?.errors?.[0]?.message);
  return json.result;
}

export async function cloudflareZone(userId: string, hostname: string) {
  const apex=apexOf(hostname);
  const zones=await cf(userId,`/zones?name=${encodeURIComponent(apex)}`);
  const exact=Array.isArray(zones) ? zones.filter(z=>typeof z.name==="string" && z.name.toLowerCase()===apex && /^[a-f0-9]{32}$/i.test(z.id)) : [];
  return exact.length===1 ? {id:exact[0].id as string,name:exact[0].name as string,status:exact[0].status as string} : null;
}

export async function cloudflareRecords(userId: string, zoneId: string, name?: string) {
  return cf(userId, `/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=100${name ? `&name=${encodeURIComponent(name)}` : ""}`);
}

/** Proposes changes touching only the exact names KIKOA needs. Conflicts are reported, never deleted. */
export async function planCloudflareChanges(userId: string, zoneId: string, required: { type: string; name: string; value: string; ttl: number }[]) {
  const changes: any[] = [];
  for (const r of required) {
    const records: any[] = await cloudflareRecords(userId, zoneId, r.name);
    if(!Array.isArray(records))throw unavailable("Cloudflare did not return a DNS record list. Nothing was applied.");
    const exactName=(name:string)=>name.toLowerCase().replace(/\.$/,"");
    const existing=records.filter(e=>typeof e.name==="string" && exactName(e.name)===exactName(r.name));
    const same = existing.filter((e) => e.type === r.type);
    const conflicting = existing.filter((e) => e.type !== r.type &&
      (r.type === "CNAME" || e.type === "CNAME" || (r.type === "A" && e.type === "AAAA")));
    if (conflicting.length) { changes.push({ action: "conflict", record: r, existing: conflicting.map((e) => ({ id: e.id, type: e.type, content: e.content })) }); continue; }
    if (r.type === "TXT" && same.some((e) => String(e.content).replace(/^"|"$/g, "") === r.value)) { changes.push({ action: "none", record: r }); continue; }
    if (r.type === "TXT") { changes.push({ action: "create", record: r }); continue; }
    if (same.length === 1 && String(same[0].content).toLowerCase().replace(/\.$/,"") === r.value.toLowerCase() && same[0].proxied !== true)
      changes.push({ action:"none",record:r });
    else if (same.length === 1)
      changes.push({ action:"update",record:r,recordId:same[0].id,before:same[0].content,...(same[0].proxied===true ? {beforeProxied:true} : {}) });
    else if (same.length > 1) changes.push({ action: "conflict", record: r, existing: same.map((e) => ({ id: e.id, type: e.type, content: e.content })) });
    else changes.push({ action: "create", record: r });
  }
  return changes;
}

export async function applyCloudflareChanges(userId: string, zoneId: string, changes: any[]) {
  if (!changes.length || changes.some(c=>c.action!=="create" && c.action!=="update")) throw unavailable("There is no safe DNS update to apply.");
  const post = (c:any) => ({type:c.record.type,name:c.record.name,content:c.record.value,
    ttl:c.record.ttl, ...(c.record.type==="A" || c.record.type==="CNAME" ? {proxied:false} : {})});
  const posts=changes.filter(c=>c.action==="create").map(post);
  const patches=changes.filter(c=>c.action==="update").map(c=>({id:c.recordId,...post(c)}));
  const batch=await cf(userId,`/zones/${encodeURIComponent(zoneId)}/dns_records/batch`,{
    method:"POST",body:JSON.stringify({posts,patches}),
  });
  const results=[...(Array.isArray(batch?.patches)?batch.patches:[]),...(Array.isArray(batch?.posts)?batch.posts:[])];
  if(results.length!==changes.length)throw unavailable("The DNS provider did not confirm every requested change. Verify the records before retrying.");
  const matched=changes.map(c=>{
    const entry=results.find(r=>r.name===c.record.name && r.type===c.record.type
      && (c.record.type==="TXT" ? String(r.content).replace(/^"|"$/g,"") : r.content)===c.record.value
      && (c.action!=="update"||r.id===c.recordId));
    if(!entry)throw unavailable("The DNS provider did not confirm the exact records reviewed. Verify DNS before trying again.");
    return {...c,result:entry};
  });
  return matched;
}
