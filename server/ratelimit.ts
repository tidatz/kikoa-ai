import type { MiddlewareHandler } from "hono";
import { AppError } from "./http.ts";

// Per-instance sliding window limiter. Financial and AI operations are additionally
// protected by database-level constraints, so this is a first line of defence only.
const buckets = new Map<string, number[]>();

export function rateLimit(name: string, limit: number, windowMs: number): MiddlewareHandler {
  return async (c, next) => {
    const user = c.get("user" as never) as { id: string } | undefined;
    const key = `${name}:${user?.id ?? c.req.header("x-nf-client-connection-ip") ?? "anon"}`;
    const now = Date.now();
    const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (hits.length >= limit) throw new AppError(429, "rate_limited", "Too many requests. Please wait a moment and try again.");
    hits.push(now);
    buckets.set(key, hits);
    if (buckets.size > 20000) buckets.clear();
    await next();
  };
}
