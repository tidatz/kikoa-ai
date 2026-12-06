import { Hono } from "hono";
import { z } from "zod";
import { desc, eq, and, sql } from "drizzle-orm";
import { payments, subscriptionPlans, subscriptions, coinTransactions, usageLedger, webhookEvents, projects } from "../../db/schema.ts";
import { asSystem, asUser } from "../db.ts";
import { body, ok, bad, conflict, notFound, unavailable } from "../http.ts";
import { userOf, type AuthUser } from "../auth.ts";
import { entitlements, isPlanConfigured } from "../billing/entitlements.ts";
import { createCheckoutSession, createMobileMoneyPayment, maskPhone, normalizeTzPhone, snippeConfig, verifySnippeSignature } from "../billing/snippe.ts";
import { confirmPaymentWithProvider } from "../billing/subscriptions.ts";
import { randomToken } from "../crypto.ts";
import { rateLimit } from "../ratelimit.ts";
import { audit } from "../audit.ts";

type Env = { Variables: { user: AuthUser } };
export const billingRoutes = new Hono<Env>();
const origin = (c: any) => new URL(c.req.url).origin;

billingRoutes.get("/billing", async (c) => {
  const u = userOf(c);
  const cfg = await snippeConfig();
  const data = await asUser(u.id, async (tx) => {
    const ent = await entitlements(tx, u.id);
    const plans = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true)).orderBy(subscriptionPlans.sort);
    const pays = await tx.select().from(payments).where(eq(payments.userId, u.id)).orderBy(desc(payments.createdAt)).limit(50);
    const ledger = await tx.select({ t: coinTransactions, projectName: projects.name }).from(coinTransactions)
      .leftJoin(projects, eq(projects.id, coinTransactions.projectId)).where(eq(coinTransactions.userId, u.id)).orderBy(desc(coinTransactions.createdAt)).limit(200);
    const totals: any = await tx.execute(sql`select
        coalesce(sum(amount) filter (where type in ('initial_grant','monthly_grant') or (type='adjustment' and amount>0)),0)::int as added,
        coalesce(-sum(amount) filter (where type = 'charge'),0)::int as consumed,
        coalesce(sum(amount) filter (where type = 'refund'),0)::int as refunds,
        coalesce(-sum(amount) filter (where type = 'expire' or (type='adjustment' and amount<0)),0)::int as removed
      from coin_transactions where user_id = ${u.id}`);
    const tokens: any = await tx.execute(sql`select coalesce(sum(input_tokens),0)::int as input, coalesce(sum(output_tokens),0)::int as output, count(*)::int as calls
      from usage_ledger where user_id = ${u.id} and created_at > now() - interval '30 days'`);
    return {
      entitlements: { plan: ent.plan, state: ent.state, dailyCap: ent.dailyCap, monthlyCap: ent.monthlyCap, subscription: ent.subscription },
      plans: plans.map((p: any) => ({ ...p, configured: isPlanConfigured(p) })), payments: pays,
      ledger: ledger.map((r: any) => ({ ...r.t, projectName: r.projectName })), totals: (totals.rows ?? totals)[0], tokens: (tokens.rows ?? tokens)[0],
      paymentsAvailable: !!cfg.apiKey && !!cfg.webhookSecret,
    };
  });
  return ok(c, data);
});

billingRoutes.post("/billing/checkout", rateLimit("checkout", 6, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({
    planId: z.string().max(40), method: z.enum(["mobile_money", "checkout"]),
    phone: z.string().max(20).optional(), firstName: z.string().trim().min(1).max(60).optional(), lastName: z.string().trim().min(1).max(60).optional(),
  }));
  const cfg = await snippeConfig();
  if (!cfg.apiKey || !cfg.webhookSecret) throw unavailable("Payments are not available yet: the Snippe integration has not been configured by KIKOA.");
  const phone = input.method === "mobile_money" ? normalizeTzPhone(input.phone ?? "") : null;
  if (input.method === "mobile_money" && !phone) throw bad("Enter a Tanzanian mobile number, e.g. 0712 345 678.");
  const { plan, purpose } = await asUser(u.id, async (tx) => {
    const [plan] = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, input.planId));
    if (!plan || !plan.isActive || plan.priceTzs <= 0) throw bad("That package cannot be purchased.");
    if (!isPlanConfigured(plan)) throw bad(`${plan.name} is not open for purchase yet: its usage allowance is still being configured.`);
    const ent = await entitlements(tx, u.id);
    const pending = await tx.select().from(payments).where(and(eq(payments.userId, u.id), eq(payments.status, "pending")));
    if (pending.some((p: any) => Date.now() - new Date(p.createdAt).getTime() < 10 * 60_000)) throw conflict("You have a payment in progress. Complete it or wait a few minutes before trying again.");
    const purpose = ent.plan.id === plan.id ? "renewal" : plan.priceTzs > ent.plan.priceTzs ? "upgrade" : "new";
    return { plan, purpose };
  });
  const key = `k${randomToken(14)}`; // Snippe idempotency keys must be ≤ 30 chars
  const [p] = await asSystem((tx) => tx.insert(payments).values({
    userId: u.id, planId: plan.id, method: input.method, purpose, amount: plan.priceTzs, currency: "TZS", status: "created",
    idempotencyKey: key, phoneMasked: phone ? maskPhone(phone) : null,
  }).returning());
  const webhookUrl = `${origin(c)}/api/webhooks/snippe`;
  const metadata = { kikoa_payment_id: p.id, plan: plan.id };
  try {
    if (input.method === "mobile_money") {
      const r = await createMobileMoneyPayment({
        amount: plan.priceTzs, phone: phone!, firstname: input.firstName ?? (u.name?.split(" ")[0] || "KIKOA"), lastname: input.lastName ?? (u.name?.split(" ").slice(1).join(" ") || "Customer"),
        email: u.email, webhookUrl, metadata, idempotencyKey: key,
      });
      await asSystem((tx) => tx.update(payments).set({ providerReference: r.reference, status: "pending", expiresAt: r.expires_at ? new Date(r.expires_at) : null, updatedAt: new Date() }).where(eq(payments.id, p.id)));
    } else {
      const r = await createCheckoutSession({
        amount: plan.priceTzs, description: `KIKOA AI ${plan.name} — 1 month`, redirectUrl: `${origin(c)}/app/billing?payment=${p.id}`, webhookUrl,
        customer: { name: u.name ?? undefined, email: u.email }, metadata, idempotencyKey: key,
      });
      await asSystem((tx) => tx.update(payments).set({ providerReference: r.reference, checkoutUrl: r.checkout_url, status: "pending", expiresAt: r.expires_at ? new Date(r.expires_at) : null, updatedAt: new Date() }).where(eq(payments.id, p.id)));
    }
  } catch (e) {
    await asSystem((tx) => tx.update(payments).set({ status: "failed", failureReason: (e as Error).message.slice(0, 300), updatedAt: new Date() }).where(eq(payments.id, p.id)));
    throw e;
  }
  await audit({ actorId: u.id, action: "payment.created", targetType: "payment", targetId: p.id, metadata: { plan: plan.id, method: input.method, amount: plan.priceTzs } });
  const [fresh] = await asSystem((tx) => tx.select().from(payments).where(eq(payments.id, p.id)));
  return ok(c, fresh, 201);
});

