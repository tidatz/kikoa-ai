import { Hono } from "hono";
import { z } from "zod";
import { desc, eq, ilike, or, sql, and } from "drizzle-orm";
import {
  profiles, subscriptions, subscriptionPlans, payments, coinAccounts, coinTransactions, usageLedger, agentRuns, jobRuns,
  projects, deployments, buildRuns, auditLogs, integrations,
} from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { body, ok, bad, notFound } from "../http.ts";
import { requireSuperAdmin, userOf, type AuthUser } from "../auth.ts";
import { audit } from "../audit.ts";
import { getSetting, setSetting, DEFAULT_SETTINGS } from "../settings.ts";
import { grantCoins } from "../billing/coins.ts";
import { confirmPaymentWithProvider } from "../billing/subscriptions.ts";
import { saveIntegration, publicIntegration, PLATFORM_PROVIDERS } from "../infra/integrations.ts";
import { snippeConfig } from "../billing/snippe.ts";
import { sandboxStatus } from "../infra/sandbox.ts";
import { runAi } from "../ai/gateway.ts";

type Env = { Variables: { user: AuthUser } };
export const adminRoutes = new Hono<Env>();
const ip = (c: any) => c.req.header("x-nf-client-connection-ip") ?? null;
const logAdmin = (c: any, action: string, targetType?: string, targetId?: string, metadata?: Record<string, unknown>) => {
  const u = userOf(c);
  return audit({ actorId: u.id, actorRole: u.role, action: `admin.${action}`, targetType, targetId, metadata, ip: ip(c) });
};
const first = (r: any) => (r.rows ?? r)[0];

adminRoutes.get("/overview", async (c) => {
  const data = await asSystem(async (tx) => ({
    users: first(await tx.execute(sql`select count(*)::int total, count(*) filter (where status='suspended')::int suspended, count(*) filter (where created_at > now() - interval '30 days')::int new30 from profiles`)),
    subscriptions: (await tx.execute(sql`select plan_id, status, count(*)::int n from subscriptions group by 1,2 order by 1`)).rows,
    revenue: first(await tx.execute(sql`select coalesce(sum(amount) filter (where status='completed'),0)::int total,
      coalesce(sum(amount) filter (where status='completed' and created_at > date_trunc('month', now())),0)::int month,
      count(*) filter (where status='failed')::int failed, count(*) filter (where status='pending')::int pending,
      count(*) filter (where status='completed' and applied_at is null)::int unapplied from payments`)),
    ai: first(await tx.execute(sql`select count(*)::int calls, count(*) filter (where status='failed')::int failed, coalesce(sum(input_tokens),0)::bigint input, coalesce(sum(output_tokens),0)::bigint output
      from agent_runs where created_at > now() - interval '7 days'`)),
    jobs: (await tx.execute(sql`select kind, status, count(*)::int n from job_runs where created_at > now() - interval '7 days' group by 1,2 order by 1`)).rows,
    projects: first(await tx.execute(sql`select count(*)::int total, count(*) filter (where status='published')::int published, count(*) filter (where status='failed')::int failed from projects`)),
    costMicroUsd: first(await tx.execute(sql`select coalesce(sum(estimated_cost_micro_usd),0)::bigint v from usage_ledger where created_at > date_trunc('month', now())`)).v,
  }));
  return ok(c, data);
});

adminRoutes.get("/users", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  const list = await asSystem((tx) => tx.select({ p: profiles, planId: subscriptions.planId, subStatus: subscriptions.status, periodEnd: subscriptions.currentPeriodEnd, balance: coinAccounts.balance })
    .from(profiles).leftJoin(subscriptions, eq(subscriptions.userId, profiles.id)).leftJoin(coinAccounts, eq(coinAccounts.userId, profiles.id))
    .where(q ? or(ilike(profiles.email, `%${q}%`), ilike(profiles.fullName, `%${q}%`)) : undefined).orderBy(desc(profiles.createdAt)).limit(100));
  return ok(c, list.map((r: any) => ({ ...r.p, planId: r.planId, subStatus: r.subStatus, periodEnd: r.periodEnd, balance: r.balance })));
});

