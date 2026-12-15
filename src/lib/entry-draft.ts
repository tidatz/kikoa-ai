const KEY = "kikoa.entry.v1";
const TTL = 7 * 24 * 3600 * 1000;
export type EntryDraft = { id: string; idea: string; template: string; pending: boolean; mode?: 'plan' | 'build'; maxCoins?: number; planMaxCoins?: number; attachmentCount?: number; attachmentDraftId?: string; ownerId?: string; savedAt: number };
let fallback: EntryDraft | null = null;

export const emptyEntry = (): EntryDraft => ({ id: crypto.randomUUID(), idea: "", template: "", pending: false, savedAt: Date.now() });
export function readEntry(): EntryDraft | null {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? "null") ?? fallback;
    return d && Date.now() - d.savedAt < TTL && typeof d.id === "string" &&
      typeof d.idea === "string" && typeof d.template === "string" && typeof d.pending === "boolean" ? d : null;
  } catch { return fallback; }
}
export function saveEntry(d: EntryDraft): boolean {
  fallback = { ...d, savedAt: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(fallback)); return true; }
  catch { return false; }
}
export function clearEntry(id: string) {
  if (readEntry()?.id !== id) return;
  fallback = null;
  try { localStorage.removeItem(KEY); } catch { /* ephemeral storage */ }
}
export function authNext(value: string | null) {
  if (!value || !/^\/(?:app(?:\/|\?|$)|build(?:\?|$))/.test(value) || value.includes("\\")) return "/build";
  return value;
}
export const continueUrl = "/build?resume=1";
