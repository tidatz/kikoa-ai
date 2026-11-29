import type { Config } from "@netlify/functions";
import { verifySignature } from "../../server/crypto.ts";
import { runJob } from "../../server/worker.ts";

/**
 * Background worker (up to 15 minutes). Runs AI builds, sandbox commands, deployments and
 * database provisioning outside the request path. Invocations must be signed by the KIKOA API.
 */
export default async (req: Request) => {
  const { jobId, ts, sig } = await req.json().catch(() => ({}));
  if (!jobId || !ts || !sig || Math.abs(Date.now() - Number(ts)) > 5 * 60_000) return;
  if (!(await verifySignature("worker", `${jobId}.${ts}`, String(sig)))) return;
  await runJob(String(jobId));
};

export const config: Config = { background: true };
