import { matchesReservedCheckout } from "../billing/checkout-recovery.ts";
import { Hono } from "hono";
import { z } from "zod";
import { desc, eq, and, inArray, isNull, sql } from "drizzle-orm";
import { coinAccounts, payments, subscriptionPlans, subscriptions, coinTransactions, webhookEvents, projects } from "../../db/schema.ts";
import { asSystem, asUser, type Tx } from "../db.ts";
import { body, ok, bad, conflict, notFound, unavailable, providerError } from "../http.ts";
import { userOf, type AuthUser } from "../auth.ts";
import { entitlements, isPlanConfigured } from "../billing/entitlements.ts";
import { createCheckoutSession, createMobileMoneyPayment, getSession, maskPhone, normalizeTzPhone, parseSnippeEvent, snippeCheckoutUrl, snippeConfig, snippeReference, SnippeResponseError, verifySnippeSignature } from "../billing/snippe.ts";
import { confirmPaymentWithProvider, lockBillingAccount } from "../billing/subscriptions.ts";
import { COIN_TOPUP_PRICE_TZS, MAX_COIN_TOPUP_QUANTITY } from "../billing/coin-topup.ts";
import { randomToken } from "../crypto.ts";
import { rateLimit } from "../ratelimit.ts";
import { audit } from "../audit.ts";

type Env = { Variables: { user: AuthUser } };
export const billingRoutes = new Hono<Env>();
function snippeCallbackOrigin(requestUrl: string) {
  try {
    // Prefer the Netlify primary domain / explicit server config to the incoming Host.
    const url = new URL(process.env.SNIPPE_PUBLIC_ORIGIN || process.env.URL || requestUrl);
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch { /* misconfigured */ }
  throw unavailable("Payments require a public HTTPS address for KIKOA.");
}
type Payment = typeof payments.$inferSelect;
const publicPayment = ({ idempotencyKey: _key, ...payment }: Payment) => ({ ...payment, checkoutUrl: snippeCheckoutUrl(payment.checkoutUrl) });
const paymentExpiry = (p: Payment) => p.expiresAt?.getTime() ??
  p.createdAt.getTime() + (p.method === "checkout" ? 60 : 240) * 60_000;
function providerExpiry(value: unknown) {
  if (typeof value !== "string") return null;
  const expires = new Date(value);
  return Number.isFinite(expires.getTime()) ? expires : null;
}

billingRoutes.get("/billing", async (c) => {
  const u = userOf(c);
  const cfg = await snippeConfig();
  const data = await asUser(u.id, async (tx) => {
    const ent = await entitlements(tx, u.id);
    const plans = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true)).orderBy(subscriptionPlans.sort);
    const [account] = await tx.select({ balance: coinAccounts.balance }).from(coinAccounts).where(eq(coinAccounts.userId, u.id));
    const pays = await tx.select().from(payments).where(eq(payments.userId, u.id)).orderBy(desc(payments.createdAt)).limit(50);
    const ledger = await tx.select({ t: coinTransactions, projectName: projects.name }).from(coinTransactions)
      .leftJoin(projects, eq(projects.id, coinTransactions.projectId)).where(eq(coinTransactions.userId, u.id)).orderBy(desc(coinTransactions.createdAt)).limit(200);
    const totals: any = await tx.execute(sql`select
        coalesce(sum(amount) filter (where type in ('initial_grant','monthly_grant','topup_grant') or (type='adjustment' and amount>0)),0)::int as added,
        coalesce(-sum(amount) filter (where type = 'charge'),0)::int as consumed,
        coalesce(sum(amount) filter (where type = 'refund'),0)::int as refunds,
        coalesce(-sum(amount) filter (where type = 'expire' or (type='adjustment' and amount<0)),0)::int as removed
      from coin_transactions where user_id = ${u.id}`);
    const tokens: any = await tx.execute(sql`select coalesce(sum(input_tokens),0)::int as input, coalesce(sum(output_tokens),0)::int as output, count(*)::int as calls
      from usage_ledger where user_id = ${u.id} and created_at > now() - interval '30 days'`);
    return {
      balance: account?.balance,
      entitlements: { plan: ent.plan, state: ent.state, dailyCap: ent.dailyCap, monthlyCap: ent.monthlyCap, subscription: ent.subscription },
      plans: plans.map((p: any) => ({ ...p, configured: isPlanConfigured(p) })), payments: pays.map(publicPayment),
      ledger: ledger.map((r: any) => ({ ...r.t, projectName: r.projectName })), totals: (totals.rows ?? totals)[0], tokens: (tokens.rows ?? tokens)[0],
      paymentsAvailable: !!cfg.apiKey && !!cfg.webhookSecret, coinTopUpPriceTzs: COIN_TOPUP_PRICE_TZS,
    };
  });
  return ok(c, data);
});

