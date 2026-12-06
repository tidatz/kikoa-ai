import { projectDbModule } from "../infra/project-db-config.ts";
import { Hono } from "hono";
import { and, desc, eq, sql, lt, inArray } from "drizzle-orm";
import { subscriptionPlans, projects, deployments, projectVersions, domains, payments, approvals } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { ok } from "../http.ts";
import { verifySignature } from "../crypto.ts";
import { filesMap } from "../engine/files.ts";
import { RESERVED_CONFIG, TECH_PROFILES } from "../engine/registry.ts";
import { entitlements, hasFeature, isPlanConfigured } from "../billing/entitlements.ts";
import { configuredPublishBase, HOST_KIND_HEADER, HOST_PROJECT_HEADER, isHostOrChild, isProviderHostname, normalHostname, publishedSlugForHost, type HostedKind } from "../infra/hosted-domains.ts";
import { recoverJobs } from "../jobs.ts";
import { confirmPaymentWithProvider, processSubscriptionLifecycle } from "../billing/subscriptions.ts";
import { getSetting } from "../settings.ts";
import { snippeConfig } from "../billing/snippe.ts";

export const publicRoutes = new Hono();

publicRoutes.get("/api/health", (c) => c.json({ ok: true, service: "kikoa-api", time: new Date().toISOString() }));

publicRoutes.get("/api/public/plans", async (c) => {
  const plans = await asSystem((tx) => tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true)).orderBy(subscriptionPlans.sort));
  const cfg = await snippeConfig();
  const starterCap = plans.find((p: any) => p.id === "starter")?.dailyCap ?? null;
  return ok(c, {
    currency: "TZS", paymentsAvailable: !!cfg.apiKey && !!cfg.webhookSecret,
    plans: plans.map((p: any) => ({
      id: p.id, name: p.name, priceTzs: p.priceTzs, initialCredits: p.initialCredits, monthlyCredits: p.monthlyCredits,
      dailyCap: p.id === "unlimited" && starterCap != null ? Math.min(p.dailyCap ?? starterCap, starterCap) : p.dailyCap,
      maxProjects: p.maxProjects, maxConcurrentRuns: p.maxConcurrentRuns, maxTeamMembers: p.maxTeamMembers, features: p.features, configured: isPlanConfigured(p),
    })),
  });
});

publicRoutes.get("/api/public/entry-pricing", async (c) => {
  const { plan, build } = await getSetting("ai.pricing");
  return ok(c, { plan, build });
});

publicRoutes.get("/api/public/registry", (c) => ok(c, TECH_PROFILES));

/* ---------------------------------------------------------------- scheduled maintenance */

publicRoutes.post("/api/internal/cron", async (c) => {
  const { ts, sig } = await c.req.json().catch(() => ({}));
  if (!ts || !sig || Math.abs(Date.now() - Number(ts)) > 120_000 || !(await verifySignature("cron", String(ts), String(sig)))) return c.json({ ok: false }, 401);
  const origin = new URL(c.req.url).origin;
  const jobs = await recoverJobs(origin);
  const pending = await asSystem((tx) => tx.select({ id: payments.id }).from(payments).where(and(inArray(payments.status, ["pending", "created"]),
    lt(payments.createdAt, new Date(Date.now() - 60_000)), sql`${payments.createdAt} > now() - interval '2 days'`, sql`${payments.providerReference} is not null`)).limit(30));
  let reconciled = 0;
  for (const p of pending) { await confirmPaymentWithProvider(p.id).then(() => reconciled++).catch((e) => console.error("reconcile", p.id, e.message)); }
  const unapplied = await asSystem((tx) => tx.select({ id: payments.id }).from(payments).where(and(eq(payments.status, "completed"), sql`${payments.appliedAt} is null`)).limit(20));
  for (const p of unapplied) await confirmPaymentWithProvider(p.id).catch(() => {});
  const subs = await processSubscriptionLifecycle();
  await asSystem((tx) => tx.update(approvals).set({ status: "expired" }).where(and(eq(approvals.status, "pending"), lt(approvals.expiresAt, new Date()))));
  return c.json({ ok: true, jobs, reconciled, subscriptionsChanged: subs });
});

/* ---------------------------------------------------------------- hosting & preview */

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json", svg: "image/svg+xml", txt: "text/plain; charset=utf-8", xml: "application/xml", webmanifest: "application/manifest+json",
  ico: "image/x-icon", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", map: "application/json", md: "text/plain; charset=utf-8",
};

