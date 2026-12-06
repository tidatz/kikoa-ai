// Run in Node 24 with PGlite installed. To keep the production dependency graph unchanged:
//   npm install --prefix /tmp/kikoa-test-db @electric-sql/pglite
//   NODE_PATH=/tmp/kikoa-test-db/node_modules node --experimental-test-module-mocks --test tests/integration/snippe-coin-topup.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const root = new URL("../../", import.meta.url);
const require = createRequire(new URL("package.json", root));
const fromRoot = (name) => new URL(name, root);
const fixtures = new Set(["buyer", "other", "cancelled", "mismatch", "uncertain"]);
const origin = "https://kikoa.example.test";
const fixtureSecret = "local-only-topup-signing-secret";

test("fixed-price top-ups settle once, never upgrade access, and outlast a legacy reset renewal", async (t) => {
  const { PGlite } = require("@electric-sql/pglite");
  const { drizzle } = await import(pathToFileURL(require.resolve("drizzle-orm/pglite")).href);
  const { Hono } = await import(pathToFileURL(require.resolve("hono")).href);
  const database = new PGlite();
  t.after(() => database.close());
  const migrations = fromRoot("netlify/database/migrations/");
  for (const name of (await readdir(migrations)).sort()) {
    await database.exec(await readFile(new URL(name + "/migration.sql", migrations), "utf8"));
  }
  const rows = async (query, params = []) => (await database.query(query, params)).rows;
  await database.exec("update subscription_plans set monthly_credits=30 where id='starter'");
  const schema = await import(fromRoot("db/schema.ts").href);
  t.mock.module(fromRoot("db/index.ts").href, { exports: { db: drizzle({ client: database, schema }) } });
  const envBefore = Object.fromEntries(["SNIPPE_API_KEY", "SNIPPE_WEBHOOK_SECRET", "SNIPPE_PUBLIC_ORIGIN"].map(k => [k, process.env[k]]));
  t.after(() => {
    for (const [key, old] of Object.entries(envBefore)) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  });
  process.env.SNIPPE_API_KEY = "local-only-fake-api-key";
  process.env.SNIPPE_WEBHOOK_SECRET = fixtureSecret;
  process.env.SNIPPE_PUBLIC_ORIGIN = origin;

  const sessions = new Map();
  let providerCreates = 0;
  t.mock.method(globalThis, "fetch", async (target, init = {}) => {
    const u = new URL(target);
    if (u.origin === origin && u.pathname === "/.netlify/identity/user") {
      const id = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "");
      if (!fixtures.has(id)) return new Response(null, { status: 401 });
      return Response.json({ id, email: `${id}@example.test`, confirmed_at: "2026-12-06T13:00:00Z" });
    }
    assert.equal(u.origin, "https://api.snippe.sh", "Only fixture URLs may be requested");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer local-only-fake-api-key");
    if (u.pathname === "/api/v1/sessions" && init.method === "POST") {
      assert.ok(new Headers(init.headers).get("Idempotency-Key"));
      const sent = JSON.parse(init.body);
      assert.equal(sent.currency, "TZS");
      assert.equal(sent.allow_custom_amount, false);
      assert.deepEqual(sent.allowed_methods, ["mobile_money"]);
      assert.equal(sent.webhook_url, origin + "/api/webhooks/snippe");
      assert.equal(sent.redirect_url, origin + "/app/billing?payment=" + sent.metadata.kikoa_payment_id);
      const topup = sent.metadata.purchase_type === "coin_topup";
      assert.equal(sent.amount, topup ? 1000 * Number(sent.metadata.coin_quantity) : 15000);
      const ref = "sess_topup_test_" + (++providerCreates);
      sessions.set(ref, {
        reference: ref, amount: sent.amount, currency: "TZS", status: "active", allow_custom_amount: false,
        metadata: sent.metadata, customer: sent.customer,
      });
      // Simulate an uncertain HTTP response for an otherwise-created hosted session.
      if (sent.customer.email === "uncertain@example.test") return new Response(null, { status: 502 });
      return Response.json({ data: { reference: ref, checkout_url: "https://snippe.me/checkout/" + ref } });
    }
    assert.equal(init.method, "GET");
    const session = sessions.get(u.pathname.split("/").at(-1));
    assert.ok(session);
    return Response.json({ data: session });
  });

  const { authenticate, sameOrigin } = await import(fromRoot("server/auth.ts").href);
  const { AppError } = await import(fromRoot("server/http.ts").href);
  const { billingRoutes, webhookRoutes } = await import(fromRoot("server/routes/billing.ts").href);
  function onError(error, c) {
    if (error instanceof AppError) return c.json({ message: error.message }, error.status);
    throw error;
  }
  billingRoutes.onError(onError);
  const protectedApi = new Hono().use("*", sameOrigin, authenticate).route("/", billingRoutes);
  protectedApi.onError(onError);
  function get(path, user) {
    return protectedApi.request(origin + path, { headers: { authorization: "Bearer " + user } });
  }
  function post(path, user, payload) {
    return protectedApi.request(origin + path, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...(user ? { authorization: "Bearer " + user } : {}) },
      body: JSON.stringify(payload),
    });
  }
  function topup(user, quantity) {
    return post("/billing/coins/checkout", user, { quantity, method: "checkout" });
  }
  function callback(ref, id, type = "payment.completed", signatureValid = true, withMetadata = true) {
    const body = JSON.stringify({
      id, type, data: { reference: "pmt_" + ref, session_reference: ref, metadata: withMetadata ? sessions.get(ref).metadata : undefined },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", fixtureSecret).update(ts + "." + body).digest("hex");
    return webhookRoutes.request(origin + "/webhooks/snippe", {
      method: "POST", body, headers: { "x-webhook-timestamp": ts, "x-webhook-signature": signatureValid ? sig : "0".repeat(64) },
    });
  }
  const unpack = async (promise, status) => {
    const r = await promise;
    assert.equal(r.status, status, await r.clone().text());
    return (await r.json()).data;
  };
  const balance = async (id) => (await rows("select balance from coin_accounts where user_id=$1", [id]))[0].balance;
  const plan = async (id) => (await rows("select plan_id from subscriptions where user_id=$1", [id]))[0].plan_id;

  assert.equal((await topup(null, 3)).status, 401);
  assert.equal(providerCreates, 0);
  const payment = await unpack(topup("buyer", 3), 201);
  assert.deepEqual([payment.purpose, payment.coinQuantity, payment.planId, payment.amount, payment.currency],
    ["coin_topup", 3, null, 3000, "TZS"]);
  assert.equal(payment.idempotencyKey, undefined);
  assert.equal(await balance("buyer"), 10);
  assert.equal((await unpack(topup("buyer", 3), 200)).id, payment.id);
  assert.equal((await topup("buyer", 4)).status, 409);
  assert.equal((await post("/billing/checkout", "buyer", { planId: "starter", method: "checkout" })).status, 409);
  assert.equal(providerCreates, 1);
  assert.equal((await get("/billing/payments/" + payment.id, "other")).status, 404);
  assert.equal((await callback(payment.providerReference, "invalidsig", "payment.completed", false)).status, 400);

  const first = sessions.get(payment.providerReference);
  first.status = "completed";
  assert.equal((await callback(payment.providerReference, "completed")).status, 200);
  assert.equal((await (await callback(payment.providerReference, "completed")).json()).duplicate, true);
  assert.equal((await callback(payment.providerReference, "new_event_same_payment")).status, 200);
  assert.equal(await balance("buyer"), 13);
  assert.equal(await plan("buyer"), "free");
  assert.deepEqual(await rows("select amount,type from coin_transactions where payment_id=$1", [payment.id]), [{ amount: 3, type: "topup_grant" }]);
  await assert.rejects(database.query("update payments set coin_quantity=4 where id=$1", [payment.id]), /terms are immutable/);
  const billing = await unpack(get("/billing", "buyer"), 200);
  assert.equal(billing.coinTopUpPriceTzs, 1000);
  assert.equal(billing.payments.find(p => p.id === payment.id).coinQuantity, 3);
  assert.equal(billing.totals.added, 13);

  const cancel = await unpack(topup("cancelled", 1), 201);
  sessions.get(cancel.providerReference).status = "cancelled";
  assert.equal((await callback(cancel.providerReference, "cancelled", "payment.voided")).status, 200);
  assert.equal(await balance("cancelled"), 10);
  assert.equal((await unpack(get("/billing/payments/" + cancel.id, "cancelled"), 200)).appliedAt, null);

  const invalid = await unpack(topup("mismatch", 2), 201);
  const invalidSession = sessions.get(invalid.providerReference);
  invalidSession.status = "completed";
  invalidSession.amount = 1000;
  assert.equal((await callback(invalid.providerReference, "wrong_amount")).status, 503);
  invalidSession.amount = 2000;
  invalidSession.currency = "USD";
  assert.equal((await callback(invalid.providerReference, "wrong_currency")).status, 503);
  assert.equal(await balance("mismatch"), 10);

  assert.equal((await topup("uncertain", 1)).status, 503);
  assert.equal((await topup("uncertain", 1)).status, 409);
  const unknown = [...sessions.values()].find(p => p.customer.email === "uncertain@example.test");
  const saved = unknown.metadata;
  unknown.status = "completed";
  const callbackBefore = callback(unknown.reference, "uncertain_invalid");
  unknown.metadata = {};
  assert.equal((await callbackBefore).status, 503);
  assert.equal(await balance("uncertain"), 10);
  unknown.metadata = saved;
  assert.equal((await callback(unknown.reference, "uncertain_correct", "payment.completed", true, false)).status, 200);
  assert.equal(await balance("uncertain"), 11);

  const upgrade = await unpack(post("/billing/checkout", "buyer", { planId: "starter", method: "checkout" }), 201);
  assert.equal(upgrade.coinQuantity, null);
  sessions.get(upgrade.providerReference).status = "completed";
  assert.equal((await callback(upgrade.providerReference, "upgrade")).status, 200);
  assert.equal(await balance("buyer"), 43);
  await database.exec("update subscription_plans set renewal_behavior='reset' where id='starter'");
  const renewal = await unpack(post("/billing/checkout", "buyer", { planId: "starter", method: "checkout" }), 201);
  assert.equal(renewal.purpose, "renewal");
  sessions.get(renewal.providerReference).status = "completed";
  assert.equal((await callback(renewal.providerReference, "renewal")).status, 200);
  assert.equal(await balance("buyer"), 73);
  assert.equal(await plan("buyer"), "starter");
});
