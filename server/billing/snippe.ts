import { createHmac } from "node:crypto";
import { safeEqualHex } from "../crypto.ts";
import { platformSecret } from "../infra/integrations.ts";
import { providerError, unavailable } from "../http.ts";

/**
 * Snippe payment adapter (API version 2026-01-25, https://docs.snippe.sh).
 * Credentials come from server env (SNIPPE_API_KEY / SNIPPE_WEBHOOK_SECRET) or the encrypted
 * platform integration configured by Super Admin. They never reach the browser.
 */
const BASE = "https://api.snippe.sh";

export async function snippeConfig() {
  const stored = await platformSecret("snippe");
  const apiKey = process.env.SNIPPE_API_KEY || stored?.secret.apiKey;
  const webhookSecret = process.env.SNIPPE_WEBHOOK_SECRET || stored?.secret.webhookSecret;
  return { apiKey: apiKey || null, webhookSecret: webhookSecret || null };
}

async function call(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {}) {
  const { apiKey } = await snippeConfig();
  if (!apiKey) throw unavailable("Payments are not configured yet: the Snippe API key has not been connected by the administrator.");
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw providerError("Snippe", res.status, json?.message);
  return json.data ?? json;
}

export function normalizeTzPhone(input: string) {
  const digits = input.replace(/\D/g, "");
  const n = digits.startsWith("255") ? digits : digits.startsWith("0") ? `255${digits.slice(1)}` : `255${digits}`;
  return /^255[67]\d{8}$/.test(n) ? n : null;
}

export const maskPhone = (p: string) => `${p.slice(0, 6)}***${p.slice(-3)}`;

/** USSD push to the customer's phone (M-Pesa, Airtel Money, Mixx by Yas, Halotel). */
export function createMobileMoneyPayment(input: {
  amount: number; phone: string; firstname: string; lastname: string; email: string;
  webhookUrl: string; metadata: Record<string, string>; idempotencyKey: string;
}) {
  return call("/v1/payments", {
    method: "POST", idempotencyKey: input.idempotencyKey,
    body: {
      payment_type: "mobile",
      details: { amount: input.amount, currency: "TZS" },
      phone_number: input.phone,
      customer: { firstname: input.firstname, lastname: input.lastname, email: input.email },
      webhook_url: input.webhookUrl,
      metadata: input.metadata,
    },
  });
}

/** Hosted checkout page on Snippe. */
export function createCheckoutSession(input: {
  amount: number; description: string; redirectUrl: string; webhookUrl: string;
  customer: { name?: string; email?: string }; metadata: Record<string, string>; idempotencyKey: string;
}) {
  return call("/api/v1/sessions", {
    method: "POST", idempotencyKey: input.idempotencyKey,
    body: {
      amount: input.amount, currency: "TZS", allowed_methods: ["mobile_money"], customer: input.customer,
      redirect_url: input.redirectUrl, webhook_url: input.webhookUrl, description: input.description,
      metadata: input.metadata, expires_in: 3600,
    },
  });
}

export const getPayment = (reference: string) => call(`/v1/payments/${encodeURIComponent(reference)}`);
export const getSession = (reference: string) => call(`/api/v1/sessions/${encodeURIComponent(reference)}`);

/** HMAC-SHA256 over "{timestamp}.{raw body}", hex encoded, constant-time compare, 5 minute window. */
export function verifySnippeSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, secret: string) {
  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  const ts = parseInt(timestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return { ok: false, reason: "timestamp outside replay window" };
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return safeEqualHex(expected, signature.trim().toLowerCase()) ? { ok: true } : { ok: false, reason: "signature mismatch" };
}
