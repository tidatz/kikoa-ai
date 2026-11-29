import type { Context } from "hono";
import { z } from "zod";

export class AppError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status; this.code = code; this.details = details;
  }
}

export const bad = (msg: string, details?: unknown) => new AppError(400, "invalid_request", msg, details);
export const forbidden = (msg = "You do not have permission to do this.") => new AppError(403, "forbidden", msg);
export const notFound = (what = "Resource") => new AppError(404, "not_found", `${what} not found.`);
export const conflict = (msg: string) => new AppError(409, "conflict", msg);
export const payment = (msg: string, details?: unknown) => new AppError(402, "insufficient_allowance", msg, details);
export const unavailable = (msg: string, details?: unknown) => new AppError(503, "integration_unavailable", msg, details);

export function ok<T>(c: Context, data: T, status = 200) {
  return c.json({ ok: true, data }, status as any);
}

export async function body<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw bad("Request body must be valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw bad("Some fields are invalid.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  return parsed.data;
}

export function query<S extends z.ZodTypeAny>(c: Context, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw bad("Invalid query parameters.");
  return parsed.data;
}

/** Errors from upstream providers are summarised; raw bodies may contain sensitive detail. */
export function providerError(provider: string, status: number, message?: string) {
  return new AppError(502, "provider_error", `${provider} returned an error (${status})${message ? `: ${message.slice(0, 200)}` : ""}.`);
}
