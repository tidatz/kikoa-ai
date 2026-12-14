import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { paylineFiles, PAYLINE_MIGRATION } from "../server/engine/templates/payline-template.ts";
import { PAYLINE_HANDLER } from "../server/engine/templates/payline-edge.ts";
import { templateBrowserFixture } from "./soko-browser-fixture.ts";

test("Payline sandboxed browser → generated Edge handler → real PostgreSQL; provider is simulated", { skip: !process.env.ZURI_TEST_DATABASE_URL, timeout: 90000 }, async t => {
  const { createPaylineHandler } = await import("data:text/javascript;base64," + Buffer.from(PAYLINE_HANDLER).toString("base64"));
  const require = createRequire(path.join(process.env.ZURI_TEST_TOOLS_DIR ?? new URL("./fixtures/zuri-tools", import.meta.url).pathname, "package.json"));
  const { Client } = require("pg");
  const ref = "b".repeat(20), remote = `https://${ref}.supabase.co`, secret = "local-browser-webhook-fixture";
  const env: Record<string, string> = { SUPABASE_URL: remote, SUPABASE_SERVICE_ROLE_KEY: "fixture-service", SNIPPE_API_KEY: "fixture-provider", SNIPPE_WEBHOOK_SECRET: secret, DENO_DEPLOYMENT_ID: ref + "_fixture_1" };
  let handler: any, refuseNextProvider = false;
  const payments = new Map<string, any>(), providerCalls: any[] = [], functionCalls: any[] = [];
  const f = await templateBrowserFixture(paylineFiles("owner@example.invalid"), PAYLINE_MIGRATION, { service: true, functionHandler: async (request, { db }) => {
    if (!handler) handler = createPaylineHandler({ env: (key: string) => env[key], fetch: async (input: string, init: any) => {
      const url = new URL(input); const body = init.body ? JSON.parse(init.body) : {};
      if (url.origin === remote) {
        const name = url.pathname.split("/").at(-1)!; assert.match(name, /^payline_[a-z_]+$/);
        const keys = Object.keys(body); assert.ok(keys.every(key => /^p_[a-z_]+$/.test(key)));
        const client = new Client(db.connectionParameters);
        try { await client.connect(); await client.query("set role service_role");
          const result = await client.query(`select public.${name}(${keys.map((key, i) => `${key}=>$${i + 1}`).join(",")}) as value`, keys.map(key => body[key]));
          return Response.json(result.rows[0].value);
        } catch (error: any) { return Response.json({ code: error.code }, { status: 400 }); }
        finally { await client.end(); }
      }
      assert.equal(url.origin, "https://api.snippe.sh", "Never call a real external provider");
      if (init.method === "POST") {
        const key = init.headers["Idempotency-Key"]; assert.ok(key.length <= 30); providerCalls.push({ key, body });
        if (refuseNextProvider) { refuseNextProvider = false; return Response.json({}, { status: 503 }); }
        let value = payments.get(key);
        if (!value) { value = { reference: "pay_" + randomUUID().replaceAll("-", ""), status: "pending", amount: { value: body.details.amount, currency: body.details.currency }, metadata: body.metadata }; payments.set(key, value); }
        return Response.json({ data: value });
      }
      const value = [...payments.values()].find(p => p.reference === url.pathname.split("/").at(-1)); assert.ok(value);
      const { metadata: _metadata, ...documentedGetResponse } = value; return Response.json({ data: documentedGetResponse });
    } });
    if (new URL(request.url).pathname.endsWith("/checkout") && request.method === "POST") functionCalls.push(await request.clone().json());
    return handler(request);
  } });
  const { page, db } = f;
  const fill = async () => {
    await page.locator("#payer-first").fill("Amina"); await page.locator("#payer-last").fill("Guest");
    await page.locator("#payer-email").fill("amina@example.invalid"); await page.locator("#payer-phone").fill("0712 345 678");
  };
  let invoice: any, attempt: any;
  try {
    await t.test("missing database leaves all payment actions disabled", async () => {
      await f.open(true); assert.equal(await page.locator("#payer-first").isDisabled(), true); assert.equal(functionCalls.length, 0);
    });
    await t.test("ordinary accounts cannot enter the invoice dashboard", async () => {
      await f.open(); await f.login("visitor@example.invalid"); assert.equal(await page.locator("#staff-content").isHidden(), true); assert.equal((await db.query("select count(*)::int n from public.payline_invoices")).rows[0].n, 0);
    });
    await t.test("authorized staff creates a real invoice and private payment link", async () => {
      await f.login(); await page.locator("#new-invoice-title").fill("Zanzibar trip deposit"); await page.locator("#new-invoice-amount").fill("15000");
      await page.locator("#invoice-form button[type=submit]").click(); await f.status(/Invoice saved/);
      invoice = (await db.query("select * from public.payline_invoices")).rows[0]; assert.equal(invoice.amount, 15000); assert.equal(invoice.status, "open");
      assert.match(await page.locator("#invoice-list a").getAttribute("href"), new RegExp(invoice.public_token));
      await page.locator("#staff-logout").click(); await f.status(/Signed out/); assert.equal(await page.locator("#invoice-list").textContent(), "");
    });
    await t.test("lost provider response remains resumable across staff-access navigation and reload", async () => {
      await page.goto(f.origin + "/site/#invoice=" + invoice.public_token); await page.locator("#public-checkout").waitFor({ state: "visible" });
      await fill(); refuseNextProvider = true; await page.locator("#payment-form button[type=submit]").click(); await f.status(/Payment is not confirmed/);
      attempt = (await db.query("select * from public.payline_attempts")).rows[0]; assert.equal(attempt.status, "initiating");
      const fragment = new URL(page.url()).hash; await page.locator("#staff-access").click(); assert.equal(new URL(page.url()).hash, fragment);
      await page.reload(); await f.status(/resume it safely/); assert.equal(await page.locator("#payer-first").isDisabled(), false); assert.equal(await page.locator("#payer-email").inputValue(), "");
      await fill(); await page.locator("#payment-form").evaluate((form: HTMLFormElement) => { form.requestSubmit(); form.requestSubmit(); });
      await f.status(/Payment pending/); assert.equal((await db.query("select count(*)::int n from public.payline_attempts")).rows[0].n, 1);
      assert.equal(functionCalls.length, 2); assert.equal(functionCalls[0].request_id, functionCalls[1].request_id); assert.equal(payments.size, 1);
      assert.equal(providerCalls[0].key, providerCalls[1].key); assert.equal(providerCalls[1].body.details.amount, 15000);
      assert.equal(await page.locator("#payer-first").isDisabled(), true);
    });
    await t.test("only verified provider completion produces a visible receipt", async () => {
      assert.equal(await page.locator("#payment-receipt").isHidden(), true); const value = [...payments.values()][0]; value.status = "completed";
      const raw = JSON.stringify({ id: "local-browser-event", type: "payment.completed", data: value }), timestamp = String(Math.floor(Date.now() / 1000));
      const response = await fetch(f.origin + "/functions/v1/payline/webhook", { method: "POST", headers: { "content-type": "application/json", "x-webhook-timestamp": timestamp, "x-webhook-signature": createHmac("sha256", secret).update(timestamp + "." + raw).digest("hex") }, body: raw });
      assert.equal(response.status, 200, await response.text()); await page.locator("#refresh-payment").click(); await f.status(/Payment verified/);
      assert.equal(await page.locator("#payment-receipt").isVisible(), true); assert.match(await page.locator("#receipt-text").textContent(), /15,000 TZS/);
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [invoice.id])).rows[0].status, "paid");
      await page.reload(); await f.status(/Payment verified/); assert.equal(await page.locator("#payment-receipt").isVisible(), true); assert.equal(payments.size, 1);
    });
    await t.test("customer contact and privileged secrets never enter the URL or served public sources", async () => {
      const fragment = decodeURIComponent(new URL(page.url()).hash);
      for (const text of ["Amina", "Guest", "amina@example.invalid", "255712345678", env.SUPABASE_SERVICE_ROLE_KEY, secret]) assert.ok(!fragment.includes(text));
      for (const path of [PAYLINE_MIGRATION, "supabase/functions/payline/handler.ts", "supabase/config.toml"]) assert.equal((await fetch(f.origin + "/site/" + path)).status, 404);
      assert.deepEqual(f.errors, []); assert.ok(f.requests.filter(r => r.role === "anon").every(r => r.origin === "null"));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    });
  } finally { await f.close(); }
});