adminRoutes.get("/users/:id", async (c) => {
  const id = c.req.param("id");
  const data = await asSystem(async (tx) => {
    const [p] = await tx.select().from(profiles).where(eq(profiles.id, id));
    if (!p) throw notFound("User");
    return {
      profile: p,
      subscription: (await tx.select().from(subscriptions).where(eq(subscriptions.userId, id)))[0] ?? null,
      account: (await tx.select().from(coinAccounts).where(eq(coinAccounts.userId, id)))[0] ?? null,
      ledger: await tx.select().from(coinTransactions).where(eq(coinTransactions.userId, id)).orderBy(desc(coinTransactions.createdAt)).limit(100),
      usage: await tx.select().from(usageLedger).where(eq(usageLedger.userId, id)).orderBy(desc(usageLedger.createdAt)).limit(100),
      payments: await tx.select().from(payments).where(eq(payments.userId, id)).orderBy(desc(payments.createdAt)).limit(50),
      projects: await tx.select({ id: projects.id, name: projects.name, status: projects.status, updatedAt: projects.updatedAt }).from(projects).where(eq(projects.ownerId, id)),
    };
  });
  return ok(c, data);
});

adminRoutes.post("/users/:id/status", async (c) => {
  const input = await body(c, z.object({ status: z.enum(["active", "suspended"]), reason: z.string().max(300).optional() }));
  const me = userOf(c);
  const id = c.req.param("id");
  if (id === me.id) throw bad("You cannot suspend your own account.");
  const [target] = await asSystem((tx) => tx.select().from(profiles).where(eq(profiles.id, id)));
  if (!target) throw notFound("User");
  if (target.role === "super_admin" && me.role !== "super_admin") throw bad("Only a Super Admin can change another Super Admin.");
  await asSystem((tx) => tx.update(profiles).set({ status: input.status, suspendedReason: input.reason ?? null, updatedAt: new Date() }).where(eq(profiles.id, id)));
  await logAdmin(c, input.status === "suspended" ? "user.suspend" : "user.restore", "user", id, { reason: input.reason });
  return ok(c, { id, status: input.status });
});

adminRoutes.post("/users/:id/role", requireSuperAdmin, async (c) => {
  const input = await body(c, z.object({ role: z.enum(["user", "admin", "super_admin"]) }));
  if (c.req.param("id") === userOf(c).id) throw bad("You cannot change your own role.");
  await asSystem((tx) => tx.update(profiles).set({ role: input.role, updatedAt: new Date() }).where(eq(profiles.id, c.req.param("id"))));
  await logAdmin(c, "user.role", "user", c.req.param("id"), input);
  return ok(c, input);
});

adminRoutes.post("/users/:id/coins", requireSuperAdmin, async (c) => {
  const input = await body(c, z.object({ amount: z.number().int().min(-100000).max(100000).refine((n) => n !== 0), reason: z.string().trim().min(5).max(200), idempotencyKey: z.string().min(8).max(60) }));
  const row = await asSystem(async (tx) => {
    const [acct] = await tx.select().from(coinAccounts).where(eq(coinAccounts.userId, c.req.param("id")));
    if (input.amount < 0 && (acct?.balance ?? 0) + input.amount < 0) throw bad("Adjustment would make the balance negative.");
    return grantCoins(tx, { userId: c.req.param("id"), amount: input.amount, type: "adjustment", reason: `Admin: ${input.reason}`, idempotencyKey: `admin:${input.idempotencyKey}`, createdBy: userOf(c).id });
  });
  await logAdmin(c, "coins.adjust", "user", c.req.param("id"), { amount: input.amount, reason: input.reason });
  return ok(c, row);
});

/* ---------------------------------------------------------------- plans */

adminRoutes.get("/plans", async (c) => ok(c, await asSystem((tx) => tx.select().from(subscriptionPlans).orderBy(subscriptionPlans.sort))));

const PlanInput = z.object({
  name: z.string().min(2).max(40), priceTzs: z.number().int().min(0).max(100_000_000),
  initialCredits: z.number().int().min(0).max(1_000_000), monthlyCredits: z.number().int().min(0).max(10_000_000).nullable(),
  dailyCap: z.number().int().min(0).max(1_000_000).nullable(), maxProjects: z.number().int().min(0).max(100000).nullable(),
  maxConcurrentRuns: z.number().int().min(1).max(50), maxSandboxMinutes: z.number().int().min(0).max(10000), maxStorageMb: z.number().int().min(1).max(1_000_000),
  maxTeamMembers: z.number().int().min(1).max(1000), features: z.array(z.string().max(40)).max(30),
  renewalBehavior: z.enum(["rollover", "reset"]), graceDays: z.number().int().min(0).max(60), isActive: z.boolean(), sort: z.number().int().min(0).max(100),
});

