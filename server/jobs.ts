import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { jobRuns } from "../db/schema.ts";
import { asSystem, type Tx } from "./db.ts";
import { conflict } from "./http.ts";
import { refundJob, reserveCoins } from "./billing/coins.ts";
import { sign } from "./crypto.ts";

export type JobRow = typeof jobRuns.$inferSelect;

/**
 * Persists a job, reserves coins atomically, then hands it to the background worker.
 * - Same idempotency key → the existing job is returned (no second charge).
 * - One active AI generation job per project (unique partial index).
 */
export async function enqueueJob(opts: {
  userId: string; projectId: string | null; kind: string; input: Record<string, unknown>;
  idempotencyKey?: string | null; coins: number; reason: string; origin: string;
  beforeTrigger?: (jobId: string, tx: Tx) => Promise<void>;
}) {
  if (opts.idempotencyKey) {
    const [dup] = await asSystem((tx) => tx.select().from(jobRuns).where(and(eq(jobRuns.userId, opts.userId), eq(jobRuns.idempotencyKey, opts.idempotencyKey!))));
    if (dup) return { job: dup, duplicate: true };
  }
  const id = randomUUID();
  let job: JobRow;
  try {
    // The worker must never see a job before its debit and resume tasks commit.
    job = await asSystem(async tx => {
      const [created] = await tx.insert(jobRuns).values({
        id, userId: opts.userId, projectId: opts.projectId, kind: opts.kind, input: opts.input,
        idempotencyKey: opts.idempotencyKey ?? null, status: "queued", stage: "queued",
        coinsReserved: Math.max(0, opts.coins),
        events: [{ at: new Date().toISOString(), type: "queued", message: "Queued" }],
      }).returning();
      if (opts.coins > 0) await reserveCoins(tx, { userId: opts.userId, amount: opts.coins, jobId: id, projectId: opts.projectId, reason: opts.reason });
      await opts.beforeTrigger?.(id, tx);
      return created;
    });
  } catch (e: any) {
    if (String(e?.message ?? e).includes("job_runs_one_active_ai_idx") || e?.code === "23505" || String(e?.cause?.code) === "23505") {
      throw conflict("Another AI task is already running for this project. Wait for it to finish.");
    }
    throw e;
  }
  await triggerWorker(id, opts.origin);
  return { job, duplicate: false };
}

export async function triggerWorker(jobId: string, origin: string) {
  const ts = Date.now().toString();
  const sig = await sign("worker", `${jobId}.${ts}`);
  try {
    const res = await fetch(`${origin}/.netlify/functions/worker`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId, ts, sig }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status >= 400) console.error("worker trigger failed", res.status);
  } catch (e) {
    // The recovery cron re-dispatches queued jobs, so a failed trigger is not fatal.
    console.error("worker trigger error", (e as Error).message);
  }
}

export async function addEvent(jobId: string, type: string, message: string, data?: unknown) {
  const ev = JSON.stringify([{ at: new Date().toISOString(), type, message: message.slice(0, 500), ...(data ? { data } : {}) }]);
  await asSystem((tx) => tx.execute(sql`update job_runs set events = (case when jsonb_array_length(events) > 300 then events - 0 else events end) || ${ev}::jsonb, heartbeat_at = now() where id = ${jobId}`));
}

export async function setStage(jobId: string, stage: string, progress: number, message?: string) {
  await asSystem((tx) => tx.update(jobRuns).set({ stage, progress: Math.min(100, Math.round(progress)), heartbeatAt: new Date() }).where(eq(jobRuns.id, jobId)));
  if (message) await addEvent(jobId, "stage", message);
}

/** Claims a job for this worker. Returns null if another worker owns it or it is finished. */
export async function claimJob(jobId: string): Promise<JobRow | null> {
  const r: any = await asSystem((tx) => tx.execute(sql`update job_runs set status = 'running', attempts = attempts + 1,
      started_at = coalesce(started_at, now()), heartbeat_at = now()
    where id = ${jobId} and attempts < 3 and (status = 'queued' or (status = 'running' and heartbeat_at < now() - interval '3 minutes'))
    returning id`));
  if (!(r.rows ?? r).length) return null;
  const [job] = await asSystem((tx) => tx.select().from(jobRuns).where(eq(jobRuns.id, jobId)));
  return job;
}

export async function finishJob(job: JobRow, result: { ok: boolean; output?: unknown; error?: string; refund?: boolean; charged?: number }) {
  await asSystem(async tx => {
    const [current] = await tx.select().from(jobRuns).where(eq(jobRuns.id,job.id)).for("update");
    if (!current || !["queued","running"].includes(current.status) || current.attempts !== job.attempts) return;
    const needsRefund = !result.ok && result.refund !== false && current.coinsReserved > 0;
    const refund = needsRefund ? await refundJob(tx,job.id, `Refund: ${job.kind} did not produce a usable result`) : null;
    if (needsRefund && !refund) throw new Error("Missing reservation ledger entry");
    const status = result.ok ? "succeeded" : "failed";
    const now = new Date();
    const events = current.events.slice(-298);
    if (refund) events.push({at:now.toISOString(),type:"refund",message:`${refund.amount} AI Coins returned. See Billing for details.`});
    events.push({at:now.toISOString(), type:status, message:result.ok ? "Completed" : ("Failed: "+(result.error ?? "unknown error")).slice(0,500)});
    await tx.update(jobRuns).set({
      status, events, output: result.output ?? null, error: result.error?.slice(0,1000) ?? null,
      coinsCharged: result.ok ? (result.charged ?? current.coinsReserved) : refund ? 0 : current.coinsReserved,
      progress:100, finishedAt:now, heartbeatAt:now,
    }).where(eq(jobRuns.id,job.id));
  });
}

/** Recovery: re-dispatch queued jobs whose trigger was lost and fail jobs that exhausted attempts. */
export async function recoverJobs(origin: string) {
  const stale: any = await asSystem((tx) => tx.execute(sql`select id, attempts, status from job_runs
    where (status = 'queued' and created_at < now() - interval '2 minutes')
       or (status = 'running' and heartbeat_at < now() - interval '16 minutes') limit 20`));
  let redispatched = 0, failed = 0;
  for (const j of stale.rows ?? stale) {
    if (Number(j.attempts) >= 3) {
      const [job] = await asSystem((tx) => tx.select().from(jobRuns).where(eq(jobRuns.id, j.id)));
      await finishJob(job, { ok: false, error: "The job stopped responding after 3 attempts." });
      failed++;
    } else {
      if (j.status === "running") {
        const [reset] = await asSystem(tx => tx.update(jobRuns).set({ status: "queued" }).where(and(
          eq(jobRuns.id,j.id),eq(jobRuns.status,"running"),eq(jobRuns.attempts,Number(j.attempts)),
          sql`heartbeat_at < now() - interval '16 minutes'`
        )).returning({id:jobRuns.id}));
        if (!reset) continue;
      }
      await triggerWorker(j.id, origin);
      redispatched++;
    }
  }
  return { redispatched, failed };
}
