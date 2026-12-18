import { selectVerifiedBrowserDatabase } from "./browser-db-config.ts";

type Dependencies = {
  confirmTarget(ref: string): Promise<{ id: string }>;
  readKeys(ref: string): Promise<unknown>;
  probe(ref: string): Promise<unknown>;
};

/** Inspect an explicitly selected project, without creating a provider resource or applying SQL changes. */
export async function inspectDevelopmentTarget(ref: string, deps: Dependencies) {
  if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error("Choose a valid Supabase project.");
  const target = await deps.confirmTarget(ref);
  if (target.id !== ref) throw new Error("Supabase returned a different project.");
  const keys = await deps.readKeys(ref);
  const verifiedAt = new Date();
  const apiUrl = `https://${ref}.supabase.co`;
  const publicKey = (Array.isArray(keys) ? keys : []).flatMap(key => {
    if (key?.name !== "anon" && key?.type !== "publishable") return [];
    if (typeof key?.api_key !== "string") return [];
    return selectVerifiedBrowserDatabase([{ id: ref, projectId: ref, status: "active", environment: "development",
      apiUrl, anonKey: key.api_key, verifiedAt, externalRef: ref }], "development") ? [key.api_key] : [];
  })[0];
  if (!publicKey) throw new Error("No browser-safe key is available for this database.");
  const rows = await deps.probe(ref);
  if (!Array.isArray(rows) || rows[0]?.ok !== 1) throw new Error("The read-only connection probe did not pass.");
  return { apiUrl, anonKey: publicKey, verifiedAt };
}

type Slot = { id: string; projectId: string; status: string; environment: string; verifiedAt: Date | null; hasSecrets?: boolean; externalRef?: string | null };
export function decideDevelopmentSlot(rows: Slot[], projectId: string, target: string) {
  const local = rows.find(r => r.projectId === projectId && r.environment === "development");
  const collision = rows.some(r => r.id !== local?.id && r.externalRef === target);
  if (collision) return { action: "conflict" } as const;
  if (!local) return { action: "insert" } as const;
  if (local.status === "active" && local.verifiedAt && local.externalRef === target) return { action: "reuse", id: local.id } as const;
  if (local.status === "failed" && !local.verifiedAt && !local.hasSecrets) return { action: "recover", id: local.id } as const;
  return { action: "conflict" } as const;
}
