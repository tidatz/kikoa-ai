import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
// This suite never issues DB queries; the driver still requires a URL at import.
process.env.NETLIFY_DB_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
const { billingRoutes, webhookRoutes } = await import("../server/routes/billing.ts");
const { addBillingMonth } = await import("../server/billing/subscriptions.ts");
const { createCheckoutSession, createMobileMoneyPayment, parseSnippeEvent, parseSnippeStatus, snippeCheckoutUrl } = await import("../server/billing/snippe.ts");

const secret = "fixture-signing-secret";
const fixtures = { id: "evt_123", type: "payment.completed", data: {
  reference: "pi_123", session_reference: "sess_123", amount: { value: 5000, currency: "TZS" },
  metadata: { kikoa_payment_id: "a121d511-1111-1111-1111-111111111111" },
}};
function signed(body: string, ts = String(Math.floor(Date.now() / 1000))) {
  return { method: "POST", body, headers: {
    "x-webhook-timestamp": ts,
    "x-webhook-signature": createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex"),
  }};
}

test("webhook event parsing preserves exact checkout vs direct provider references", () => {
  assert.deepEqual(parseSnippeEvent(Buffer.from(JSON.stringify(fixtures))), {
    id: "evt_123", type: "payment.completed", method: "checkout", reference: "sess_123",
    paymentId: "a121d511-1111-1111-1111-111111111111",
  });
  const legacy = Buffer.from(JSON.stringify({ event: "payment.failed", reference: "pi_123" }));
  assert.equal(parseSnippeEvent(legacy)?.method, "mobile_money");
  assert.equal(parseSnippeEvent(legacy)?.reference, "pi_123");
  assert.match(parseSnippeEvent(legacy)?.id ?? "", /^[a-f0-9]{64}$/);
  assert.equal(parseSnippeEvent(Buffer.from('{"type":"payout.completed"}')), null);
});

test("completed provider records require exact reference, amount and TZS currency", () => {
  const ref = { method: "mobile_money", reference: "pi_123", amount: 5000, currency: "TZS" };
  const record = { reference: "pi_123", status: "completed", amount: { value: 5000, currency: "TZS" }, channel: { provider: "mpesa" } };
  assert.deepEqual(parseSnippeStatus(record, ref), { status: "completed", channel: "mpesa" });
  assert.throws(() => parseSnippeStatus({ ...record, reference: "pi_not_the_payment" }, ref));
  assert.throws(() => parseSnippeStatus({ ...record, amount: undefined }, ref));
  assert.throws(() => parseSnippeStatus({ ...record, amount: { value: 5000, currency: "USD" } }, ref));
  assert.throws(() => parseSnippeStatus({ ...record, amount: { value: 4000, currency: "TZS" } }, ref));
  const session = { ...ref, method: "checkout", reference: "sess_123" };
  assert.deepEqual(parseSnippeStatus({ ...session, status: "completed" }, session), { status: "completed", channel: null });
  assert.throws(() => parseSnippeStatus({ ...session, status: "completed", allow_custom_amount: true }, session));
  assert.equal(parseSnippeStatus({ ...session, status: "active" }, session).status, "pending");
  assert.equal(parseSnippeStatus({ ...session, status: "cancelled" }, session).status, "voided");
});

test("hosted redirects only allow the documented HTTPS Snippe checkout and months clamp to month-end", () => {
  assert.equal(snippeCheckoutUrl("https://snippe.me/checkout/token"), "https://snippe.me/checkout/token");
  assert.equal(snippeCheckoutUrl("https://example.com/checkout/token"), null);
  assert.equal(snippeCheckoutUrl("http://snippe.me/checkout/token"), null);
  assert.equal(snippeCheckoutUrl("https://another@snippe.me/checkout/token"), null);
  assert.equal(addBillingMonth(new Date("2026-01-31T15:00:00.000Z")).toISOString(), "2026-02-28T15:00:00.000Z");
});

