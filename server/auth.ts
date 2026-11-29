import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { eq, sql } from "drizzle-orm";
import { profiles, coinAccounts, coinTransactions, subscriptions } from "../db/schema.ts";
import { asSystem } from "./db.ts";
import { AppError, forbidden } from "./http.ts";
import { sha256 } from "./crypto.ts";

export interface AuthUser {
  id: string; email: string; name: string | null; role: "super_admin" | "admin" | "user";
  status: string; emailVerified: boolean;
}

const tokenCache = new Map<string, { user: { id: string; email: string; name: string | null; confirmed: boolean }; at: number }>();

/**
 * Validates the Netlify Identity access token (nf_jwt cookie or Bearer header) against the
 * Identity API itself, so a forged or expired JWT is never trusted. Cached 60 s per token.
 */
async function identityUser(token: string, origin: string) {
  const key = sha256(token);
  const hit = tokenCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.user;
  const res = await fetch(`${origin}/.netlify/identity/user`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const u: any = await res.json();
  const user = { id: u.id, email: String(u.email).toLowerCase(), name: u.user_metadata?.full_name ?? null, confirmed: !!u.confirmed_at };
  tokenCache.set(key, { user, at: Date.now() });
  if (tokenCache.size > 5000) tokenCache.clear();
  return user;
}

function superAdminEmails() {
  return (process.env.KIKOA_SUPER_ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Creates the profile, Free subscription and one-time 10-coin grant on first sign-in (idempotent). */
async function ensureProfile(u: { id: string; email: string; name: string | null }) {
  return asSystem(async (tx) => {
    const bootstrapRole = superAdminEmails().includes(u.email) ? "super_admin" : "user";
    const [existing] = await tx.select().from(profiles).where(eq(profiles.id, u.id));
    if (existing) {
      if (bootstrapRole === "super_admin" && existing.role !== "super_admin") {
        await tx.update(profiles).set({ role: "super_admin", updatedAt: new Date() }).where(eq(profiles.id, u.id));
        existing.role = "super_admin";
      }
      if (!existing.lastSeenAt || Date.now() - new Date(existing.lastSeenAt).getTime() > 10 * 60_000) {
        await tx.update(profiles).set({ lastSeenAt: new Date() }).where(eq(profiles.id, u.id));
      }
      return existing;
    }
    const [created] = await tx.insert(profiles).values({
      id: u.id, email: u.email, fullName: u.name, role: bootstrapRole, lastSeenAt: new Date(),
    }).onConflictDoNothing().returning();
    if (!created) return (await tx.select().from(profiles).where(eq(profiles.id, u.id)))[0];
    await tx.insert(subscriptions).values({ userId: u.id, planId: "free", status: "active", currentPeriodStart: new Date() }).onConflictDoNothing();
    const [plan] = await tx.execute(sql`select initial_credits from subscription_plans where id = 'free'`).then((r: any) => r.rows ?? r);
    const grant = Number(plan?.initial_credits ?? 0);
    await tx.insert(coinAccounts).values({ userId: u.id, balance: grant, lifetimeGranted: grant }).onConflictDoNothing();
    if (grant > 0) {
      await tx.insert(coinTransactions).values({
        userId: u.id, type: "initial_grant", amount: grant, balanceAfter: grant,
        reason: "Free package initial allowance (one-time)", idempotencyKey: `initial_grant:${u.id}`,
      }).onConflictDoNothing();
    }
    return created;
  });
}

export function readToken(c: Parameters<MiddlewareHandler>[0]) {
  const h = c.req.header("authorization");
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return getCookie(c, "nf_jwt") ?? null;
}

export const authenticate: MiddlewareHandler = async (c, next) => {
  const token = readToken(c);
  if (!token) throw new AppError(401, "unauthenticated", "Please sign in to continue.");
  const origin = new URL(c.req.url).origin;
  const iu = await identityUser(token, origin);
  if (!iu) throw new AppError(401, "unauthenticated", "Your session has expired. Please sign in again.");
  const p = await ensureProfile(iu);
  if (p.status === "suspended") throw new AppError(403, "account_suspended", "This account is suspended. Contact support.");
  c.set("user" as never, {
    id: p.id, email: p.email, name: p.fullName, role: p.role, status: p.status, emailVerified: iu.confirmed,
  } as never);
  await next();
};

/** Mutating requests must come from KIKOA's own origin (CSRF protection for cookie auth). */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const host = new URL(c.req.url).host;
    if (!origin || new URL(origin).host !== host) throw forbidden("Cross-site request blocked.");
  }
  await next();
};

export const requireAdmin: MiddlewareHandler = async (c, next) => {
  const u = c.get("user" as never) as AuthUser;
  if (u.role !== "admin" && u.role !== "super_admin") throw forbidden("Administrator access required.");
  await next();
};

export const requireSuperAdmin: MiddlewareHandler = async (c, next) => {
  const u = c.get("user" as never) as AuthUser;
  if (u.role !== "super_admin") throw forbidden("Super Admin access required.");
  await next();
};

export const userOf = (c: any) => c.get("user") as AuthUser;
