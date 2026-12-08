import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { templateStaffSql, TEMPLATE_CORE, templateHtml } from "../server/engine/templates/shared.ts";

test("template owner setup code stays in the private migration and is unique per generated workspace", () => {
  const first = templateStaffSql(" Owner@Example.com "), second = templateStaffSql("owner@example.com");
  const code = first.match(/PRIVATE OWNER SETUP CODE: ([a-f0-9]{48})/)?.[1];
  assert.ok(code); assert.notEqual(first, second);
  const html = templateHtml({ id: "test", title: "<Owner>", subtitle: "A & B", content: "" });
  assert.doesNotMatch(html + TEMPLATE_CORE, new RegExp(code));
  assert.match(html, /&lt;Owner&gt;/); assert.match(html, /A &amp; B/);
  for (const email of ["", "invalid", "owner@example.com\nselect", "a".repeat(255) + "@example.com"]) assert.throws(() => templateStaffSql(email));
});

test("actual PostgreSQL owner bootstrap requires confirmed identity and a one-time private code", { skip: !process.env.ZURI_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/zuri_/); assert.equal(url.search, ""); assert.equal(url.hash, "");
  const require = createRequire(process.env.ZURI_TEST_TOOLS_DIR ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json") : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = require("pg");
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const name = "zuri_auth_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${name}`); url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href }); await db.connect();
  const owner = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID(), duplicateEmail = randomUUID(), member = randomUUID();
  const migration = "begin;\n" + templateStaffSql("owner@example.com") + "\ncommit;";
  const setupCode = migration.match(/PRIVATE OWNER SETUP CODE: ([a-f0-9]{48})/)![1];
  const denied = (error: any) => { assert.equal(error.code, "42501", error.message); return true; };
  async function query(user: string | null, sql: string, values: unknown[] = [], extraClaims: Record<string, unknown> = {}) {
    const client = new Client({ connectionString: url.href, statement_timeout: 10000 });
    try {
      await client.connect(); await client.query(user ? "set role authenticated" : "set role anon");
      await client.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ ...extraClaims, ...(user ? { sub: user, role: "authenticated" } : { role: "anon" }) })]);
      return await client.query(sql, values);
    } finally { await client.end(); }
  }
  try {
    await db.query(`do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin nosuperuser nobypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin nosuperuser nobypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    grant usage on schema auth to anon,authenticated;
    alter default privileges in schema public grant all on tables to anon,authenticated;`);
    await db.query(migration);
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'owner@example.com',now()),($2,'visitor@example.com',now()),($3,'owner@example.com',null),($4,'owner@example.com',now()),($5,'member@example.com',now())", [owner, outsider, unconfirmed, duplicateEmail, member]);

    await t.test("confirmed matching email and forged user metadata never grant staff automatically", async () => {
      await db.query("update auth.users set raw_user_meta_data=$1 where id=$2", [JSON.stringify({ role: "owner", email: "owner@example.com", staff: true }), outsider]);
      for (const user of [owner, outsider, unconfirmed, duplicateEmail]) {
        const result = await query(user, "select public.kikoa_is_staff() staff", [], { email: "owner@example.com", user_metadata: { role: "owner" } });
        assert.equal(result.rows[0].staff, false);
      }
    });
    await t.test("wrong code, wrong authenticated email and unconfirmed owner fail without consuming setup", async () => {
      for (const [user, code] of [[owner, "0".repeat(48)], [owner, null], [owner, ""], [owner, setupCode + "0"], [outsider, setupCode], [unconfirmed, setupCode]] as const) {
        await assert.rejects(query(user, "select public.kikoa_claim_owner($1)", [code]), denied);
      }
      assert.equal((await db.query("select count(*)::int n from public.kikoa_staff")).rows[0].n, 0);
      assert.ok((await db.query("select setup_token_hash from public.kikoa_template_owner")).rows[0].setup_token_hash);
    });
    await t.test("anonymous callers and authenticated users cannot read or change private grants", async () => {
      await assert.rejects(query(null, "select public.kikoa_claim_owner($1)", [setupCode]), denied);
      await assert.rejects(query(null, "select public.kikoa_is_staff()"), denied);
      for (const user of [null, owner, outsider]) for (const sql of [
        "select * from public.kikoa_template_owner", "select setup_token_hash from public.kikoa_template_owner",
        "select * from public.kikoa_staff", "update public.kikoa_template_owner set setup_token_hash=null",
        "delete from public.kikoa_staff", "truncate public.kikoa_staff",
      ]) await assert.rejects(query(user, sql), denied);
      await assert.rejects(query(owner, "insert into public.kikoa_staff(user_id,role) values($1,'owner')", [owner]), denied);
    });
    await t.test("the confirmed owner claims once, consumes the token, and safe retries remain successful", async () => {
      assert.equal((await query(owner, "select public.kikoa_claim_owner($1) claimed", [setupCode])).rows[0].claimed, true);
      assert.equal((await query(owner, "select public.kikoa_is_staff() staff")).rows[0].staff, true);
      assert.equal((await db.query("select setup_token_hash from public.kikoa_template_owner")).rows[0].setup_token_hash, null);
      assert.equal((await query(owner, "select public.kikoa_claim_owner($1) claimed", [setupCode])).rows[0].claimed, true);
      await assert.rejects(query(duplicateEmail, "select public.kikoa_claim_owner($1)", [setupCode]), denied);
      assert.equal((await db.query("select count(*)::int n from public.kikoa_staff where role='owner'")).rows[0].n, 1);
    });
    await t.test("migration replay preserves the owner and never reinstates a consumed setup code", async () => {
      await db.query(migration);
      const regenerated = templateStaffSql("owner@example.com"), freshCode = regenerated.match(/PRIVATE OWNER SETUP CODE: ([a-f0-9]{48})/)![1];
      await db.query("begin;" + regenerated + "commit;");
      assert.equal((await db.query("select setup_token_hash from public.kikoa_template_owner")).rows[0].setup_token_hash, null);
      await assert.rejects(query(duplicateEmail, "select public.kikoa_claim_owner($1)", [freshCode]), denied);
      await assert.rejects(query(owner, "select * from public.kikoa_staff"), denied);
    });
    await t.test("explicit membership grants access only while the Auth account stays confirmed", async () => {
      await db.query("insert into public.kikoa_staff(user_id,role) values($1,'member'),($2,'member')", [member, unconfirmed]);
      assert.equal((await query(member, "select public.kikoa_is_staff() staff")).rows[0].staff, true);
      assert.equal((await query(unconfirmed, "select public.kikoa_is_staff() staff")).rows[0].staff, false);
      await db.query("update auth.users set email_confirmed_at=null where id=$1", [member]);
      assert.equal((await query(member, "select public.kikoa_is_staff() staff")).rows[0].staff, false);
    });
    await t.test("two simultaneous claimers of a fresh code cannot create two owners", async () => {
      // Reset only this disposable test workspace as its database administrator.
      await db.query("delete from public.kikoa_staff;delete from public.kikoa_template_owner;");
      const fresh = templateStaffSql("owner@example.com"), code = fresh.match(/PRIVATE OWNER SETUP CODE: ([a-f0-9]{48})/)![1];
      await db.query("begin;" + fresh + "commit;");
      const outcomes = await Promise.allSettled([owner, duplicateEmail].map(user => query(user, "select public.kikoa_claim_owner($1)", [code])));
      assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
      assert.equal((outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason.code, "42501");
      assert.equal((await db.query("select count(*)::int n from public.kikoa_staff where role='owner'")).rows[0].n, 1);
      assert.equal((await db.query("select setup_token_hash from public.kikoa_template_owner")).rows[0].setup_token_hash, null);
    });
  } finally { await db.end(); await admin.query(`drop database ${name}`); await admin.end(); }
});