test("actual webhook HTTP route rejects invalid raw bytes, stale timestamps and oversized requests", async (t) => {
  const prior = process.env.SNIPPE_WEBHOOK_SECRET;
  process.env.SNIPPE_WEBHOOK_SECRET = secret;
  t.after(() => prior === undefined ? delete process.env.SNIPPE_WEBHOOK_SECRET : process.env.SNIPPE_WEBHOOK_SECRET = prior);
  const event = ' { "type": "payout.completed", "memo": "Zanzibar🌊" } ';
  const url = "/webhooks/snippe";
  const ignored = await webhookRoutes.request(url, signed(event));
  assert.equal(ignored.status, 200);
  assert.deepEqual(await ignored.json(), { ok: true, ignored: true });
  assert.equal((await webhookRoutes.request(url, { ...signed(event), body: event.trim() })).status, 400);
  assert.equal((await webhookRoutes.request(url, signed(event, String(Math.floor(Date.now() / 1000) - 301)))).status, 400);
  assert.equal((await webhookRoutes.request(url, signed(event, `${Math.floor(Date.now() / 1000)}extra`))).status, 400);
  assert.equal((await webhookRoutes.request(url, signed("x".repeat(100_001)))).status, 413);
  assert.equal((await webhookRoutes.request(url, signed('{"type":"payment.completed"}'))).status, 400);
  assert.equal((await webhookRoutes.request(url, signed("not JSON"))).status, 400);
});

test("checkout endpoint fails closed if Snippe credentials are only partly configured", async (t) => {
  const oldKey = process.env.SNIPPE_API_KEY;
  const oldSecret = process.env.SNIPPE_WEBHOOK_SECRET;
  process.env.SNIPPE_API_KEY = "local-only-fixture";
  delete process.env.SNIPPE_WEBHOOK_SECRET;
  t.after(() => {
    if (oldKey === undefined) delete process.env.SNIPPE_API_KEY; else process.env.SNIPPE_API_KEY = oldKey;
    if (oldSecret === undefined) delete process.env.SNIPPE_WEBHOOK_SECRET; else process.env.SNIPPE_WEBHOOK_SECRET = oldSecret;
  });
  const { Hono } = await import("hono");
  const app = new Hono().use("*", async (c, next) => {
    (c as any).set("user", { id: "fixture", email: "fixture@example.com" });
    await next();
  }).route("/", billingRoutes);
  app.onError((error, c) => c.json({ message: error.message }, (error as Error & { status: 503 }).status));
  const response = await app.request("/billing/checkout", {
    method: "POST", body: JSON.stringify({ planId: "builder", method: "checkout" }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /not been configured/);
});

test("mocked request contracts for hosted checkout and Mobile Money use fixed amounts and no real transaction", async (t) => {
  const prior = process.env.SNIPPE_API_KEY;
  process.env.SNIPPE_API_KEY = "local-only-fixture";
  t.after(() => prior === undefined ? delete process.env.SNIPPE_API_KEY : process.env.SNIPPE_API_KEY = prior);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ data: { reference: "fixture123" } }));
  const common = { amount: 5000, webhookUrl: "https://kikoa.example.com/api/webhooks/snippe", metadata: { kikoa_payment_id: "id" }, idempotencyKey: "test_key" };
  await createCheckoutSession({ ...common, description: "Package", redirectUrl: "https://kikoa.example.com/app/billing", customer: { email: "fixture@example.com" } });
  await createMobileMoneyPayment({ ...common, phone: "255712345678", firstname: "Test", lastname: "User", email: "fixture@example.com" });
  const [session, mobile] = fetch.mock.calls.map(({ arguments: args }) => args as unknown as [string, RequestInit]);
  assert.equal(session[0], "https://api.snippe.sh/api/v1/sessions");
  assert.equal(mobile[0], "https://api.snippe.sh/v1/payments");
  assert.equal(new Headers(mobile[1].headers).get("Idempotency-Key"), common.idempotencyKey);
  assert.equal(JSON.parse(String(session[1].body)).allow_custom_amount, false);
  assert.deepEqual(JSON.parse(String(mobile[1].body)).details, { amount: 5000, currency: "TZS" });
});
