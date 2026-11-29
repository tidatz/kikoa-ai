import { eq } from "drizzle-orm";
import { systemSettings } from "../db/schema.ts";
import { asSystem } from "./db.ts";

export type Provider = "anthropic" | "openai" | "gemini" | "openrouter";
export interface ModelRoute { provider: Provider; model: string; maxOutputTokens: number; temperature?: number }
export type RouteKey = "requirements" | "architecture" | "codegen" | "retrieval" | "review" | "debug";

/**
 * Defaults only. Super Admin edits these in AI Configuration; the stored value wins.
 * Model ids are never referenced anywhere else in the codebase.
 */
export const DEFAULT_SETTINGS = {
  "ai.routing": {
    requirements: { provider: "anthropic", model: "claude-haiku-5-5", maxOutputTokens: 4000 },
    architecture: { provider: "anthropic", model: "claude-sonnet-5-5", maxOutputTokens: 6000 },
    codegen: { provider: "anthropic", model: "claude-sonnet-5-5", maxOutputTokens: 24000 },
    retrieval: { provider: "anthropic", model: "claude-haiku-5-5", maxOutputTokens: 600 },
    review: { provider: "anthropic", model: "claude-haiku-5-5", maxOutputTokens: 3000 },
    debug: { provider: "anthropic", model: "claude-sonnet-5-5", maxOutputTokens: 16000 },
  } as Record<RouteKey, ModelRoute>,
  "ai.limits": {
    maxRetries: 2, // debugging rounds after failed checks
    maxTasksPerBuild: 4, // fewer, larger tasks: cheaper and more coherent output
    maxContextChars: 60000, // cap on file content sent per call
    maxFilesPerProject: 60,
    maxProjectBytes: 1_500_000,
    providerTimeoutMs: 240000,
    jobTimeoutMinutes: 14,
  },
  // AI Coins charged per successful chargeable task. Shown to the user before each run.
  "ai.pricing": { plan: 1, build: 3, modify: 1 },
  // Approximate provider price per million tokens (USD) for internal cost reporting only.
  "ai.costs": {
    "claude-haiku-5-5": { input: 1, output: 5 },
    "claude-sonnet-5-5": { input: 3, output: 15 },
  } as Record<string, { input: number; output: number }>,
  "platform.hosting": { netlifySiteId: null as string | null, appHosts: [] as string[] },
};

type Settings = typeof DEFAULT_SETTINGS;
const cache = new Map<string, { v: unknown; at: number }>();

export async function getSetting<K extends keyof Settings>(key: K): Promise<Settings[K]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.v as Settings[K];
  const [row] = await asSystem((tx) => tx.select().from(systemSettings).where(eq(systemSettings.key, key)));
  const value = row ? { ...(DEFAULT_SETTINGS[key] as object), ...(row.value as object) } : DEFAULT_SETTINGS[key];
  cache.set(key, { v: value, at: Date.now() });
  return value as Settings[K];
}

export async function setSetting<K extends keyof Settings>(key: K, value: Settings[K], actorId: string) {
  await asSystem((tx) => tx.insert(systemSettings).values({ key, value: value as any, updatedBy: actorId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value: value as any, updatedBy: actorId, updatedAt: new Date() } }));
  cache.delete(key);
}
