import { and, eq, exists, or, sql } from "drizzle-orm";
import { approvals, organizationMembers, projects } from "../db/schema.ts";
import type { Tx } from "./db.ts";
import { forbidden, notFound } from "./http.ts";
import { sha256 } from "./crypto.ts";

export type Need = "read" | "write" | "admin";
const rank = { read: 1, write: 2, admin: 3 } as const;

/**
 * Loads a project the user can see (RLS already hides others) and checks the role:
 * owner/org owner/org admin → admin, developer → write, viewer → read.
 */
export function projectVisibleTo(tx: Tx, userId: string) {
  return or(eq(projects.ownerId, userId), exists(tx.select({ one: sql`1` }).from(organizationMembers).where(and(eq(organizationMembers.orgId, projects.orgId), eq(organizationMembers.userId, userId)))));
}

export async function projectFor(tx: Tx, userId: string, projectId: string, need: Need = "read") {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw notFound("Project");
  const [p] = await tx.select().from(projects).where(and(eq(projects.id, projectId), projectVisibleTo(tx, userId)));
  if (!p) throw notFound("Project");
  let level: keyof typeof rank = "read";
  if (p.ownerId === userId) level = "admin";
  else if (p.orgId) {
    const [m] = await tx.select().from(organizationMembers).where(and(eq(organizationMembers.orgId, p.orgId), eq(organizationMembers.userId, userId)));
    if (!m) throw notFound("Project");
    level = m.role === "owner" || m.role === "admin" ? "admin" : m.role === "developer" ? "write" : "read";
  } else throw notFound("Project");
  if (rank[level] < rank[need]) throw forbidden("Your role on this project does not allow this action.");
  return { project: p, level };
}

export async function createApproval(tx: Tx, opts: { userId: string; projectId?: string | null; kind: string; summary: string; payload: Record<string, unknown> }) {
  const [a] = await tx.insert(approvals).values({
    userId: opts.userId, projectId: opts.projectId ?? null, kind: opts.kind, summary: opts.summary, payload: opts.payload,
    payloadHash: sha256(JSON.stringify(opts.payload)), expiresAt: new Date(Date.now() + 24 * 3600_000),
  }).returning();
  return a;
}

/** Records an approval given synchronously by an explicit confirmation in the UI. */
export async function recordInstantApproval(tx: Tx, opts: { userId: string; projectId?: string | null; kind: string; summary: string; payload: Record<string, unknown> }) {
  const a = await createApproval(tx, opts);
  await tx.update(approvals).set({ status: "consumed", decidedAt: new Date() }).where(eq(approvals.id, a.id));
  return a;
}

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "project";
}
