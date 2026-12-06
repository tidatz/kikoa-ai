import { sql } from "drizzle-orm";
import { db } from "../db/index.ts";

/**
 * Every query runs inside a transaction that sets the Postgres session variables used
 * by the row-level-security policies (see migrations). Queries outside asUser/asSystem
 * must never be used to serve tenant requests. The managed role can bypass RLS.
 */
export type Tx = any;

export function asUser<T>(userId: string, fn: (tx: Tx) => T): Promise<Awaited<T>> {
  return (db as any).transaction(async (tx: Tx) => {
    await tx.execute(sql`set local role kikoa_tenant_v1`);
    await tx.execute(sql`select set_config('kikoa.user_id', ${userId}, true), set_config('kikoa.system', 'off', true)`);
    return fn(tx);
  });
}

/** Privileged access. Only call after the caller has been authorized (admin, webhooks, workers). */
export function asSystem<T>(fn: (tx: Tx) => T): Promise<Awaited<T>> {
  return (db as any).transaction(async (tx: Tx) => {
    await tx.execute(sql`select set_config('kikoa.system', 'on', true)`);
    return fn(tx);
  });
}

export function rows<T = any>(result: any): T[] {
  return (result?.rows ?? result ?? []) as T[];
}
