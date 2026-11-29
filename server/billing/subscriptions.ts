import { eq, sql } from "drizzle-orm";
import { payments, subscriptionPlans, subscriptions, coinAccounts } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { grantCoins } from "./coins.ts";
import { getPayment, getSession } from "./snippe.ts";
import { audit } from "../audit.ts";

const addMonth = (d: Date) => { const n = new Date(d); n.setMonth(n.getMonth() + 1); return n; };

/**
 * Applies a verified, completed payment to the user's subscription exactly once.
 * Renewal of the same active plan extends the period; any other plan starts a new period now.
 */
export async function applyCompletedPayment(paymentId: string) {
  return asSystem(async (tx) => {
    const r: any = await tx.execute(sql`select * from payments where id = ${paymentId} for update`);
    const p = (r.rows ?? r)[0];
    if (!p || p.status !== "completed" || p.applied_at) return false;
    const [plan] = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, p.plan_id));
    if (!plan || Number(p.amount) !== plan.priceTzs) {
      await tx.update(payments).set({ failureReason: "Amount does not match plan price; manual review required.", updatedAt: new Date() }).where(eq(payments.id, paymentId));
      return false;
    }
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.userId, p.user_id));
    const now = new Date();
    const renewing = sub && sub.planId === plan.id && sub.status === "active" && sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) > now;
    const start = renewing ? new Date(sub!.currentPeriodStart!) : now;
    const end = renewing ? addMonth(new Date(sub!.currentPeriodEnd!)) : addMonth(now);
    if (sub) {
      await tx.update(subscriptions).set({
        planId: plan.id, status: "active", currentPeriodStart: renewing ? start : now, currentPeriodEnd: end,
        scheduledPlanId: null, cancelAtPeriodEnd: false, updatedAt: now,
      }).where(eq(subscriptions.userId, p.user_id));
    } else {
      await tx.insert(subscriptions).values({ userId: p.user_id, planId: plan.id, status: "active", currentPeriodStart: now, currentPeriodEnd: end });
    }
    if (plan.renewalBehavior === "reset") {
      const [acct] = await tx.select().from(coinAccounts).where(eq(coinAccounts.userId, p.user_id));
      if (acct && acct.balance > 0) {
        await grantCoins(tx, { userId: p.user_id, amount: -acct.balance, type: "expire", reason: `Unused balance reset on ${plan.name} renewal`, idempotencyKey: `expire:${paymentId}` });
      }
    }
    if (plan.monthlyCredits && plan.monthlyCredits > 0) {
      await grantCoins(tx, {
        userId: p.user_id, amount: plan.monthlyCredits, type: "monthly_grant", paymentId,
        reason: `${plan.name} monthly allowance`, idempotencyKey: `monthly_grant:${paymentId}`,
      });
    }
    await tx.update(payments).set({ appliedAt: now, updatedAt: now }).where(eq(payments.id, paymentId));
    await audit({ actorId: p.user_id, action: "subscription.activated", targetType: "payment", targetId: paymentId, metadata: { plan: plan.id, renewing } });
    return true;
  });
}

const FINAL = ["completed", "failed", "voided", "expired"];

/** Server-side status confirmation with Snippe; used by webhooks, polling and reconciliation. */
export async function confirmPaymentWithProvider(paymentId: string) {
  const [p] = await asSystem((tx) => tx.select().from(payments).where(eq(payments.id, paymentId)));
  if (!p || !p.providerReference) return p;
  if (FINAL.includes(p.status) && (p.status !== "completed" || p.appliedAt)) return p;
  let status: string; let amount: number | null = null; let channel: string | null = null;
  if (p.method === "checkout") {
    const s = await getSession(p.providerReference);
    status = s.status === "cancelled" ? "voided" : s.status === "active" ? "pending" : s.status;
    amount = typeof s.amount === "number" ? s.amount : null;
  } else {
    const d = await getPayment(p.providerReference);
    status = d.status; amount = d.amount?.value ?? null; channel = d.channel?.provider ?? null;
  }
  if (status === "completed" && amount != null && amount !== p.amount) {
    await asSystem((tx) => tx.update(payments).set({ failureReason: "Provider amount mismatch", reconciledAt: new Date(), updatedAt: new Date() }).where(eq(payments.id, p.id)));
    return p;
  }
  if (!["pending", "completed", "failed", "voided", "expired"].includes(status)) status = "pending";
  await asSystem((tx) => tx.update(payments).set({
    status, channelProvider: channel ?? p.channelProvider, reconciledAt: new Date(), updatedAt: new Date(),
    failureReason: status === "failed" ? "Payment was declined or timed out." : status === "expired" ? "Payment expired before completion." : p.failureReason,
  }).where(eq(payments.id, p.id)));
  if (status === "completed") await applyCompletedPayment(p.id);
  const [fresh] = await asSystem((tx) => tx.select().from(payments).where(eq(payments.id, p.id)));
  return fresh;
}

/** Period-end processing: scheduled downgrades, cancellations and expiry (data is never deleted). */
export async function processSubscriptionLifecycle() {
  return asSystem(async (tx) => {
    const due: any = await tx.execute(sql`select s.*, p.grace_days from subscriptions s join subscription_plans p on p.id = s.plan_id
      where s.plan_id <> 'free' and s.status in ('active','past_due') and s.current_period_end < now()`);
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
