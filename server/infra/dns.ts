import { Resolver } from "node:dns/promises";
import tls from "node:tls";
import { providerError, unavailable } from "../http.ts";
import { userSecret } from "./integrations.ts";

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

export async function observe(type: string, name: string): Promise<string[]> {
  try {
    if (type === "TXT") return (await resolver.resolveTxt(name)).map((r) => r.join(""));
    if (type === "CNAME") return (await resolver.resolveCname(name)).map((v) => v.replace(/\.$/, "").toLowerCase());
    if (type === "A") return await resolver.resolve4(name);
    if (type === "AAAA") return await resolver.resolve6(name);
  } catch { /* NXDOMAIN / NODATA */ }
  return [];
}

/** Checks a record from public resolvers. CNAME also accepts flattened A records that resolve identically. */
export async function verifyRecord(rec: { type: string; name: string; value: string }) {
  const seen = await observe(rec.type, rec.name);
  if (seen.includes(rec.value.toLowerCase()) || seen.includes(rec.value)) return { ok: true, seen };
  if (rec.type === "CNAME") {
    const [mine, theirs] = await Promise.all([observe("A", rec.name), observe("A", rec.value)]);
    if (mine.length && mine.every((ip) => theirs.includes(ip))) return { ok: true, seen: mine };
  }
  return { ok: false, seen };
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
    ...init, headers: { authorization: `Bearer ${s.secret.token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) throw providerError("Cloudflare", res.status, json?.errors?.[0]?.message);
  return json.result;
}

export async function cloudflareZone(userId: string, hostname: string) {
  const zones = await cf(userId, `/zones?name=${encodeURIComponent(apexOf(hostname))}`);
  return zones?.[0] ? { id: zones[0].id as string, name: zones[0].name as string, status: zones[0].status as string } : null;
}

export async function cloudflareRecords(userId: string, zoneId: string, name?: string) {
  return cf(userId, `/zones/${zoneId}/dns_records?per_page=100${name ? `&name=${encodeURIComponent(name)}` : ""}`);
}

/** Proposes changes touching only the exact names KIKOA needs. Conflicts are reported, never deleted. */
export async function planCloudflareChanges(userId: string, zoneId: string, required: { type: string; name: string; value: string; ttl: number }[]) {
  const changes: any[] = [];
  for (const r of required) {
    const existing: any[] = await cloudflareRecords(userId, zoneId, r.name);
    const same = existing.filter((e) => e.type === r.type);
    const conflicting = existing.filter((e) => e.type !== r.type && (r.type === "CNAME" || e.type === "CNAME"));
    if (conflicting.length) { changes.push({ action: "conflict", record: r, existing: conflicting.map((e) => ({ id: e.id, type: e.type, content: e.content })) }); continue; }
    if (r.type === "TXT" && same.some((e) => String(e.content).replace(/^"|"$/g, "") === r.value)) { changes.push({ action: "none", record: r }); continue; }
    if (r.type === "TXT") { changes.push({ action: "create", record: r }); continue; }
    if (same.length === 1 && String(same[0].content).toLowerCase() === r.value.toLowerCase()) changes.push({ action: "none", record: r });
    else if (same.length === 1) changes.push({ action: "update", record: r, recordId: same[0].id, before: same[0].content });
    else if (same.length > 1) changes.push({ action: "conflict", record: r, existing: same.map((e) => ({ id: e.id, type: e.type, content: e.content })) });
    else changes.push({ action: "create", record: r });
  }
  return changes;
}

export async function applyCloudflareChanges(userId: string, zoneId: string, changes: any[]) {
  const applied: any[] = [];
  for (const c of changes) {
    const body = JSON.stringify({ type: c.record.type, name: c.record.name, content: c.record.value, ttl: 1, proxied: false });
    if (c.action === "create") applied.push({ ...c, result: await cf(userId, `/zones/${zoneId}/dns_records`, { method: "POST", body }) });
    else if (c.action === "update") applied.push({ ...c, result: await cf(userId, `/zones/${zoneId}/dns_records/${c.recordId}`, { method: "PATCH", body }) });
  }
  return applied;
}