async function requirePaymentsAvailable() {
  const cfg = await snippeConfig();
  if (!cfg.apiKey || !cfg.webhookSecret) throw unavailable("Payments are not available yet: the Snippe integration has not been configured by KIKOA.");
}

/** Called under the account's payment lock so one active attempt can be reused or blocked safely. */
async function existingCheckout(tx: Tx, userId: string, matches: (p: Payment) => boolean) {
  const pending: Payment[] = await tx.select().from(payments).where(and(eq(payments.userId, userId), inArray(payments.status, ["created", "pending"])));
  const current = pending.filter((p) => paymentExpiry(p) > Date.now());
  if (!current.length) return null;
  if (current.length === 1 && current[0].method === "checkout" && matches(current[0]) && snippeCheckoutUrl(current[0].checkoutUrl)) return current[0];
  throw conflict("You have a payment in progress. Check Billing and wait for it to complete or expire before trying again.");
}

async function startSnippePayment(
  p: Payment,
  u: AuthUser,
  origin: string,
  offer: { description: string; phone?: string | null; firstName?: string; lastName?: string },
) {
  const webhookUrl = `${origin}/api/webhooks/snippe`;
  const metadata: Record<string, string> = p.purpose === "coin_topup"
    ? { kikoa_payment_id: p.id, purchase_type: "coin_topup", coin_quantity: String(p.coinQuantity) }
    : { kikoa_payment_id: p.id, plan: p.planId! };
  const common = { amount: p.amount, webhookUrl, metadata, idempotencyKey: p.idempotencyKey };
  try {
    const r = p.method === "mobile_money" ? await createMobileMoneyPayment({
      ...common, phone: offer.phone!, firstname: offer.firstName ?? (u.name?.split(" ")[0] || "KIKOA"),
      lastname: offer.lastName ?? (u.name?.split(" ").slice(1).join(" ") || "Customer"), email: u.email,
    }) : await createCheckoutSession({
      ...common, description: offer.description, redirectUrl: `${origin}/app/billing?payment=${p.id}`,
      customer: { name: u.name ?? undefined, email: u.email },
    });
    const checkoutUrl = p.method === "checkout" ? snippeCheckoutUrl(r.checkout_url) : null;
    if (!snippeReference(r.reference) || (p.method === "checkout" && !checkoutUrl)) throw new Error("Invalid payment response.");
    // A signed callback may already have reconciled the row; never overwrite its status.
    await asSystem(async (tx) => {
      const [current] = await tx.select().from(payments).where(eq(payments.id, p.id)).for("update");
      if (!current || (current.providerReference && current.providerReference !== r.reference)) throw new Error("Unexpected payment reference.");
      await tx.update(payments).set({
        providerReference: r.reference, status: current.status === "created" ? "pending" : current.status,
        checkoutUrl, expiresAt: providerExpiry(r.expires_at), updatedAt: new Date(),
      }).where(eq(payments.id, p.id));
    });
  } catch (e) {
    const upstream = e instanceof SnippeResponseError ? e.upstreamStatus : null;
    // A timeout/5xx may have created a payment. Block another attempt until reconciliation/expiry.
    const rejected = upstream !== null && [400, 401, 403, 404, 422].includes(upstream);
    await asSystem((tx) => tx.update(payments).set({
      status: rejected ? "failed" : "created",
      failureReason: rejected ? "Snippe rejected the payment request." : "Snippe has not confirmed this attempt yet.",
      updatedAt: new Date(),
    }).where(and(eq(payments.id, p.id), eq(payments.status, "created"), isNull(payments.providerReference))));
    if (rejected) throw providerError("Snippe", upstream, "Payment request declined by the provider.");
    throw unavailable("Snippe has not confirmed this attempt. Check Billing before trying again.");
  }
  await audit({ actorId: u.id, action: "payment.created", targetType: "payment", targetId: p.id,
    metadata: { plan: p.planId, purpose: p.purpose, coinQuantity: p.coinQuantity, method: p.method, amount: p.amount },
  });
  const [fresh] = await asSystem((tx) => tx.select().from(payments).where(eq(payments.id, p.id)));
  return publicPayment(fresh);
}

