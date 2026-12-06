import { createHash, createHmac } from "node:crypto";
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
  const envApiKey = process.env.SNIPPE_API_KEY?.trim();
  const envWebhookSecret = process.env.SNIPPE_WEBHOOK_SECRET?.trim();
  // Don't use a signing secret from a different account when env setup is incomplete.
  if (envApiKey || envWebhookSecret) return { apiKey: envApiKey || null, webhookSecret: envWebhookSecret || null };
  const stored = await platformSecret("snippe");
  const apiKey = stored?.secret.apiKey?.trim();
  const webhookSecret = stored?.secret.webhookSecret?.trim();
  return { apiKey: apiKey || null, webhookSecret: webhookSecret || null };
}

export class SnippeResponseError extends Error {
  readonly upstreamStatus: number;
  constructor(upstreamStatus: number) { super("Snippe could not process the request."); this.upstreamStatus = upstreamStatus; }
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
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!res.ok) throw new SnippeResponseError(res.status);
  const json = await res.json();
  if (!json || typeof json !== "object" || !json.data || typeof json.data !== "object" || Array.isArray(json.data)) {
    throw providerError("Snippe", 502, "Unexpected response format");
  }
  return json.data;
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
      amount: input.amount, currency: "TZS", allow_custom_amount: false, allowed_methods: ["mobile_money"], customer: input.customer,
      redirect_url: input.redirectUrl, webhook_url: input.webhookUrl, description: input.description,
      metadata: input.metadata, expires_in: 3600,
    },
  });
}

export const getPayment = (reference: string) => call(`/v1/payments/${encodeURIComponent(reference)}`);
export const getSession = (reference: string) => call(`/api/v1/sessions/${encodeURIComponent(reference)}`);

/** HMAC-SHA256 over "{timestamp}.{raw body}", hex encoded, constant-time compare, 5 minute window. */
export function verifySnippeSignature(rawBody: string | Uint8Array, timestamp: string | undefined, signature: string | undefined, secret: string) {
  if (!timestamp || !/^\d{10}$/.test(timestamp) || !signature || !/^[0-9a-fA-F]{64}$/.test(signature)) return { ok: false, reason: "invalid signature headers" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return { ok: false, reason: "timestamp outside replay window" };
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature.trim().toLowerCase()) ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

export const SNIPPE_EVENTS = new Set(["payment.completed", "payment.failed", "payment.voided", "payment.expired"]);
export const snippeReference = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(x);

export function parseSnippeEvent(raw: Uint8Array) {
  const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (!event || typeof event !== "object") return null;
  const type: unknown = event.type ?? event.event;
  if (typeof type !== "string" || !SNIPPE_EVENTS.has(type)) return null;
  const data = event.data ?? event;
  if (!snippeReference(data?.reference)) throw new Error("Missing provider reference");
  const method = snippeReference(data.session_reference) ? "checkout" : "mobile_money";
  if (data.session_reference != null && method !== "checkout") throw new Error("Invalid checkout reference");
  const paymentId = data.metadata?.kikoa_payment_id;
  return {
    id: snippeReference(event.id) ? event.id : createHash("sha256").update(raw).digest("hex"),
    type,
    method,
    reference: method === "checkout" ? data.session_reference as string : data.reference,
    paymentId: typeof paymentId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(paymentId) ? paymentId : null,
  } as const;
}

export function parseSnippeStatus(data: any, expected: { method: string; reference: string; amount: number; currency: string }) {
  if (!data || data.reference !== expected.reference) throw providerError("Snippe", 502, "Payment reference could not be verified");
  const session = expected.method === "checkout";
  const paidAmount = session ? data.amount : data.amount?.value;
  const currency = session ? data.currency : data.amount?.currency;
  const normalized = session && data.status === "active" ? "pending" : session && data.status === "cancelled" ? "voided" : data.status;
  if (!["pending", "completed", "failed", "voided", "expired"].includes(normalized)) {
    throw providerError("Snippe", 502, "Payment status could not be verified");
  }
  if (data.status === "completed" && (!Number.isSafeInteger(paidAmount) || paidAmount !== expected.amount ||
      currency !== expected.currency || expected.currency !== "TZS" || (session && data.allow_custom_amount === true))) {
    throw providerError("Snippe", 502, "Payment amount or currency could not be verified");
  }
  return { status: normalized as string, channel: !session && snippeReference(data.channel?.provider) ? data.channel.provider : null };
}

export function snippeCheckoutUrl(input: unknown) {
  if (typeof input !== "string") return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && ["snippe.me", "api.snippe.sh"].includes(url.host) &&
      !url.username && !url.password && url.pathname.startsWith("/checkout/") ? url.toString() : null;
  } catch { return null; }
}