// Sandboxed origins (CSP sandbox without allow-same-origin) cannot use localStorage; give generated apps an in-memory fallback.
const STORAGE_SHIM = `<script>(function(){function m(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}["localStorage","sessionStorage"].forEach(function(n){try{window[n].getItem("x")}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})();</script>`;

const SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-popups-to-escape-sandbox";

function serve(files: Record<string, string>, subpath: string, opts: { sandboxed: boolean; cache: string; frameAncestors?: string }) {
  let path = decodeURIComponent(subpath).replace(/^\/+/, "");
  // Older generated projects were instructed to import this extension.
  // Always serve the generated, environment-scoped JavaScript instead.
  if (path === "kikoa.config.ts") path = RESERVED_CONFIG;
  const candidates = path === "" || path.endsWith("/") ? [`${path}index.html`] : [path, `${path}.html`, `${path}/index.html`];
  let found = candidates.find((p) => p in files);
  let status = 200;
  if (!found) { found = "404.html" in files ? "404.html" : undefined; status = 404; }
  const headers: Record<string, string> = { "cache-control": opts.cache, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
  if (opts.sandboxed) headers["content-security-policy"] = `${SANDBOX_CSP}${opts.frameAncestors ? `; frame-ancestors ${opts.frameAncestors}` : ""}`;
  if (!found) return new Response("Not found", { status: 404, headers: { ...headers, "content-type": "text/plain" } });
  const ext = found.split(".").pop()!.toLowerCase();
  // A sandbox has an opaque origin; its own ES modules must load without credentials.
  if (opts.sandboxed && status === 200 && ext !== "html") headers["access-control-allow-origin"] = "*";
  let content = files[found];
  if (ext === "html" && opts.sandboxed) content = content.replace(/<head([^>]*)>/i, (m) => `${m}${STORAGE_SHIM}`);
  return new Response(content, { status, headers: { ...headers, "content-type": TYPES[ext] ?? "application/octet-stream" } });
}

const cache = new Map<string, { files: Record<string, string>; at: number }>();
async function cached(key: string, load: () => Promise<Record<string, string> | null>) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.files;
  const files = await load();
  if (files) { cache.set(key, { files, at: Date.now() }); if (cache.size > 300) cache.clear(); }
  return files;
}

async function liveFiles(projectId: string, deploymentId?: string) {
  const [d] = await asSystem((tx) => deploymentId
    ? tx.select().from(deployments).where(and(eq(deployments.id, deploymentId), eq(deployments.provider, "kikoa"), inArray(deployments.status, ["live", "verifying"])))
    : tx.select().from(deployments).where(and(eq(deployments.projectId, projectId), eq(deployments.provider, "kikoa"), eq(deployments.environment, "production"), eq(deployments.status, "live"))).orderBy(desc(deployments.createdAt)).limit(1));
  if (!d) return null;
  const [v] = await asSystem((tx) => tx.select().from(projectVersions).where(eq(projectVersions.id, d.versionId)));
  if (!v) return null;
  return { ...(v.files as Record<string, string>), [RESERVED_CONFIG]: await projectDbModule(d.projectId, d.environment === "production" ? "production" : "development") };
}

publicRoutes.get("/preview/:projectId/:token/*", async (c) => {
  const { projectId, token } = c.req.param();
  const [exp, sig] = token.split(".");
  if (!exp || !sig || Number(exp) * 1000 < Date.now() || !(await verifySignature("preview", `${projectId}.${exp}`, sig))) {
    return new Response("Preview link expired. Reopen the preview from the KIKOA workspace.", { status: 403 });
  }
  const files = await asSystem((tx) => filesMap(tx, projectId));
  files[RESERVED_CONFIG] = await projectDbModule(projectId, "development");
  const prefix = `/preview/${projectId}/${token}/`;
  return serve(files, new URL(c.req.url).pathname.slice(prefix.length), { sandboxed: true, cache: "no-store", frameAncestors: "'self'" });
});
publicRoutes.get("/preview/:projectId/:token", (c) => c.redirect(`${new URL(c.req.url).pathname}/`, 301));