billingRoutes.post("/billing/checkout", rateLimit("checkout", 6, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({
    planId: z.string().max(40), method: z.enum(["mobile_money", "checkout"]),
    phone: z.string().max(20).optional(), firstName: z.string().trim().min(1).max(60).optional(), lastName: z.string().trim().min(1).max(60).optional(),
  }));
  await requirePaymentsAvailable();
  const phone = input.method === "mobile_money" ? normalizeTzPhone(input.phone ?? "") : null;
  if (input.method === "mobile_money" && !phone) throw bad("Enter a Tanzanian mobile number, e.g. 0712 345 678.");
  const origin = snippeCallbackOrigin(c.req.url);
  const { p, plan, isNew } = await asSystem(async (tx) => {
    await lockBillingAccount(tx, u.id);
    const [plan] = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, input.planId));
    if (!plan || !plan.isActive || plan.priceTzs < 500) throw bad("That package cannot be purchased.");
    if (!isPlanConfigured(plan)) throw bad(`${plan.name} is not open for purchase yet: its coin allocation is still being configured.`);
    const ent = await entitlements(tx, u.id);
    if (plan.priceTzs < ent.plan.priceTzs && ent.subscription?.currentPeriodEnd &&
        new Date(ent.subscription.currentPeriodEnd).getTime() > Date.now()) {
      throw bad("Your current package is still active. Buy the lower package when this period ends.");
    }
    const active = await existingCheckout(tx, u.id, (old) => input.method === "checkout" && old.purpose !== "coin_topup" && old.planId === plan.id);
    if (active) return { p: active, plan, isNew: false };
    const purpose = ent.plan.id === plan.id ? "renewal" : plan.priceTzs > ent.plan.priceTzs ? "upgrade" : "new";
    const [p] = await tx.insert(payments).values({
      userId: u.id, planId: plan.id, method: input.method, purpose, amount: plan.priceTzs, currency: "TZS", status: "created",
      idempotencyKey: `k${randomToken(14)}`, phoneMasked: phone ? maskPhone(phone) : null,
    }).returning();
    return { p, plan, isNew: true };
  });
  if (!isNew) return ok(c, publicPayment(p));
  return ok(c, await startSnippePayment(p, u, origin, {
    description: `KIKOA AI ${plan.name} (1 month)`, phone, firstName: input.firstName, lastName: input.lastName,
  }), 201);
});

billingRoutes.post("/billing/coins/checkout", rateLimit("checkout", 6, 60_000), async (c) => {
  const u = userOf(c);
  const { quantity } = await body(c, z.strictObject({
    quantity: z.number().int().min(1).max(MAX_COIN_TOPUP_QUANTITY),
    method: z.literal("checkout"),
  }));
  await requirePaymentsAvailable();
  const origin = snippeCallbackOrigin(c.req.url);
  const amount = quantity * COIN_TOPUP_PRICE_TZS;
  const { p, isNew } = await asSystem(async (tx) => {
    await lockBillingAccount(tx, u.id);
    const active = await existingCheckout(tx, u.id, (old) => old.purpose === "coin_topup" && old.coinQuantity === quantity && old.amount === amount);
    if (active) return { p: active, isNew: false };
    const [p] = await tx.insert(payments).values({
      userId: u.id, purpose: "coin_topup", coinQuantity: quantity, method: "checkout", amount,
      currency: "TZS", status: "created", idempotencyKey: `k${randomToken(14)}`,
    }).returning();
    return { p, isNew: true };
  });
  if (!isNew) return ok(c, publicPayment(p));
  return ok(c, await startSnippePayment(p, u, origin, { description: `KIKOA AI Coin top-up (${quantity})` }), 201);
});

const lastPoll = new Map<string, number>();
billingRoutes.get("/billing/payments/:id", async (c) => {
  const u = userOf(c);
  if (!z.string().uuid().safeParse(c.req.param("id")).success) throw notFound("Payment");
  const [p] = await asUser(u.id, (tx) => tx.select().from(payments).where(and(eq(payments.id, c.req.param("id")), eq(payments.userId, u.id))));
  if (!p) throw notFound("Payment");
  // Delayed webhook fallback: confirm directly with Snippe (throttled per payment).
  if (["pending", "created"].includes(p.status) || (p.status === "completed" && !p.appliedAt)) {
    if (Date.now() - (lastPoll.get(p.id) ?? 0) > 5000) {
      if (lastPoll.size >= 1024) lastPoll.delete(lastPoll.keys().next().value!);
      lastPoll.set(p.id, Date.now());
      const fresh = await confirmPaymentWithProvider(p.id).catch(() => p);
      return ok(c, publicPayment(fresh ?? p));
    }
  }
  return ok(c, publicPayment(p));
});

