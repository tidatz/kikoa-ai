import type { Config } from "@netlify/functions";
import { sign } from "../../server/crypto.ts";

/**
 * Every 10 minutes: recover interrupted jobs, reconcile pending Snippe payments, process
 * subscription period ends and expire stale approvals. The work runs in the API route.
 */
export default async () => {
  const base = process.env.URL;
  if (!base) return;
  const ts = Date.now().toString();
  const res = await fetch(`${base}/api/internal/cron`, {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ ts, sig: await sign("cron", ts) }),
  });
  console.log("maintenance", res.status, await res.text().catch(() => ""));
};

export const config: Config = { schedule: "*/10 * * * *" };
