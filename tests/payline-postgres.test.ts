import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { paylineSql } from "../server/engine/templates/payline-sql.ts";

test("actual PostgreSQL Payline invoice privacy, payment verification and concurrent reconciliation", { skip: !process.env.ZURI_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/zuri_/); assert.equal(url.search, ""); assert.equal(url.hash, "");
  const require = createRequire(process.env.ZURI_TEST_TOOLS_DIR ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json") : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = require("pg");
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const name = "zuri_payline_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${name}`); url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href }); await db.connect();
  const owner = randomUUID(), member = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID();
  const migration = paylineSql("owner@example.com");
  async function query(role: "anon" | "authenticated" | "service_role", user: string | null, sql: string, values: unknown[] = []) {
    const client = new Client({ connectionString: url.href, statement_timeout: 10000 });
    try {
      await client.connect(); await client.query(`set role ${role}`);
      await client.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(user ? { sub: user, role } : { role })]);
      return await client.query(sql, values);
    } finally { await client.end(); }
  }
  const staff = (sql: string, values: unknown[] = [], user = owner) => query("authenticated", user, sql, values);
  const service = (sql: string, values: unknown[] = []) => query("service_role", null, sql, values);
  const publicQuery = (sql: string, values: unknown[] = []) => query("anon", null, sql, values);
  const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };
  const createSql = "select public.payline_create_invoice($1,$2,$3) value";
  const beginSql = "select public.payline_begin_attempt($1,$2,$3,$4,$5,$6) value";
  const recordSql = "select public.payline_record_provider($1,$2) value";
  const reconcileSql = "select public.payline_reconcile($1,$2,$3,$4,$5,$6) value";
  const details = (token: string, id = randomUUID()) => [token, id, "255712345678", " Asha ", " Mushi ", "ASHA@example.com"];
  async function invoice(title = "Invoice " + randomUUID(), amount = 25000) { return (await staff(createSql, [randomUUID(), title, amount])).rows[0].value; }
  async function state(id: string) { return (await db.query("select status,paid_at from public.payline_invoices where id=$1", [id])).rows[0]; }
  try {
    await db.query(`do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin nosuperuser nobypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin nosuperuser nobypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin nosuperuser bypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    grant usage on schema auth to anon,authenticated,service_role;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;`);
    await db.query(migration);
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'owner@example.com',now()),($2,'member@example.com',now()),($3,'visitor@example.com',now()),($4,'unconfirmed@example.com',null)", [owner, member, outsider, unconfirmed]);
    await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner'),($2,'member'),($3,'member')", [owner, member, unconfirmed]);

    await t.test("invoice creation requires explicit confirmed staff", async () => {
      for (const user of [null, outsider, unconfirmed]) {
        await assert.rejects(query(user ? "authenticated" : "anon", user, createSql, [randomUUID(), "Invoice", 25000]), code("42501"));
      }
    });
    const main = await invoice(" Consult service "), original = details(main.public_token);
    await t.test("invoices are normalized and concurrent identical creation returns one record", async () => {
      assert.equal(main.title, "Consult service"); assert.equal(main.amount, 25000); assert.equal(main.status, "open");
      const values = [randomUUID(), " Same invoice ", 75000];
      const results = await Promise.all(Array.from({ length: 6 }, () => staff(createSql, values)));
      assert.ok(results.every(r => r.rows[0].value.id === values[0]));
      assert.equal((await db.query("select count(*)::int n from public.payline_invoices where id=$1", [values[0]])).rows[0].n, 1);
      await assert.rejects(staff(createSql, [main.id, "Different title", main.amount]), code("22023"));
      await assert.rejects(staff(createSql, [main.id, main.title, main.amount], member), code("22023"));
    });
    await t.test("invoice bounds and nulls reject before storage", async () => {
      for (const values of [[null, "Invoice", 500], [randomUUID(), null, 500], [randomUUID(), " ", 500], [randomUUID(), "x".repeat(161), 500], [randomUUID(), "Invoice", null], [randomUUID(), "Invoice", 499], [randomUUID(), "Invoice", 100000001]]) {
        await assert.rejects(staff(createSql, values), code("22023"));
      }
    });
    await t.test("public links expose only a receipt projection and cannot enumerate invoices", async () => {
      const projection = (await publicQuery("select public.payline_get_invoice($1) value", [main.public_token])).rows[0].value;
      assert.deepEqual(Object.keys(projection).sort(), ["amount", "currency", "paid_at", "status", "title"]);
      assert.equal(projection.amount, main.amount);
      assert.equal((await publicQuery("select public.payline_get_invoice($1) value", [main.id])).rows[0].value, null);
      await assert.rejects(publicQuery("select * from public.payline_invoices"), code("42501"));
      for (const user of [outsider, unconfirmed]) assert.deepEqual((await staff("select * from public.payline_invoices", [], user)).rows, []);
    });
    await t.test("browser roles cannot call service-only payment or reconciliation RPCs", async () => {
      const cases: [string, unknown[]][] = [
        [beginSql, original], [recordSql, [original[1], "REF_1"]],
        ["select public.payline_webhook_attempt($1,$2)", [original[1], "REF_1"]],
        ["select public.payline_lookup_attempt($1,$2)", [main.public_token, original[1]]],
        [reconcileSql, [original[1], "REF_1", "event", "completed", 25000, "TZS"]], ["select public.payline_health()", []],
      ];
      for (const [sql, values] of cases) {
        await assert.rejects(publicQuery(sql, values), code("42501"));
        await assert.rejects(staff(sql, values), code("42501"));
      }
      assert.equal((await service("select public.payline_health() value")).rows[0].value, true);
    });
    await t.test("concurrent identical checkout requests create one private normalized attempt", async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => service(beginSql, original)));
      assert.ok(results.every(r => r.rows[0].value.id === original[1]));
      assert.equal(results[0].rows[0].value.email, "asha@example.com"); assert.equal(results[0].rows[0].value.first_name, "Asha");
      assert.equal((await db.query("select count(*)::int n from public.payline_attempts where invoice_id=$1", [main.id])).rows[0].n, 1);
      for (const [index, value] of [[2, "255713333333"], [3, "Another"], [4, "Customer"], [5, "different@example.com"]] as const) {
        const changed = [...original]; changed[index] = value; await assert.rejects(service(beginSql, changed), code("22023"));
      }
      const other = await invoice();
      await assert.rejects(service(beginSql, [other.public_token, ...original.slice(1)]), code("22023"));
    });
    await t.test("different simultaneous request IDs cannot start two active attempts", async () => {
      const other = await invoice();
      const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => service(beginSql, details(other.public_token))));
      assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
      assert.ok(outcomes.filter(outcome => outcome.status === "rejected").every((outcome: PromiseRejectedResult) => outcome.reason.code === "22023"));
      assert.equal((await db.query("select count(*)::int n from public.payline_attempts where invoice_id=$1", [other.id])).rows[0].n, 1);
    });
    await t.test("payment details reject nulls and invalid phone, name or email", async () => {
      const other = await invoice();
      for (const [index, value] of [[0, null], [1, null], [2, null], [2, "0712345678"], [2, "255512345678"], [3, " "], [3, "x".repeat(81)], [4, null], [5, "invalid"], [5, "a".repeat(255) + "@x.com"]] as const) {
        const values: unknown[] = details(other.public_token); values[index] = value;
        await assert.rejects(service(beginSql, values), code("22023"));
      }
    });
    await t.test("payer details and write paths remain private even with Supabase default grants", async () => {
      for (const table of ["payline_invoices", "payline_attempts", "payline_events"]) {
        await assert.rejects(publicQuery(`select * from public.${table}`), code("42501"));
        assert.deepEqual((await staff(`select * from public.${table}`, [], outsider)).rows, []);
        assert.deepEqual((await staff(`select * from public.${table}`, [], unconfirmed)).rows, []);
        for (const statement of [`delete from public.${table}`, `truncate public.${table}`]) await assert.rejects(staff(statement), code("42501"));
      }
      await assert.rejects(staff("update public.payline_invoices set status='paid'"), code("42501"));
      await assert.rejects(staff("update public.payline_attempts set status='completed'"), code("42501"));
      const projection = (await publicQuery("select public.payline_payment_status($1,$2) value", [main.public_token, original[1]])).rows[0].value;
      assert.deepEqual(Object.keys(projection).sort(), ["invoice_status", "paid_at", "request_id", "status"]);
      assert.equal((await publicQuery("select public.payline_payment_status($1,$2) value", [randomUUID(), original[1]])).rows[0].value, null);
      assert.equal((await publicQuery("select public.payline_payment_status($1,$2) value", [main.public_token, randomUUID()])).rows[0].value, null);
    });
    await t.test("provider references bind once and active invoices cannot be voided", async () => {
      const receipt = (await service(recordSql, [original[1], "PAY_MAIN"])).rows[0].value;
      assert.equal(receipt.status, "pending");
      assert.deepEqual((await service(recordSql, [original[1], "PAY_MAIN"])).rows[0].value, receipt);
      await assert.rejects(service(recordSql, [original[1], "OTHER_REF"]), code("P0001"));
      await assert.rejects(service(recordSql, [original[1], null]), code("P0001"));
      await assert.rejects(staff("select public.payline_void_invoice($1)", [main.id]), code("22023"));
      const lookup = (await service("select public.payline_webhook_attempt($1,$2) value", [null, "PAY_MAIN"])).rows[0].value;
      assert.equal(lookup.id, original[1]); assert.equal(lookup.amount, main.amount);
      assert.equal((await service("select public.payline_webhook_attempt($1,$2) value", [original[1], "OTHER_REF"])).rows[0].value, null);
    });
    await t.test("reconciliation requires exact invoice amount, currency and reference", async () => {
      for (const [index, value] of [[1, "WRONG_REF"], [2, null], [2, ""], [3, null], [3, "paid"], [4, null], [4, 25001], [5, null], [5, "USD"]] as const) {
        const values: unknown[] = [original[1], "PAY_MAIN", randomUUID(), "completed", main.amount, "TZS"]; values[index] = value;
        await assert.rejects(service(reconcileSql, values), code("P0001"));
      }
      assert.equal((await state(main.id)).status, "open");
      assert.equal((await db.query("select count(*)::int n from public.payline_events")).rows[0].n, 0);
    });
    await t.test("an event ID is bound to one verified payload and identical concurrent deliveries write once", async () => {
      const values = [original[1], "PAY_MAIN", "event-main-pending", "pending", main.amount, "TZS"];
      const results = await Promise.all(Array.from({ length: 6 }, () => service(reconcileSql, values)));
      assert.ok(results.every(result => result.rows[0].value.status === "pending"));
      assert.equal((await db.query("select count(*)::int n from public.payline_events where id=$1", [values[2]])).rows[0].n, 1);
      const changed = [...values]; changed[3] = "completed";
      await assert.rejects(service(reconcileSql, changed), code("P0001"));
      assert.equal((await state(main.id)).status, "open");
    });
    await t.test("a verified completion marks paid once and later failures cannot regress the receipt", async () => {
      const verified = [original[1], "PAY_MAIN", "event-main-completed", "completed", main.amount, "TZS"];
      await service(reconcileSql, verified);
      const paid = await state(main.id); assert.equal(paid.status, "paid"); assert.ok(paid.paid_at);
      for (const status of ["failed", "pending"]) {
        assert.equal((await service(reconcileSql, [original[1], "PAY_MAIN", "late-" + status, status, main.amount, "TZS"])).rows[0].value.status, "completed");
      }
      assert.deepEqual(await state(main.id), paid);
      assert.equal((await service(beginSql, original)).rows[0].value.status, "completed");
      await assert.rejects(service(beginSql, details(main.public_token)), code("22023"));
      await assert.rejects(staff("select public.payline_void_invoice($1)", [main.id]), code("22023"));
    });
    await t.test("late verified charges survive a replacement attempt and failed attempts never return to pending", async () => {
      const other = await invoice(), a = details(other.public_token), b = details(other.public_token);
      await service(beginSql, a); await service(recordSql, [a[1], "PAY_LATE_A"]);
      await service(reconcileSql, [a[1], "PAY_LATE_A", "late-a-failed", "failed", other.amount, "TZS"]);
      await service(beginSql, b); await service(recordSql, [b[1], "PAY_LATE_B"]);
      assert.equal((await service(reconcileSql, [a[1], "PAY_LATE_A", "late-a-old-pending", "pending", other.amount, "TZS"])).rows[0].value.status, "failed");
      const outcomes = await Promise.all([
        service(reconcileSql, [a[1], "PAY_LATE_A", "late-a-completed", "completed", other.amount, "TZS"]),
        service(reconcileSql, [b[1], "PAY_LATE_B", "late-b-completed", "completed", other.amount, "TZS"]),
      ]);
      assert.ok(outcomes.every(outcome => outcome.rows[0].value.status === "completed"));
      assert.equal((await state(other.id)).status, "paid");
      assert.equal((await db.query("select count(*)::int n from public.payline_attempts where invoice_id=$1 and status='completed'", [other.id])).rows[0].n, 2, "retain both provider-verified charges for manual review");
      await assert.rejects(service(beginSql, details(other.public_token)), code("22023"));
    });
    await t.test("reference and event IDs cannot be reused across different attempts", async () => {
      const other = await invoice(), attempt = details(other.public_token); await service(beginSql, attempt);
      await assert.rejects(service(recordSql, [attempt[1], "PAY_MAIN"]), code("23505"));
      await service(recordSql, [attempt[1], "PAY_OTHER"]);
      await assert.rejects(service(reconcileSql, [attempt[1], "PAY_OTHER", "event-main-pending", "pending", other.amount, "TZS"]), code("P0001"));
      assert.equal((await state(other.id)).status, "open");
    });
    await t.test("void invoice is idempotent and no new attempt can charge a voided invoice", async () => {
      const other = await invoice();
      assert.equal((await staff("select public.payline_void_invoice($1) value", [other.id])).rows[0].value, true);
      assert.equal((await staff("select public.payline_void_invoice($1) value", [other.id])).rows[0].value, true);
      await assert.rejects(service(beginSql, details(other.public_token)), code("22023"));
    });
    await t.test("reapplying the migration preserves payments, payer privacy and service-only grants", async () => {
      const invoices = (await db.query("select row_to_json(i) value from public.payline_invoices i order by id")).rows;
      const attempts = (await db.query("select row_to_json(a) value from public.payline_attempts a order by id")).rows;
      const events = (await db.query("select row_to_json(e) value from public.payline_events e order by id")).rows;
      await db.query(migration); await db.query(migration);
      assert.deepEqual((await db.query("select row_to_json(i) value from public.payline_invoices i order by id")).rows, invoices);
      assert.deepEqual((await db.query("select row_to_json(a) value from public.payline_attempts a order by id")).rows, attempts);
      assert.deepEqual((await db.query("select row_to_json(e) value from public.payline_events e order by id")).rows, events);
      await assert.rejects(publicQuery("select phone,email from public.payline_attempts"), code("42501"));
      await assert.rejects(staff(reconcileSql, [original[1], "PAY_MAIN", "forged", "completed", main.amount, "TZS"]), code("42501"));
      assert.deepEqual((await staff("select * from public.payline_attempts", [], outsider)).rows, []);
    });
  } finally { await db.end(); await admin.query(`drop database ${name}`); await admin.end(); }
});
