import { and, eq, isNull } from "drizzle-orm";
import { integrations } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { decryptSecret, encryptSecret } from "../crypto.ts";

/**
 * Third-party credentials. Secrets are AES-256-GCM encrypted at rest and only decrypted
 * server-side at the moment of use. API responses expose status and non-secret config only.
 */
export const USER_PROVIDERS = ["cloudflare", "netlify", "vercel", "supabase", "github", "vercel_sandbox"] as const;
export const PLATFORM_PROVIDERS = ["snippe", "openrouter", "netlify_platform", "vercel_sandbox"] as const;

export async function saveIntegration(opts: {
  scope: "user" | "platform"; ownerId: string | null; provider: string; secret: Record<string, string>;
  config?: Record<string, unknown>; label?: string;
}) {
  const secretEnc = await encryptSecret(JSON.stringify(opts.secret));
  return asSystem(async (tx) => {
    const where = and(eq(integrations.scope, opts.scope), eq(integrations.provider, opts.provider),
      opts.ownerId ? eq(integrations.ownerId, opts.ownerId) : isNull(integrations.ownerId));
    const [existing] = await tx.select().from(integrations).where(where);
    if (existing) {
      const [row] = await tx.update(integrations).set({ secretEnc, config: opts.config ?? {}, label: opts.label, status: "connected", lastVerifiedAt: new Date(), lastError: null })
        .where(eq(integrations.id, existing.id)).returning();
      return row;
    }
    const [row] = await tx.insert(integrations).values({
      scope: opts.scope, ownerId: opts.ownerId, provider: opts.provider, secretEnc, config: opts.config ?? {}, label: opts.label, lastVerifiedAt: new Date(),
    }).returning();
    return row;
  });
}

async function load(scope: "user" | "platform", ownerId: string | null, provider: string) {
  const [row] = await asSystem((tx) => tx.select().from(integrations).where(and(
    eq(integrations.scope, scope), eq(integrations.provider, provider),
    ownerId ? eq(integrations.ownerId, ownerId) : isNull(integrations.ownerId))));
  if (!row || row.status !== "connected") return null;
  return { id: row.id, config: row.config as Record<string, any>, secret: JSON.parse(await decryptSecret(row.secretEnc)) as Record<string, string> };
}

export const userSecret = (userId: string, provider: string) => load("user", userId, provider);
export const platformSecret = (provider: string) => load("platform", null, provider);

export async function markIntegrationError(id: string, message: string) {
  await asSystem((tx) => tx.update(integrations).set({ status: "invalid", lastError: message.slice(0, 300) }).where(eq(integrations.id, id)));
}

export function publicIntegration(row: typeof integrations.$inferSelect) {
  return {
    id: row.id, provider: row.provider, scope: row.scope, label: row.label, status: row.status, config: row.config,
    lastVerifiedAt: row.lastVerifiedAt, lastError: row.lastError, createdAt: row.createdAt,
  };
}
