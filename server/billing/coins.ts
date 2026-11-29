import { and, eq, sql } from "drizzle-orm";
import { coinAccounts, coinTransactions } from "../../db/schema.ts";
import { asSystem, type Tx } from "../db.ts";
import { payment } from "../http.ts";
import { coinsUsedSince, entitlements } from "./entitlements.ts";

/**
 * Atomically reserves coins for a chargeable AI task. The account row is locked FOR UPDATE so
 * parallel requests cannot spend the same balance; the CHECK constraint forbids negatives.
 * Plan daily and monthly ceilings are enforced here, server-side.
 */
export async function reserveCoins(opts: {
  userId: string; amount: number; jobId: string; projectId?: string | null; reason: string;
}) {
  if (opts.amount <= 0) return { charged: 0 };
  return asSystem(async (tx) => {
    const lock: any = await tx.execute(sql`select balance from coin_accounts where user_id = ${opts.userId} for update`);
    const acct = (lock.rows ?? lock)[0];
    if (!acct) throw payment("No AI Coin account found.");
    const ent = await entitlements(tx, opts.userId);
    if (ent.dailyCap != null) {
      const used = await coinsUsedSince(tx, opts.userId, "day");
      if (used + opts.amount > ent.dailyCap) {
        throw payment(`Daily usage ceiling reached (${used}/${ent.dailyCap} coins today on ${ent.plan.name}). It resets at midnight East Africa Time.`,
          { reason: "daily_cap", used, cap: ent.dailyCap });
      }
    }
    if (ent.monthlyCap != null && ent.subscription?.currentPeriodStart && ent.plan.id !== "free") {
      const used = await coinsUsedSince(tx, opts.userId, new Date(ent.subscription.currentPeriodStart));
      if (used + opts.amount > ent.monthlyCap) {
        throw payment(`Monthly allowance reached (${used}/${ent.monthlyCap} coins this period).`, { reason: "monthly_cap", used, cap: ent.monthlyCap });
      }
    }
    if (Number(acct.balance) < opts.amount) {
      throw payment(`This task needs ${opts.amount} AI Coins but your balance is ${acct.balance}.`, { reason: "balance", balance: acct.balance, needed: opts.amount });
    }
    const [updated] = await tx.update(coinAccounts)
      .set({ balance: sql`${coinAccounts.balance} - ${opts.amount}`, lifetimeSpent: sql`${coinAccounts.lifetimeSpent} + ${opts.amount}`, updatedAt: new Date() })
      .where(eq(coinAccounts.userId, opts.userId)).returning();
    await tx.insert(coinTransactions).values({
      userId: opts.userId, type: "charge", amount: -opts.amount, balanceAfter: updated.balance,
      jobId: opts.jobId, projectId: opts.projectId ?? null, reason: opts.reason, idempotencyKey: `charge:${opts.jobId}`,
    });
    return { charged: opts.amount, balance: updated.balance };
  });
}

/** Refunds a job's reservation exactly once (idempotent on job id). */
export async function refundJob(jobId: string, reason: string) {
  return asSystem(async (tx) => {
    const [charge] = await tx.select().from(coinTransactions).where(and(eq(coinTransactions.jobId, jobId), eq(coinTransactions.type, "charge")));
    if (!charge) return null;
    const [already] = await tx.select().from(coinTransactions).where(eq(coinTransactions.idempotencyKey, `refund:${jobId}`));
    if (already) return already;
    const amount = -charge.amount;
    await tx.execute(sql`select 1 from coin_accounts where user_id = ${charge.userId} for update`);
    const [updated] = await tx.update(coinAccounts)
      .set({ balance: sql`${coinAccounts.balance} + ${amount}`, lifetimeSpent: sql`${coinAccounts.lifetimeSpent} - ${amount}`, updatedAt: new Date() })
      .where(eq(coinAccounts.userId, charge.userId)).returning();
    const [tx2] = await tx.insert(coinTransactions).values({
      userId: charge.userId, type: "refund", amount, balanceAfter: updated.balance, jobId, projectId: charge.projectId,
      reason, idempotencyKey: `refund:${jobId}`,
    }).returning();
    return tx2;
  });
}

export async function grantCoins(tx: Tx, opts: {
  userId: string; amount: number; type: "monthly_grant" | "adjustment" | "initial_grant" | "expire";
  reason: string; idempotencyKey: string; paymentId?: string; createdBy?: string;
}) {
  const [dup] = await tx.select().from(coinTransactions).where(eq(coinTransactions.idempotencyKey, opts.idempotencyKey));
  if (dup) return dup;
  await tx.insert(coinAccounts).values({ userId: opts.userId, balance: 0 }).onConflictDoNothing();
  await tx.execute(sql`select 1 from coin_accounts where user_id = ${opts.userId} for update`);
  const [updated] = await tx.update(coinAccounts).set({
    balance: sql`${coinAccounts.balance} + ${opts.amount}`,
    lifetimeGranted: opts.amount > 0 ? sql`${coinAccounts.lifetimeGranted} + ${opts.amount}` : coinAccounts.lifetimeGranted,
    updatedAt: new Date(),
  }).where(eq(coinAccounts.userId, opts.userId)).returning();
  const [row] = await tx.insert(coinTransactions).values({
    userId: opts.userId, type: opts.type, amount: opts.amount, balanceAfter: updated.balance, paymentId: opts.paymentId ?? null,
    reason: opts.reason, idempotencyKey: opts.idempotencyKey, createdBy: opts.createdBy ?? null,
  }).returning();
  return row;
}
