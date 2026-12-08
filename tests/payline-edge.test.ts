import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { PAYLINE_HANDLER } from "../server/engine/templates/payline-edge.ts";
import { paylineFiles, PAYLINE_MIGRATION } from "../server/engine/templates/payline-template.ts";
import { runStaticChecks } from "../server/engine/qa.ts";

const { createPaylineHandler, verifyWebhook } = await import("data:text/javascript;base64," + Buffer.from(PAYLINE_HANDLER).toString("base64"));
const clock = Date.parse("2026-12-08T05:00:00Z"), secret = "fixture-only-signing-key";
const sign = (raw: string, timestamp = String(clock / 1000)) => createHmac("sha256", secret).update(timestamp + "." + raw).digest("hex");

test("Payline source passes actual static checks and publishes no service secret or owner setup code", () => {
  const files = paylineFiles("owner@example.test");
  assert.deepEqual(runStaticChecks(files, { profile: "static-supabase" }).filter(c => c.critical && c.status === "failed"), []);
  const browser = files["app.js"] + files["template-core.js"] + files["index.html"];
  assert.doesNotMatch(browser, /SNIPPE_API_KEY|SUPABASE_SERVICE_ROLE_KEY|PRIVATE OWNER SETUP CODE|innerHTML\s*=/);
});

test("Payline webhook signature checks exact raw bytes and replay bounds", async () => {
  const raw = '{"type":"payment.completed"}', timestamp = String(clock / 1000);
  assert.equal(await verifyWebhook(raw, timestamp, sign(raw), secret, clock), true);
  for (const [body, ts, signature, key, time] of [
    [raw + " ", timestamp, sign(raw), secret, clock], [raw, timestamp, "0".repeat(64), secret, clock],
    [raw, timestamp, sign(raw), "wrong", clock], [raw, timestamp, sign(raw), secret, clock + 301000],
    [raw, timestamp, sign(raw), secret, clock - 301000], [raw, "oops", sign(raw), secret, clock],
  ]) assert.equal(await verifyWebhook(body, ts, signature, key, time), false);
});

