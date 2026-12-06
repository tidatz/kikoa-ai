import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { COIN_TOPUP_PRICE_TZS, MAX_COIN_TOPUP_QUANTITY } from "../server/billing/coin-topup.ts";
import type { AuthUser } from "../server/auth.ts";
import { AppError } from "../server/http.ts";

// Requests in this suite fail before any network or DB call.
process.env.NETLIFY_DB_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
const { billingRoutes } = await import("../server/routes/billing.ts");
const app = new Hono<{ Variables: { user: AuthUser } }>();
app.use("*", async (c, next) => {
  c.set("user", { id: "fixture", email: "fixture@example.test", name: null, role: "user", status: "active", emailVerified: true });
  await next();
});
app.route("/", billingRoutes);
app.onError((e, c) => {
  if (e instanceof AppError) return c.json({ message: e.message }, e.status as 400 | 503);
  throw e;
});
const create = (request: unknown) => app.request("https://kikoa.example.test/billing/coins/checkout", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(request),
});

test("AI Coin price is 1,000 TZS per whole coin and input is bounded before provider calls", async (t) => {
  assert.equal(COIN_TOPUP_PRICE_TZS, 1000);
  assert.equal(MAX_COIN_TOPUP_QUANTITY, 1000);
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("No upstream call expected"); });
  for (const invalid of [
    { quantity: 0, method: "checkout" },
    { quantity: 1.5, method: "checkout" },
    { quantity: MAX_COIN_TOPUP_QUANTITY + 1, method: "checkout" },
    { quantity: "1", method: "checkout" },
    { quantity: 1, method: "mobile_money" },
    { quantity: 1, method: "checkout", amount: 1 },
  ]) {
    assert.equal((await create(invalid)).status, 400);
  }
  assert.equal(fetch.mock.calls.length, 0);
});
