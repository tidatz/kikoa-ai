import { eq, sql } from "drizzle-orm";
import { subscriptionPlans, subscriptions } from "../../db/schema.ts";
import type { Tx } from "../db.ts";

export type Plan = typeof subscriptionPlans.$inferSelect;

export const isPlanConfigured = (p: Plan) => p.id === "free" || (p.monthlyCredits != null && p.dailyCap != null);

/**
 * Resolves the plan whose limits apply right now. An expired or unpaid subscription falls
 * back to Free limits without touching any user data.
 */
export async function entitlements(tx: Tx, userId: string) {
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.userId, userId));
  const plans: Plan[] = await tx.select().from(subscriptionPlans);
  const byId = Object.fromEntries(plans.map((p) => [p.id, p]));
  const free = byId.free;
  let plan: Plan = free;
  let state = "active";
  if (sub && sub.planId !== "free") {
    const p = byId[sub.planId];
    const end = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : 0;
    const graceEnd = end + (p?.graceDays ?? 0) * 86400_000;
    if (p && sub.status === "active" && Date.now() < end) plan = p;
    else if (p && ["active", "past_due"].includes(sub.status) && Date.now() < graceEnd) { plan = p; state = "grace"; }
    else state = "expired";
  }
  // Fair-use rule: Unlimited's daily ceiling never exceeds Starter's daily ceiling.
  let dailyCap = plan.dailyCap;
  if (plan.id === "unlimited") {
    const starterCap = byId.starter?.dailyCap ?? null;
    dailyCap = starterCap == null ? dailyCap : Math.min(dailyCap ?? starterCap, starterCap);
  }
  return { subscription: sub ?? null, plan, state, dailyCap, monthlyCap: plan.monthlyCredits, features: (plan.features as string[]) ?? [] };
}

export function hasFeature(ent: Awaited<ReturnType<typeof entitlements>>, f: string) {
  return ent.features.includes(f);
}

/** Usage (coins consumed net of refunds) since a point in time. Days use Tanzania time (EAT). */
export async function coinsUsedSince(tx: Tx, userId: string, since: "day" | Date) {
  const cond = since === "day"
    ? sql`created_at >= (date_trunc('day', now() at time zone 'Africa/Dar_es_Salaam') at time zone 'Africa/Dar_es_Salaam')`
    : sql`created_at >= ${since.toISOString()}`;
  const r: any = await tx.execute(sql`select coalesce(-sum(amount), 0)::int as used from coin_transactions
    where user_id = ${userId} and type in ('charge','refund') and ${cond}`);
  return Number((r.rows ?? r)[0]?.used ?? 0);
}