test("Payline Edge Function → real PostgreSQL with an isolated simulated Snippe provider", { skip: !process.env.ZURI_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol)); assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/zuri_/); assert.equal(url.search, ""); assert.equal(url.hash, "");
  const require = createRequire(path.join(process.env.ZURI_TEST_TOOLS_DIR ?? new URL("./fixtures/zuri-tools", import.meta.url).pathname, "package.json"));
  const { Client } = require("pg");
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const name = "zuri_edge_" + randomUUID().replaceAll("-", ""); await admin.query(`create database ${name}`); url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href }); await db.connect();
  const owner = randomUUID(), projectRef = "a".repeat(20), sbUrl = `https://${projectRef}.supabase.co`;
  const env: Record<string, string> = { SUPABASE_URL: sbUrl, SUPABASE_SERVICE_ROLE_KEY: "fixture-service-only", SNIPPE_API_KEY: "fixture-provider-only", SNIPPE_WEBHOOK_SECRET: secret, DENO_DEPLOYMENT_ID: projectRef + "_fixture_1" };
  const payments = new Map<string, any>(), byKey = new Map<string, any>();
  const providerPosts: any[] = [], databaseCalls: string[] = [], externalHosts: string[] = [];
  let dropProviderResponse = false, dropDatabaseReceipt = false, providerUnavailable = false, corruptProvider = false, omitProviderMetadata = false;
  const fakeFetch = async (input: string, init: any = {}) => {
    const target = new URL(input); externalHosts.push(target.hostname);
    assert.equal(init.redirect, "error");
    if (target.origin === sbUrl) {
      assert.equal(init.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
      assert.equal(init.headers.authorization, "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY);
      assert.match(target.pathname, /^\/rest\/v1\/rpc\/payline_[a-z_]+$/);
      const fn = target.pathname.split("/").at(-1)!, body = JSON.parse(init.body ?? "{}"), keys = Object.keys(body);
      assert.ok(keys.every(key => /^p_[a-z_]+$/.test(key))); databaseCalls.push(fn);
      const connection = new Client({ connectionString: url.href });
      try {
        await connection.connect(); await connection.query("set role service_role");
        const result = await connection.query(`select public.${fn}(${keys.map((key, i) => `${key}=>$${i + 1}`).join(",")}) as result`, keys.map(key => body[key]));
        if (fn === "payline_record_provider" && dropDatabaseReceipt) { dropDatabaseReceipt = false; throw new Error("Simulated response loss after database commit"); }
        return Response.json(result.rows[0].result);
      } catch (error: any) { if (error.message.startsWith("Simulated")) throw error; return Response.json({ error: error.code }, { status: 400 }); }
      finally { await connection.end(); }
    }
    assert.equal(target.origin, "https://api.snippe.sh", "Unexpected network destination is forbidden");
    assert.equal(init.headers.authorization, "Bearer " + env.SNIPPE_API_KEY);
    if (providerUnavailable) return Response.json({ error: "Unavailable" }, { status: 503 });
    if (init.method === "POST") {
      assert.equal(target.pathname, "/v1/payments");
      const body = JSON.parse(init.body), key = init.headers["Idempotency-Key"]; providerPosts.push({ body, key });
      assert.match(key, /^pl_[a-f0-9]{27}$/); assert.ok(key.length <= 30); assert.equal(body.webhook_url, sbUrl + "/functions/v1/payline/webhook");
      let payment = byKey.get(key);
      if (!payment) { payment = { reference: "pay_" + randomUUID().replaceAll("-", ""), status: "pending", amount: { value: body.details.amount, currency: body.details.currency }, metadata: body.metadata }; byKey.set(key, payment); payments.set(payment.reference, payment); }
      if (dropProviderResponse) { dropProviderResponse = false; throw new Error("Simulated provider response loss after creation"); }
      return Response.json({ data: payment });
    }
    assert.equal(init.method, "GET"); const payment = payments.get(decodeURIComponent(target.pathname.split("/").at(-1)!));
    if (!payment) return Response.json({}, { status: 404 });
    const data = corruptProvider ? { ...payment, amount: { value: payment.amount.value + 1, currency: "TZS" } } : { ...payment };
    if (omitProviderMetadata) delete data.metadata;
    return Response.json({ data });
  };
  const handle = createPaylineHandler({ env: (key: string) => env[key], fetch: fakeFetch, now: () => clock });
  const checkout = (details: any) => handle(new Request(sbUrl + "/functions/v1/payline/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(details) }));
  const refresh = (invoiceToken: string, requestId: string) => handle(new Request(sbUrl + "/functions/v1/payline/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invoice_token: invoiceToken, request_id: requestId }) }));
  const webhook = (payment: any, changes: any = {}, valid = true) => {
    const raw = JSON.stringify({ id: "evt_" + payment.reference, type: "payment.completed", data: { ...payment, ...changes } });
    return handle(new Request(sbUrl + "/functions/v1/payline/webhook", { method: "POST", headers: { "content-type": "application/json", "x-webhook-timestamp": String(clock / 1000), "x-webhook-signature": valid ? sign(raw) : "0".repeat(64) }, body: raw }));
  };
  const invoice = async () => {
    await db.query("begin"); await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: owner })]);
    const result = await db.query("select public.payline_create_invoice($1,'Local regression invoice',12500) as invoice", [randomUUID()]); await db.query("commit"); return result.rows[0].invoice;
  };
  const details = (item: any) => ({ invoice_token: item.public_token, request_id: randomUUID(), phone: "0712 345 678", first_name: "Test", last_name: "Guest", email: "guest@example.test" });
  try {
    await db.query(`do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin nosuperuser nobypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin nosuperuser nobypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin nosuperuser nobypassrls; end if;
    end $$;
    create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    grant usage on schema auth to anon,authenticated,service_role;`);
    await db.query(paylineFiles("owner@example.test")[PAYLINE_MIGRATION]);
    await db.query("insert into auth.users values($1,'owner@example.test',now());", [owner]);
    await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner')", [owner]);
    await t.test("health confirms schema/configuration without creating a payment", async () => {
      const probe = randomUUID(); const result = await handle(new Request(sbUrl + "/functions/v1/payline/health?probe=" + probe));
      assert.equal(result.status, 200); const value = await result.json(); assert.equal(value.probe, probe); assert.equal(value.deploymentId, env.DENO_DEPLOYMENT_ID); assert.equal(value.checks.database, true); assert.equal(providerPosts.length, 0);
      const key = env.SNIPPE_WEBHOOK_SECRET; delete env.SNIPPE_WEBHOOK_SECRET;
      assert.equal((await handle(new Request(sbUrl + "/functions/v1/payline/health?probe=" + probe))).status, 503); env.SNIPPE_WEBHOOK_SECRET = key;
      const preflight = await handle(new Request(sbUrl + "/functions/v1/payline/checkout", { method: "OPTIONS" })); assert.equal(preflight.status, 204); assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    });
    await t.test("client price injection and invalid contact details never reach the provider", async () => {
      const input = details(await invoice()), before = providerPosts.length;
      assert.equal((await checkout({ ...input, amount: 1 })).status, 400);
      assert.equal((await checkout({ ...input, phone: "123" })).status, 400);
      assert.equal((await checkout({ ...input, invoice_token: "not-a-token" })).status, 400);
      assert.equal(providerPosts.length, before);
    });
    let item: any, input: any, payment: any;
    await t.test("checkout takes the price from PostgreSQL, returns pending and makes no paid claim", async () => {
      item = await invoice(); input = details(item); const result = await checkout(input); assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { request_id: input.request_id, status: "pending" });
      const post = providerPosts.at(-1); assert.equal(post.body.details.amount, 12500); assert.equal(post.body.phone_number, "255712345678");
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "open"); payment = [...payments.values()].find(p => p.metadata.payline_attempt_id === input.request_id);
    });
    await t.test("eight simultaneous retries and a second request ID cannot create duplicate charges", async () => {
      const before = byKey.size; const responses = await Promise.all(Array.from({ length: 8 }, () => checkout(input))); assert.ok(responses.every(r => r.status === 200));
      assert.equal((await checkout({ ...input, request_id: randomUUID() })).status, 503); assert.equal(byKey.size, before);
      assert.equal((await db.query("select count(*)::int n from public.payline_attempts where invoice_id=$1", [item.id])).rows[0].n, 1);
    });
    await t.test("forged and amount-mismatched callbacks cannot mark an invoice paid", async () => {
      payment.status = "completed";
      assert.equal((await webhook(payment, {}, false)).status, 401);
      corruptProvider = true; assert.equal((await webhook(payment)).status, 409); corruptProvider = false;
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "open");
    });
    await t.test("terminal notification with a lagging pending provider response is retried, not acknowledged", async () => {
      payment.status = "pending";
      assert.equal((await webhook(payment)).status, 409);
      assert.equal((await db.query("select count(*)::int n from public.payline_events where attempt_id=$1", [input.request_id])).rows[0].n, 0);
      payment.status = "completed";
    });
    await t.test("signed webhook independently looks up amount, currency, reference and metadata before receipt", async () => {
      omitProviderMetadata = true; // The documented Get Payment response has no metadata field.
      const result = await webhook(payment); assert.equal(result.status, 200);
      omitProviderMetadata = false;
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "paid");
      assert.equal((await webhook(payment)).status, 200); assert.equal((await db.query("select count(*)::int n from public.payline_events where attempt_id=$1", [input.request_id])).rows[0].n, 1);
      payment.status = "failed"; assert.equal((await webhook(payment)).status, 200);
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "paid");
    });
    await t.test("lost provider response retries with the same provider idempotency key", async () => {
      const request = details(await invoice()), before = byKey.size; dropProviderResponse = true;
      assert.equal((await checkout(request)).status, 503); assert.equal((await checkout(request)).status, 200);
      assert.equal(byKey.size, before + 1); assert.equal(providerPosts.at(-1).key, providerPosts.at(-2).key);
    });
    await t.test("lost database response after provider registration does not start another payment", async () => {
      const request = details(await invoice()); dropDatabaseReceipt = true; assert.equal((await checkout(request)).status, 503); const before = providerPosts.length;
      assert.equal((await checkout(request)).status, 200); assert.equal(providerPosts.length, before);
    });
    await t.test("provider unavailability leaves a recoverable initiating attempt", async () => {
      const request = details(await invoice()); providerUnavailable = true; assert.equal((await checkout(request)).status, 503); providerUnavailable = false;
      assert.equal((await db.query("select status from public.payline_attempts where id=$1", [request.request_id])).rows[0].status, "initiating"); assert.equal((await checkout(request)).status, 200);
    });
    await t.test("uncertain attempts older than 23h cannot outlive Snippe's 24h idempotency guarantee", async () => {
      const request = details(await invoice()); providerUnavailable = true; assert.equal((await checkout(request)).status, 503); providerUnavailable = false;
      await db.query("update public.payline_attempts set created_at=$1 where id=$2", [new Date(clock - 23 * 3600000), request.request_id]);
      const before = providerPosts.length; const response = await checkout(request); assert.equal(response.status, 409); assert.match((await response.json()).error, /too old/); assert.equal(providerPosts.length, before);
    });
    await t.test("explicit status refresh recovers a missed webhook using only a verified provider GET", async () => {
      const item = await invoice(), request = details(item); assert.equal((await checkout(request)).status, 200);
      const payment = [...payments.values()].find(p => p.metadata.payline_attempt_id === request.request_id); payment.status = "completed";
      const before = providerPosts.length;
      assert.equal((await refresh(randomUUID(), request.request_id)).status, 404);
      corruptProvider = true; assert.equal((await refresh(item.public_token, request.request_id)).status, 409); corruptProvider = false;
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "open");
      omitProviderMetadata = true; const response = await refresh(item.public_token, request.request_id); omitProviderMetadata = false;
      assert.equal(response.status, 200); assert.deepEqual(await response.json(), { request_id: request.request_id, status: "completed" });
      assert.equal((await refresh(item.public_token, request.request_id)).status, 200); assert.equal(providerPosts.length, before);
      assert.equal((await db.query("select count(*)::int n from public.payline_events where attempt_id=$1", [request.request_id])).rows[0].n, 1);
      assert.equal((await db.query("select status from public.payline_invoices where id=$1", [item.id])).rows[0].status, "paid");
    });
    await t.test("responses expose no credentials or customer contact details", async () => {
      const result = await checkout(input); const body = await result.text();
      for (const value of [env.SUPABASE_SERVICE_ROLE_KEY, env.SNIPPE_API_KEY, secret, input.email, "255712345678"]) assert.ok(!body.includes(value));
      assert.ok(externalHosts.every(host => [new URL(sbUrl).hostname, "api.snippe.sh"].includes(host))); assert.ok(databaseCalls.includes("payline_reconcile"));
    });
  } finally { await db.end(); await admin.query(`drop database ${name} with (force)`); await admin.end(); }
});