adminRoutes.put("/plans/:id", requireSuperAdmin, async (c) => {
  const id = c.req.param("id");
  if (!/^[a-z0-9_-]{2,30}$/.test(id)) throw bad("Plan id must be lowercase letters, digits, - or _.");
  const input = await body(c, PlanInput);
  const plans = await asSystem((tx) => tx.select().from(subscriptionPlans));
  const next = { ...Object.fromEntries(plans.map((p: any) => [p.id, p])), [id]: { id, ...input } } as any;
  // Fair-use rule enforced on save: Unlimited daily ceiling ≤ Starter daily ceiling.
  const s = next.starter?.dailyCap, un = next.unlimited?.dailyCap;
  if (s != null && un != null && un > s) throw bad(`Unlimited's daily ceiling (${un}) cannot exceed Starter's (${s}).`);
  if (id === "free" && input.priceTzs !== 0) throw bad("The Free package must stay free.");
  const before = plans.find((p: any) => p.id === id);
  await asSystem((tx) => tx.insert(subscriptionPlans).values({ id, ...input }).onConflictDoUpdate({ target: subscriptionPlans.id, set: { ...input, updatedAt: new Date() } }));
  await logAdmin(c, "plan.update", "plan", id, { before, after: input });
  return ok(c, { id, ...input });
});

/* ---------------------------------------------------------------- payments / finance */

adminRoutes.get("/payments", async (c) => {
  const status = c.req.query("status");
  const list = await asSystem((tx) => tx.select({ p: payments, email: profiles.email }).from(payments).leftJoin(profiles, eq(profiles.id, payments.userId))
    .where(status ? eq(payments.status, status) : undefined).orderBy(desc(payments.createdAt)).limit(200));
  const refunds = await asSystem((tx) => tx.select().from(coinTransactions).where(eq(coinTransactions.type, "refund")).orderBy(desc(coinTransactions.createdAt)).limit(50));
  return ok(c, { payments: list.map((r: any) => ({ ...r.p, email: r.email })), coinRefunds: refunds });
});

adminRoutes.post("/payments/:id/reconcile", async (c) => {
  const p = await confirmPaymentWithProvider(c.req.param("id"));
  await logAdmin(c, "payment.reconcile", "payment", c.req.param("id"), { status: p?.status });
  return ok(c, p);
});

/* ---------------------------------------------------------------- AI configuration */

adminRoutes.get("/ai", async (c) => {
  const [routing, limits, pricing, costs] = await Promise.all([getSetting("ai.routing"), getSetting("ai.limits"), getSetting("ai.pricing"), getSetting("ai.costs")]);
  const failures = await asSystem((tx) => tx.select().from(agentRuns).where(eq(agentRuns.status, "failed")).orderBy(desc(agentRuns.createdAt)).limit(50));
  const byModel: any = await asSystem((tx) => tx.execute(sql`select provider, model, route_key, count(*)::int calls, count(*) filter (where status='failed')::int failed,
     coalesce(avg(duration_ms),0)::int avg_ms, coalesce(sum(input_tokens),0)::bigint input, coalesce(sum(output_tokens),0)::bigint output, count(*) filter (where cache_hit)::int cache_hits
     from agent_runs where created_at > now() - interval '7 days' group by 1,2,3 order by calls desc`));
  return ok(c, { routing, limits, pricing, costs, defaults: DEFAULT_SETTINGS, failures, stats: byModel.rows ?? byModel });
});

const Route = z.object({ provider: z.enum(["anthropic", "openai", "gemini", "openrouter"]), model: z.string().regex(/^[a-zA-Z0-9._:/-]{2,100}$/), maxOutputTokens: z.number().int().min(100).max(64000) });
adminRoutes.put("/ai", requireSuperAdmin, async (c) => {
  const input = await body(c, z.object({
    routing: z.object({ requirements: Route, architecture: Route, codegen: Route, retrieval: Route, review: Route, debug: Route }),
    limits: z.object({ maxRetries: z.number().int().min(0).max(5), maxTasksPerBuild: z.number().int().min(1).max(20), maxContextChars: z.number().int().min(5000).max(400000),
      maxFilesPerProject: z.number().int().min(5).max(500), maxProjectBytes: z.number().int().min(100000).max(20_000_000), providerTimeoutMs: z.number().int().min(10000).max(600000), jobTimeoutMinutes: z.number().int().min(1).max(14) }),
    pricing: z.object({ plan: z.number().int().min(0).max(1000), build: z.number().int().min(0).max(1000), modify: z.number().int().min(0).max(1000) }),
    costs: z.record(z.string(), z.object({ input: z.number().min(0), output: z.number().min(0) })),
  }));
  const me = userOf(c).id;
  await setSetting("ai.routing", input.routing as any, me);
  await setSetting("ai.limits", input.limits, me);
  await setSetting("ai.pricing", input.pricing, me);
  await setSetting("ai.costs", input.costs, me);
  await logAdmin(c, "ai.config", "settings", "ai", input as any);
  return ok(c, input);
});

