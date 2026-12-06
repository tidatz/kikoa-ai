import { COIN_TOP_UP_PATH } from "./coin-top-up.ts";

const prefix = "/app/billing?plan=";
const key = "kikoa.checkout.intent.v1";
const maxAge = 24 * 60 * 60_000;

/** Only exact, same-site billing destinations may survive email verification. */
export function trustedCheckoutNext(value: unknown): string | null {
  if (value === COIN_TOP_UP_PATH) return COIN_TOP_UP_PATH;
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  const plan = value.slice(prefix.length);
  return /^[a-zA-Z0-9_-]{1,40}$/.test(plan) ? value : null;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function rememberCheckoutNext(storage: StorageLike, next: string, userId: string, now = Date.now()) {
  const trusted = trustedCheckoutNext(next);
  if (!trusted || !userId) return;
  try { storage.setItem(key, JSON.stringify({ next: trusted, userId, expiresAt: now + maxAge })); }
  catch { /* Sign-up still succeeds without browser storage. */ }
}

export function takeCheckoutNext(storage: StorageLike, userId: string, now = Date.now()): string | null {
  if (!userId) return null;
  try {
    const intent = JSON.parse(storage.getItem(key) ?? "null");
    if (!intent) return null;
    if (typeof intent.expiresAt !== "number" || intent.expiresAt <= now || intent.expiresAt > now + maxAge) {
      storage.removeItem(key);
      return null;
    }
    if (intent.userId !== userId) return null;
    storage.removeItem(key);
    return trustedCheckoutNext(intent.next);
  } catch { return null; }
}