publicRoutes.get("/s/:key/*", async (c) => {
  const host = new URL(c.req.url).hostname.toLowerCase();
  const wildcard = configuredPublishBase(process.env.KIKOA_PUBLISH_BASE_DOMAIN, process.env.KIKOA_PUBLISH_WILDCARD_VERIFIED);
  if (isHostOrChild(host, wildcard)) return c.notFound();
  if (!isProviderHostname(host)) {
    const [attached] = await asSystem(tx => tx.select({ id: domains.id }).from(domains)
      .where(and(eq(domains.hostname, host), eq(domains.status, "connected"))).limit(1));
    if (attached) return c.notFound();
  }
  const key = c.req.param("key");
  let files: Record<string, string> | null = null;
  if (key.startsWith("d-")) files = await cached(`dep:${key}`, () => liveFiles("", key.slice(2)));
  else {
    const [p] = await asSystem((tx) => tx.select({ id: projects.id }).from(projects).where(eq(projects.slug, key)));
    if (p) files = await cached(`slug:${key}`, () => liveFiles(p.id));
  }
  if (!files) return new Response("This site is not published.", { status: 404, headers: { "content-type": "text/plain" } });
  return serve(files, new URL(c.req.url).pathname.slice(`/s/${key}/`.length), { sandboxed: true, cache: "public, max-age=0, must-revalidate" });
});
publicRoutes.get("/s/:key", (c) => c.redirect(`/s/${c.req.param("key")}/`, 301));

/** Custom domains and confirmed wildcard hostnames. The edge routes here without user credentials. */
publicRoutes.get("/_hosted/:host/*", async (c) => {
  const requestUrl = new URL(c.req.url);
  const host = normalHostname(c.req.param("host"));
  const error = (message: string, type?: "unknown" | "platform") => new Response(message, { status: 404, headers: {
    "content-type": "text/plain; charset=utf-8", "cache-control": "no-store",
    ...(type ? { [HOST_KIND_HEADER]: type } : {}),
  } });
  // Never serve another hostname's content under the console or an unrelated origin.
  if (!host || host !== requestUrl.hostname || isProviderHostname(host)) return error("Unknown host", "unknown");
  const own = (process.env.KIKOA_APP_HOSTS ?? "").split(",").map(normalHostname);
  const hosting = await getSetting("platform.hosting");
  if (own.includes(host) || (hosting.appHosts ?? []).some((name) => normalHostname(name) === host) ||
    (process.env.URL && requestUrl.origin === new URL(process.env.URL).origin)) return error("Platform host", "platform");

  let kind: HostedKind;
  let projectId: string | null;
  const namespace = normalHostname(process.env.KIKOA_PUBLISH_BASE_DOMAIN);
  if (isHostOrChild(host, namespace)) {
    const base = configuredPublishBase(process.env.KIKOA_PUBLISH_BASE_DOMAIN, process.env.KIKOA_PUBLISH_WILDCARD_VERIFIED);
    const slug = publishedSlugForHost(host, base);
    if (!slug) return error("This site is not published.");
    const [project] = await asSystem((tx) => tx.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)));
    kind = "wildcard";
    projectId = project?.id ?? null;
  } else {
    const domain = await asSystem(async (tx) => {
      const [d] = await tx.select().from(domains).where(eq(domains.hostname, host));
      if (!d) return { known: false, projectId: null };
      if (!d.projectId || !d.ownershipVerifiedAt || !d.dnsVerifiedAt || !d.hostingAttachedAt) return { known: true, projectId: null };
      const ent = await entitlements(tx, d.ownerId);
      return { known: true, projectId: ent.plan.priceTzs > 0 && hasFeature(ent, "custom_domains") ? d.projectId : null };
    });
    if (!domain.known) return error("Unknown host", "unknown");
    kind = "custom";
    projectId = domain.projectId;
  }
  if (!projectId) return error("Domain not connected to a published KIKOA site.");
  // Read the current live version. Do not reuse a previous tenant's files or a stale verification marker.
  const files = await liveFiles(projectId);
  if (!files) return error("Domain not connected to a published KIKOA site.");
  const result = serve(files, requestUrl.pathname.slice(`/_hosted/${host}/`.length), {
    sandboxed: true, cache: "public, max-age=0, must-revalidate",
  });
  if (result.ok) {
    result.headers.set(HOST_KIND_HEADER, kind);
    result.headers.set(HOST_PROJECT_HEADER, projectId);
  }
  return result;
});