adminRoutes.post("/ai/test", requireSuperAdmin, async (c) => {
  const input = await body(c, z.object({ route: z.enum(["requirements", "architecture", "codegen", "retrieval", "review", "debug"]) }));
  const started = Date.now();
  try {
    const r = await runAi({ route: input.route, agentRole: "admin_health_check", system: "Reply with the single word OK.", prompt: "Health check", cacheable: false, ctx: { userId: userOf(c).id, chargeable: false } });
    return ok(c, { ok: true, model: r.model, provider: r.provider, ms: Date.now() - started, reply: r.text.slice(0, 40) });
  } catch (e) { return ok(c, { ok: false, error: (e as Error).message, ms: Date.now() - started }); }
});

/* ---------------------------------------------------------------- integrations (platform) */

adminRoutes.get("/integrations", async (c) => {
  const rows = await asSystem((tx) => tx.select().from(integrations).where(eq(integrations.scope, "platform")));
  const snippe = await snippeConfig();
  const hosting = await getSetting("platform.hosting");
  return ok(c, {
    platform: rows.map(publicIntegration),
    env: { snippeApiKey: !!process.env.SNIPPE_API_KEY, snippeWebhookSecret: !!process.env.SNIPPE_WEBHOOK_SECRET, vercelSandbox: !!process.env.VERCEL_SANDBOX_TOKEN, encryptionKeyEnv: !!process.env.KIKOA_ENCRYPTION_KEY },
    snippeReady: !!snippe.apiKey && !!snippe.webhookSecret, sandbox: await sandboxStatus(), hosting: { ...hosting, siteId: hosting.netlifySiteId ?? process.env.SITE_ID ?? null },
    userIntegrationCounts: (await asSystem((tx) => tx.execute(sql`select provider, count(*)::int n, count(*) filter (where status='invalid')::int invalid from integrations where scope='user' group by 1`))).rows,
  });
});

const PlatformCreds: Record<string, z.ZodTypeAny> = {
  snippe: z.object({ apiKey: z.string().regex(/^snp_[A-Za-z0-9_]+$/, "Snippe API keys start with snp_"), webhookSecret: z.string().min(16).max(200) }),
  openrouter: z.object({ apiKey: z.string().min(20).max(200) }),
  netlify_platform: z.object({ token: z.string().min(20).max(200) }),
  vercel_sandbox: z.object({ token: z.string().min(10).max(200), teamId: z.string().min(3).max(100), projectId: z.string().min(3).max(100) }),
};