billingRoutes.post("/billing/change", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ action: z.enum(["downgrade", "cancel", "undo"]), planId: z.string().optional() }));
  if (input.action === "downgrade" && input.planId && input.planId !== "free") {
    throw bad("To switch to another paid package, purchase it when your current period ends.");
  }
  const set = input.action === "undo" ? { cancelAtPeriodEnd: false, scheduledPlanId: null }
    : { cancelAtPeriodEnd: true, scheduledPlanId: "free" };
  const sub = await asSystem(async (tx) => {
    await lockBillingAccount(tx, u.id);
    const [s] = await tx.select().from(subscriptions).where(eq(subscriptions.userId, u.id)).for("update");
    if (!s || s.planId === "free") throw bad("You are on the Free package.");
    const [updated] = await tx.update(subscriptions).set({ ...set, updatedAt: new Date() })
      .where(eq(subscriptions.id, s.id)).returning();
    return updated;
  });
  await audit({ actorId: u.id, action: `subscription.${input.action}`, targetType: "subscription", targetId: sub.id, metadata: set });
  return ok(c, sub);
});

/* ---------------------------------------------------------------- webhook (public) */

export const webhookRoutes = new Hono();

webhookRoutes.post("/webhooks/snippe", async (c) => {
  const cap = 100_000;
  if (Number(c.req.header("content-length")) > cap) return c.json({ ok: false }, 413);
  const reader = c.req.raw.body?.getReader();
  if (!reader) return c.json({ ok: false }, 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > cap) { await reader.cancel().catch(() => {}); return c.json({ ok: false }, 413); }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks, length);
  const { webhookSecret } = await snippeConfig();
  if (!webhookSecret) return c.json({ ok: false, error: "not configured" }, 503);
  const v = verifySnippeSignature(raw, c.req.header("x-webhook-timestamp"), c.req.header("x-webhook-signature"), webhookSecret);
  if (!v.ok) return c.json({ ok: false, error: "invalid signature" }, 400);
  let event: ReturnType<typeof parseSnippeEvent>;
  try { event = parseSnippeEvent(raw); } catch { return c.json({ ok: false }, 400); }
  if (!event) return c.json({ ok: true, ignored: true });
  const accepted = event;
  const [seen] = await asSystem((tx) => tx.select({ id: webhookEvents.id }).from(webhookEvents).where(eq(webhookEvents.id, accepted.id)));
  if (seen) return c.json({ ok: true, duplicate: true });
  let payment = await asSystem(async (tx) => {
    const matches = and(eq(payments.provider, "snippe"), eq(payments.method, accepted.method));
    const [p] = await tx.select().from(payments).where(and(matches, eq(payments.providerReference, accepted.reference)));
    if (p) return p;
    if (!accepted.paymentId) return null;
    // A signed webhook can arrive before the creation request completed. Use KIKOA-owned
    // metadata only to recover a reserved attempt with no reference, never to retarget one.
    const [reserved] = await tx.select().from(payments).where(and(matches, eq(payments.id, accepted.paymentId),
      eq(payments.status, "created"), isNull(payments.providerReference)));
    return reserved;
  });
  if (!payment && accepted.method === "checkout" && !accepted.paymentId) {
    // Hosted completion events need not include metadata. For a lost creation response,
    // use the merchant-authenticated session's saved KIKOA ID, never a client-supplied ID.
    try {
      const session = await getSession(accepted.reference);
      const savedId = session.metadata?.kikoa_payment_id;
      if (session.reference === accepted.reference &&
          typeof savedId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(savedId)) {
        const [reserved] = await asSystem((tx) => tx.select().from(payments).where(and(
          eq(payments.id, savedId), eq(payments.provider, "snippe"), eq(payments.method, "checkout"),
          eq(payments.status, "created"), isNull(payments.providerReference),
        )));
        if (reserved && matchesReservedCheckout(session, accepted.reference, reserved)) payment = reserved;
      }
    } catch {
      return c.json({ ok: false }, 503);
    }
  }
  if (!payment) return c.json({ ok: true, unmatched: true });
  try {
    const p = await confirmPaymentWithProvider(payment.id, accepted.reference);
    if (!p) return c.json({ ok: false }, 503);
    // A settled callback can arrive before the provider status endpoint catches up.
    // Let Snippe retry, and leave cron/polling as the independent recovery paths.
    const expected = accepted.type.slice("payment.".length);
    if (expected === "completed" && !p.appliedAt) return c.json({ ok: false }, 503);
    if (accepted.method === "mobile_money" && p.status === "pending") return c.json({ ok: false }, 503);
    await asSystem((tx) => tx.insert(webhookEvents).values({
      id: accepted.id, provider: "snippe", type: accepted.type, reference: accepted.reference,
    }).onConflictDoNothing());
    return c.json({ ok: true });
  } catch {
    // A failed reconciliation is deliberately not recorded as a successful delivery.
    console.error("Snippe webhook reconciliation failed", payment.id);
    return c.json({ ok: false }, 503);
  }
});