const lastPoll = new Map<string, number>();
billingRoutes.get("/billing/payments/:id", async (c) => {
  const u = userOf(c);
  const [p] = await asUser(u.id, (tx) => tx.select().from(payments).where(and(eq(payments.id, c.req.param("id")), eq(payments.userId, u.id))));
  if (!p) throw notFound("Payment");
  // Delayed webhook fallback: confirm directly with Snippe (throttled per payment).
  if (["pending", "created"].includes(p.status) || (p.status === "completed" && !p.appliedAt)) {
    if (Date.now() - (lastPoll.get(p.id) ?? 0) > 5000) {
      lastPoll.set(p.id, Date.now());
      const fresh = await confirmPaymentWithProvider(p.id).catch(() => p);
      return ok(c, fresh);
    }
  }
  return ok(c, p);
});

billingRoutes.post("/billing/change", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ action: z.enum(["downgrade", "cancel", "undo"]), planId: z.string().optional() }));
  const sub = await asUser(u.id, async (tx) => {
    const [s] = await tx.select().from(subscriptions).where(eq(subscriptions.userId, u.id));
    if (!s || s.planId === "free") throw bad("You are on the Free package.");
    return s;
  });
  const set = input.action === "cancel" ? { cancelAtPeriodEnd: true, scheduledPlanId: "free" }
    : input.action === "undo" ? { cancelAtPeriodEnd: false, scheduledPlanId: null }
    : { scheduledPlanId: input.planId ?? "free", cancelAtPeriodEnd: input.planId === "free" };
  await asSystem((tx) => tx.update(subscriptions).set({ ...set, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id)));
  await audit({ actorId: u.id, action: `subscription.${input.action}`, targetType: "subscription", targetId: sub.id, metadata: set });
  return ok(c, { ...sub, ...set });
});

/* ---------------------------------------------------------------- webhook (public) */

export const webhookRoutes = new Hono();

webhookRoutes.post("/webhooks/snippe", async (c) => {
  const raw = await c.req.text(); // raw body: required for signature verification
  if (raw.length > 100_000) return c.json({ ok: false }, 413);
  const { webhookSecret } = await snippeConfig();
  if (!webhookSecret) return c.json({ ok: false, error: "not configured" }, 503);
  const v = verifySnippeSignature(raw, c.req.header("x-webhook-timestamp"), c.req.header("x-webhook-signature"), webhookSecret);
  if (!v.ok) {
    await audit({ action: "webhook.rejected", metadata: { provider: "snippe", reason: v.reason }, ip: c.req.header("x-nf-client-connection-ip") ?? null });
    return c.json({ ok: false, error: "invalid signature" }, 400);
  }
  let event: any;
  try { event = JSON.parse(raw); } catch { return c.json({ ok: false }, 400); }
  const id = String(event.id ?? `${event.type ?? event.event}:${event.data?.reference ?? event.reference}:${c.req.header("x-webhook-timestamp")}`);
  const type = String(event.type ?? event.event ?? "");
  const data = event.data ?? event;
  const inserted = await asSystem((tx) => tx.insert(webhookEvents).values({ id, provider: "snippe", type, reference: data.reference ?? null }).onConflictDoNothing().returning());
  if (!inserted.length) return c.json({ ok: true, duplicate: true });
  if (!type.startsWith("payment.")) return c.json({ ok: true, ignored: true });
  const paymentId = data.metadata?.kikoa_payment_id;
  const [p] = await asSystem((tx) => paymentId && /^[0-9a-f-]{36}$/.test(paymentId)
    ? tx.select().from(payments).where(eq(payments.id, paymentId))
    : tx.select().from(payments).where(eq(payments.providerReference, String(data.reference ?? ""))));
  if (!p) return c.json({ ok: true, unmatched: true });
  // Never trust the webhook body alone: re-confirm the status with Snippe server-side.
  await confirmPaymentWithProvider(p.id).catch((e) => console.error("confirm after webhook failed", e.message));
  return c.json({ ok: true });
});