adminRoutes.post("/integrations/:provider", requireSuperAdmin, async (c) => {
  const provider = c.req.param("provider");
  if (!(PLATFORM_PROVIDERS as readonly string[]).includes(provider)) throw bad("Unknown platform integration.");
  const secret = await body(c, PlatformCreds[provider]);
  if (provider === "snippe") {
    const r = await fetch("https://api.snippe.sh/v1/payments/balance", { headers: { authorization: `Bearer ${(secret as any).apiKey}` }, signal: AbortSignal.timeout(10000) });
    if (r.status === 401) throw bad("Snippe rejected this API key.");
  }
  if (provider === "netlify_platform") {
    const r = await fetch("https://api.netlify.com/api/v1/user", { headers: { authorization: `Bearer ${(secret as any).token}` }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw bad("Netlify rejected this token.");
  }
  const row = await saveIntegration({ scope: "platform", ownerId: null, provider, secret: secret as any, label: provider });
  await logAdmin(c, "integration.platform", "integration", row.id, { provider });
  return ok(c, publicIntegration(row), 201);
});

adminRoutes.put("/hosting", requireSuperAdmin, async (c) => {
  const input = await body(c, z.object({ netlifySiteId: z.string().regex(/^[0-9a-f-]{36}$/).nullable(), appHosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).max(10) }));
  await setSetting("platform.hosting", input, userOf(c).id);
  await logAdmin(c, "hosting.config", "settings", "platform.hosting", input);
  return ok(c, input);
});

/* ---------------------------------------------------------------- projects / runs / logs */

adminRoutes.get("/projects", async (c) => {
  const data = await asSystem(async (tx) => ({
    projects: await tx.select({ p: projects, email: profiles.email }).from(projects).leftJoin(profiles, eq(profiles.id, projects.ownerId)).orderBy(desc(projects.updatedAt)).limit(100),
    failedJobs: await tx.select().from(jobRuns).where(eq(jobRuns.status, "failed")).orderBy(desc(jobRuns.createdAt)).limit(50),
    failedBuilds: await tx.select().from(buildRuns).where(eq(buildRuns.status, "failed")).orderBy(desc(buildRuns.createdAt)).limit(30),
    deployments: await tx.select().from(deployments).orderBy(desc(deployments.createdAt)).limit(50),
  }));
  return ok(c, { ...data, projects: data.projects.map((r: any) => ({ ...r.p, email: r.email, memory: undefined })) });
});

adminRoutes.get("/jobs/:id", async (c) => {
  const data = await asSystem(async (tx) => {
    const [j] = await tx.select().from(jobRuns).where(eq(jobRuns.id, c.req.param("id")));
    if (!j) throw notFound("Job");
    return { job: j, agentRuns: await tx.select().from(agentRuns).where(eq(agentRuns.jobId, j.id)), builds: await tx.select().from(buildRuns).where(eq(buildRuns.jobId, j.id)) };
  });
  return ok(c, data);
});

adminRoutes.get("/health", async (c) => {
  const checks: Record<string, any> = {};
  const t0 = Date.now();
  try { await asSystem((tx) => tx.execute(sql`select 1`)); checks.database = { ok: true, ms: Date.now() - t0 }; } catch (e) { checks.database = { ok: false, error: (e as Error).message }; }
  checks.api = { ok: true, region: process.env.NETLIFY_REGION ?? null };
  const q: any = await asSystem((tx) => tx.execute(sql`select count(*) filter (where status='queued')::int queued, count(*) filter (where status='running')::int running,
    count(*) filter (where status='queued' and created_at < now() - interval '5 minutes')::int stuck from job_runs`));
  checks.queue = { ok: Number(first(q).stuck) === 0, ...first(q) };
  const ai: any = await asSystem((tx) => tx.execute(sql`select provider, count(*)::int calls, count(*) filter (where status='failed')::int failed from agent_runs where created_at > now() - interval '1 hour' group by 1`));
  checks.aiProviders = { ok: (ai.rows ?? ai).every((r: any) => r.calls === 0 || r.failed / r.calls < 0.5), lastHour: ai.rows ?? ai };
  checks.sandbox = { ...(await sandboxStatus()), ok: (await sandboxStatus()).configured };
  const snippe = await snippeConfig();
  checks.payments = { ok: !!snippe.apiKey && !!snippe.webhookSecret, configured: !!snippe.apiKey, webhookSecret: !!snippe.webhookSecret };
  const dep: any = await asSystem((tx) => tx.execute(sql`select provider, count(*) filter (where status='failed')::int failed, count(*) filter (where status='live')::int live from deployments where created_at > now() - interval '7 days' group by 1`));
  checks.deploymentProviders = { ok: true, last7Days: dep.rows ?? dep };
  return ok(c, checks);
});

adminRoutes.get("/audit", async (c) => {
  const action = c.req.query("action");
  const list = await asSystem((tx) => tx.select({ a: auditLogs, email: profiles.email }).from(auditLogs).leftJoin(profiles, eq(profiles.id, auditLogs.actorId))
    .where(action ? ilike(auditLogs.action, `%${action.slice(0, 50)}%`) : undefined).orderBy(desc(auditLogs.createdAt)).limit(200));
  return ok(c, list.map((r: any) => ({ ...r.a, email: r.email })));
});

adminRoutes.get("/usage", async (c) => {
  const list = await asSystem((tx) => tx.select({ u: usageLedger, email: profiles.email }).from(usageLedger).leftJoin(profiles, eq(profiles.id, usageLedger.userId)).orderBy(desc(usageLedger.createdAt)).limit(200));
  return ok(c, list.map((r: any) => ({ ...r.u, email: r.email })));
});
