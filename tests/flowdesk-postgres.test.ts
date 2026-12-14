import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { flowdeskSql } from "../server/engine/templates/flowdesk-sql.ts";
import { flowdeskFiles } from "../server/engine/templates/flowdesk-template.ts";
import { runStaticChecks } from "../server/engine/qa.ts";

test("Flowdesk generates a complete linked staff app and migration", () => {
  const files = flowdeskFiles("owner@example.com");
  assert.deepEqual(Object.keys(files).sort(), ["app.js", "index.html", "supabase/migrations/0001_flowdesk.sql", "template-core.js"]);
  assert.deepEqual(runStaticChecks(files, { profile: "static-supabase" }).filter(c => c.critical && c.status === "failed"), []);
  assert.doesNotMatch(files["index.html"] + files["app.js"], /PRIVATE OWNER SETUP CODE|innerHTML\s*=/);
});

test("Flowdesk actual PostgreSQL contact, deal, role and concurrency regressions", { skip: !process.env.ZURI_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/zuri_/); assert.equal(url.search, ""); assert.equal(url.hash, "");
  const req = createRequire(process.env.ZURI_TEST_TOOLS_DIR ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json") : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = req("pg");
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const name = "zuri_flowdesk_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${name}`); url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href }); await db.connect();
  const owner = randomUUID(), member = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID();
  const migration = flowdeskSql("owner@example.com");
  async function userQuery(user: string | null, sql: string, values: unknown[] = []) {
    const client = new Client({ connectionString: url.href, statement_timeout: 10000 });
    try {
      await client.connect(); await client.query(user ? "set role authenticated" : "set role anon");
      await client.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(user ? { sub: user, role: "authenticated" } : { role: "anon" })]);
      return await client.query(sql, values);
    } finally { await client.end(); }
  }
  const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };
  const saveContact = "select public.flowdesk_save_contact($1,$2,$3,$4,$5,$6,$7) as value";
  const saveDeal = "select public.flowdesk_save_deal($1,$2,$3,$4,$5,$6,$7,$8) as value";
  const contact = (id = randomUUID(), name = "Amina Ally", version = 0) => [id, name, "Ocean Traders", " AMINA@EXAMPLE.COM ", "+255700000000", "Follow up next week", version];
  const deal = (contactId: string, id = randomUUID(), stage = "new", version = 0) => [id, contactId, "Website project", 150000, stage, "2027-01-15", "Proposal pending", version];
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
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'owner@example.com',now()),($2,'member@example.com',now()),($3,'visitor@example.com',now()),($4,'unconfirmed@example.com',null)", [owner, member, outsider, unconfirmed]);
    await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner'),($2,'member'),($3,'member')", [owner, member, unconfirmed]);
    const a = contact(), d = deal(a[0] as string);

    await t.test("anonymous, ordinary and unconfirmed accounts cannot write CRM data", async () => {
      for (const user of [null, outsider, unconfirmed]) await assert.rejects(userQuery(user, saveContact, a), code("42501"));
      assert.equal((await db.query("select count(*)::int n from public.flowdesk_contacts")).rows[0].n, 0);
    });
    await t.test("confirmed staff creates normalized contacts and linked deals", async () => {
      const saved = (await userQuery(owner, saveContact, a)).rows[0].value;
      assert.equal(saved.email, "amina@example.com"); assert.equal(saved.version, 1);
      const linked = (await userQuery(member, saveDeal, d)).rows[0].value;
      assert.equal(linked.contact_id, a[0]); assert.equal(linked.stage, "new");
      assert.equal((await userQuery(member, "select count(*)::int n from public.flowdesk_contacts")).rows[0].n, 1);
    });
    await t.test("RLS hides every CRM row from a signed-in nonstaff account", async () => {
      for (const table of ["flowdesk_contacts", "flowdesk_deals"]) {
        assert.deepEqual((await userQuery(outsider, `select * from public.${table}`)).rows, []);
        assert.deepEqual((await userQuery(unconfirmed, `select * from public.${table}`)).rows, []);
        await assert.rejects(userQuery(null, `select * from public.${table}`), code("42501"));
      }
    });
    await t.test("even staff cannot bypass RPCs using direct insert, update or delete", async () => {
      for (const sql of ["update public.flowdesk_contacts set full_name='Changed'", "delete from public.flowdesk_contacts", "update public.flowdesk_deals set value_tzs=0", "delete from public.flowdesk_deals"]) await assert.rejects(userQuery(owner, sql), code("42501"));
      await assert.rejects(userQuery(owner, "insert into public.flowdesk_contacts(id,full_name) values($1,'Injected')", [randomUUID()]), code("42501"));
      await assert.rejects(userQuery(owner, "select * from public.kikoa_staff"), code("42501"));
    });
    await t.test("same UUID retries preserve contacts and deals without duplicates", async () => {
      assert.equal((await userQuery(owner, saveContact, a)).rows[0].value.version, 1);
      assert.equal((await userQuery(owner, saveDeal, d)).rows[0].value.version, 1);
      assert.equal((await db.query("select count(*)::int n from public.flowdesk_contacts")).rows[0].n, 1);
      const changed = [...a]; changed[1] = "Different person";
      await assert.rejects(userQuery(owner, saveContact, changed), code("40001"));
    });
    await t.test("concurrent identical creates return one persisted contact", async () => {
      const values = contact(); const results = await Promise.all(Array.from({ length: 6 }, () => userQuery(owner, saveContact, values)));
      assert.ok(results.every(r => r.rows[0].value.id === values[0]));
      assert.equal((await db.query("select count(*)::int n from public.flowdesk_contacts where id=$1", [values[0]])).rows[0].n, 1);
    });
    await t.test("contact edits use optimistic versions and allow identical response-loss retries", async () => {
      const update = [...a]; update[1] = "Amina Updated"; update[6] = 1;
      assert.equal((await userQuery(owner, saveContact, update)).rows[0].value.version, 2);
      assert.equal((await userQuery(owner, saveContact, update)).rows[0].value.version, 2);
      const stale = [...update]; stale[1] = "Stale edit";
      await assert.rejects(userQuery(member, saveContact, stale), code("40001"));
    });
    await t.test("concurrent conflicting edits cannot overwrite each other", async () => {
      const first = [...a]; first[1] = "Concurrent A"; first[6] = 2;
      const second = [...first]; second[1] = "Concurrent B";
      const result = await Promise.allSettled([userQuery(owner, saveContact, first), userQuery(member, saveContact, second)]);
      assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
      assert.equal((result.find(r => r.status === "rejected") as PromiseRejectedResult).reason.code, "40001");
      assert.equal((await db.query("select version from public.flowdesk_contacts where id=$1", [a[0]])).rows[0].version, 3);
    });
    await t.test("deal pipeline transitions and follow-up edits persist", async () => {
      let version = 1;
      for (const stage of ["qualified", "proposal", "won", "lost"]) {
        const values = [...d]; values[4] = stage; values[7] = version;
        const updated = (await userQuery(owner, saveDeal, values)).rows[0].value;
        assert.equal(updated.stage, stage); assert.equal(updated.version, ++version);
        assert.equal((await userQuery(owner, saveDeal, values)).rows[0].value.version, version);
      }
    });
    await t.test("invalid contacts and deals never create records", async () => {
      for (const [index, value] of [[1, " "], [3, "invalid-email"], [5, "x".repeat(4001)], [6, -1]] as const) {
        const values = contact(); values[index] = value; await assert.rejects(userQuery(owner, saveContact, values), code("22023"));
      }
      for (const [index, value] of [[1, randomUUID()], [2, ""], [3, -1], [3, 1000000000001], [4, "secret"], [5, "infinity"], [6, "x".repeat(4001)]] as const) {
        const values = deal(a[0] as string); values[index] = value; await assert.rejects(userQuery(owner, saveDeal, values), code("22023"));
      }
    });
    await t.test("archives preserve history and require linked deals to be archived first", async () => {
      await assert.rejects(userQuery(owner, "select public.flowdesk_archive_contact($1,$2)", [a[0], 3]), code("22023"));
      assert.equal((await userQuery(owner, "select public.flowdesk_archive_deal($1,$2) id", [d[0], 5])).rows[0].id, d[0]);
      assert.equal((await userQuery(owner, "select public.flowdesk_archive_deal($1,$2) id", [d[0], 5])).rows[0].id, d[0]);
      assert.equal((await userQuery(owner, "select public.flowdesk_archive_contact($1,$2) id", [a[0], 3])).rows[0].id, a[0]);
      assert.equal((await db.query("select archived from public.flowdesk_contacts where id=$1", [a[0]])).rows[0].archived, true);
      assert.equal((await db.query("select archived from public.flowdesk_deals where id=$1", [d[0]])).rows[0].archived, true);
      await assert.rejects(userQuery(owner, saveDeal, deal(a[0] as string)), code("22023"));
    });
    await t.test("migration replay preserves CRM data and explicit staff membership", async () => {
      const before = (await db.query("select row_to_json(c) value from public.flowdesk_contacts c order by id")).rows;
      await db.query(migration); await db.query(migration);
      assert.deepEqual((await db.query("select row_to_json(c) value from public.flowdesk_contacts c order by id")).rows, before);
      assert.equal((await userQuery(owner, "select public.kikoa_is_staff() allowed")).rows[0].allowed, true);
      assert.deepEqual((await userQuery(outsider, "select * from public.flowdesk_contacts")).rows, []);
    });
  } finally { await db.end(); await admin.query(`drop database ${name}`); await admin.end(); }
});
