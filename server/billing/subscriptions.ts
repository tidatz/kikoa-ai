import { eq, sql } from "drizzle-orm";
import { payments, subscriptionPlans, subscriptions, coinAccounts } from "../../db/schema.ts";
import { asSystem, type Tx } from "../db.ts";
import { grantCoins } from "./coins.ts";
import { getPayment, getSession, parseSnippeStatus } from "./snippe.ts";
import { audit } from "../audit.ts";

export const addBillingMonth = (d: Date) => {
  const next = new Date(d);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return next;
};
const FINAL = ["completed", "failed", "voided", "expired"];
type Payment = typeof payments.$inferSelect;
type Activation = { userId: string; plan: string; renewing: boolean };

export async function lockBillingAccount(tx: Tx, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`kikoa.billing:${userId}`}, 0))`);
}

/**
 * Applies a verified, completed payment to the user's subscription exactly once.
 * Renewal of the same active plan extends the period; any other plan starts a new period now.
 */
async function applyCompletedPayment(tx: Tx, p: Payment): Promise<Activation | null> {
  if (p.status !== "completed" || p.appliedAt) return null;
  await lockBillingAccount(tx, p.userId);
  const [plan] = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, p.planId));
  // The already-verified amount is the checkout price snapshot. Later price edits must not
  // strand a paid order; entitlement details are read from KIKOA's saved plan.
  if (!plan) throw new Error("Payment plan no longer exists.");
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.userId, p.userId)).for("update");
  const now = new Date();
  const renewing = !!(sub && sub.planId === plan.id && sub.status === "active" && sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) > now);
  const end = addBillingMonth(renewing ? new Date(sub.currentPeriodEnd) : now);
  if (sub) {
    await tx.update(subscriptions).set({
      planId: plan.id, status: "active", currentPeriodStart: renewing && sub.currentPeriodStart ? sub.currentPeriodStart : now, currentPeriodEnd: end,
      scheduledPlanId: null, cancelAtPeriodEnd: false, updatedAt: now,
    }).where(eq(subscriptions.userId, p.userId));
  } else {
    await tx.insert(subscriptions).values({ userId: p.userId, planId: plan.id, status: "active", currentPeriodStart: now, currentPeriodEnd: end });
  }
  if (plan.renewalBehavior === "reset") {
    const [acct] = await tx.select().from(coinAccounts).where(eq(coinAccounts.userId, p.userId)).for("update");
    if (acct && acct.balance > 0) {
      await grantCoins(tx, { userId: p.userId, amount: -acct.balance, type: "expire", reason: `Unused balance reset on ${plan.name} renewal`, idempotencyKey: `expire:${p.id}` });
    }
  }
  if (plan.monthlyCredits && plan.monthlyCredits > 0) {
    await grantCoins(tx, {
      userId: p.userId, amount: plan.monthlyCredits, type: "monthly_grant", paymentId: p.id,
      reason: `${plan.name} monthly allowance`, idempotencyKey: `monthly_grant:${p.id}`,
    });
  }
  await tx.update(payments).set({ appliedAt: now, updatedAt: now }).where(eq(payments.id, p.id));
  return { userId: p.userId, plan: plan.id, renewing };
}

/** Re-read the specific provider record, then serialize its DB state and entitlement update. */
export async function confirmPaymentWithProvider(paymentId: string, callbackReference?: string) {
  const [p] = await asSystem((tx) => tx.select().from(payments).where(eq(payments.id, paymentId))) as Payment[];
  if (!p || p.provider !== "snippe") return p;
  if (callbackReference && p.providerReference && callbackReference !== p.providerReference) return undefined;
  if (p.appliedAt || (!callbackReference && FINAL.includes(p.status) && p.status !== "completed")) return p;
  const reference = p.providerReference ?? callbackReference;
  if (!reference) return p;
  const data = await (p.method === "checkout" ? getSession(reference) : getPayment(reference));
  // If the creation response was lost, only this payment's signed callback may supply the
  // missing reference. Compare provider metadata too when it is returned by the API.
  if (!p.providerReference && (data.metadata?.kikoa_payment_id != null && data.metadata.kikoa_payment_id !== p.id)) return undefined;
  const { status, channel } = parseSnippeStatus(data, { method: p.method, reference, amount: p.amount, currency: p.currency });
  const { fresh, activation } = await asSystem(async (tx) => {
    const [current] = await tx.select().from(payments).where(eq(payments.id, p.id)).for("update") as Payment[];
    if (!current || (current.providerReference && current.providerReference !== reference)) return { fresh: undefined, activation: null };
    // Never rewind applied/verified payments because a slower poll saw an older state.
    if (current.appliedAt || (FINAL.includes(current.status) && status !== "completed")) return { fresh: current, activation: null };
    const now = new Date();
    const [verified] = await tx.update(payments).set({
      providerReference: reference, status, channelProvider: channel ?? current.channelProvider, reconciledAt: now, updatedAt: now,
      failureReason: status === "failed" ? "Payment was declined or timed out." : status === "expired" ? "Payment expired before completion." : null,
    }).where(eq(payments.id, current.id)).returning() as Payment[];
    const activation = status === "completed" ? await applyCompletedPayment(tx, verified) : null;
    const [fresh] = await tx.select().from(payments).where(eq(payments.id, current.id)) as Payment[];
    return { fresh, activation };
  });
  if (activation) await audit({ actorId: activation.userId, action: "subscription.activated", targetType: "payment", targetId: paymentId, metadata: { plan: activation.plan, renewing: activation.renewing } });
  return fresh;
}

/** Period-end processing: scheduled downgrades, cancellations and expiry (data is never deleted). */
export async function processSubscriptionLifecycle() {
  return asSystem(async (tx) => {
    const due: any = await tx.execute(sql`select s.*, p.grace_days from subscriptions s join subscription_plans p on p.id = s.plan_id
      where s.plan_id <> 'free' and s.status in ('active','past_due') and s.current_period_end < now() for update of s skip locked`);
    let changed = 0;
    for (const s of due.rows ?? due) {
      const graceOver = new Date(s.current_period_end).getTime() + Number(s.grace_days) * 86400_000 < Date.now();
      if (s.cancel_at_period_end || s.scheduled_plan_id === "free") {
        await tx.update(subscriptions).set({ planId: "free", status: "active", scheduledPlanId: null, cancelAtPeriodEnd: false, currentPeriodStart: new Date(), currentPeriodEnd: null, updatedAt: new Date() }).where(eq(subscriptions.id, s.id));
      } else if (graceOver) {
        await tx.update(subscriptions).set({ status: "expired", updatedAt: new Date() }).where(eq(subscriptions.id, s.id));
      } else if (s.status === "active") {
        await tx.update(subscriptions).set({ status: "past_due", updatedAt: new Date() }).where(eq(subscriptions.id, s.id));
      } else continue;
      changed++;
    }
    return changed;
  });
}
