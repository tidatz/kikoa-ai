import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { stockroomSql } from "../server/engine/templates/stockroom-sql.ts";
import { stockroomFiles } from "../server/engine/templates/stockroom-template.ts";
import { runStaticChecks } from "../server/engine/qa.ts";

test("Stockroom generates staff inventory, movement history and private SQL", () => {
  const files = stockroomFiles("owner@example.com");
  assert.deepEqual(Object.keys(files).sort(), ["app.js", "index.html", "supabase/migrations/0001_stockroom.sql", "template-core.js"]);
  assert.deepEqual(runStaticChecks(files, { profile: "static-supabase" }).filter(c => c.critical && c.status === "failed"), []);
  assert.doesNotMatch(files["index.html"] + files["app.js"], /PRIVATE OWNER SETUP CODE|innerHTML\s*=/);
});

test("Stockroom actual PostgreSQL inventory, journal, permissions and concurrency regressions", { skip: !process.env.ZURI_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/zuri_/); assert.equal(url.search, ""); assert.equal(url.hash, "");
  const req = createRequire(process.env.ZURI_TEST_TOOLS_DIR ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json") : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = req("pg");
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const name = "zuri_stockroom_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${name}`); url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href }); await db.connect();
  const owner = randomUUID(), member = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID();
  const migration = stockroomSql("owner@example.com");
  async function userQuery(user: string | null, sql: string, values: unknown[] = []) {
    const client = new Client({ connectionString: url.href, statement_timeout: 10000 });
    try {
      await client.connect(); await client.query(user ? "set role authenticated" : "set role anon");
      await client.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(user ? { sub: user, role: "authenticated" } : { role: "anon" })]);
      return await client.query(sql, values);
    } finally { await client.end(); }
  }
  const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };
  const save = "select public.stockroom_save_item($1,$2,$3,$4,$5,$6) value";
  const move = "select public.stockroom_move($1,$2,$3,$4) value";
  const item = (id = randomUUID(), sku = "SKU-" + randomUUID().slice(0, 8)) => [id, sku, "Desk chair", 2, 240000, 0];
  const movement = (itemId: string, delta = 5, reason = "Opening stock", id = randomUUID()) => [id, itemId, delta, reason];
  async function balance(id: string) { return BigInt((await db.query("select quantity from public.stockroom_items where id=$1", [id])).rows[0].quantity); }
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
    const product = item(undefined, "chair-1"), initial = movement(product[0] as string);

    await t.test("anonymous, ordinary and unconfirmed accounts cannot create items or movements", async () => {
      for (const user of [null, outsider, unconfirmed]) {
        await assert.rejects(userQuery(user, save, product), code("42501"));
        await assert.rejects(userQuery(user, move, initial), code("42501"));
      }
    });
    await t.test("staff creates normalized zero-stock items and idempotent opening receipts", async () => {
      const row = (await userQuery(owner, save, product)).rows[0].value;
      assert.equal(row.sku, "CHAIR-1"); assert.equal(row.quantity, 0); assert.equal(row.version, 1);
      assert.equal((await userQuery(owner, save, product)).rows[0].value.version, 1);
      const receipt = (await userQuery(owner, move, initial)).rows[0].value;
      assert.equal(receipt.quantity_after, 5); assert.equal(receipt.created_by, owner);
      assert.deepEqual((await userQuery(owner, move, initial)).rows[0].value, receipt);
      assert.equal(await balance(product[0] as string), 5n);
      assert.equal((await db.query("select count(*)::int n from public.stockroom_movements")).rows[0].n, 1);
    });
    await t.test("RLS hides inventory and history from nonstaff and unconfirmed accounts", async () => {
      for (const table of ["stockroom_items", "stockroom_movements"]) {
        assert.deepEqual((await userQuery(outsider, `select * from public.${table}`)).rows, []);
        assert.deepEqual((await userQuery(unconfirmed, `select * from public.${table}`)).rows, []);
        await assert.rejects(userQuery(null, `select * from public.${table}`), code("42501"));
      }
    });
    await t.test("direct stock edits and movement insertion are denied even to staff", async () => {
      for (const sql of ["update public.stockroom_items set quantity=999", "delete from public.stockroom_items", "update public.stockroom_movements set delta=100", "delete from public.stockroom_movements", "truncate public.stockroom_movements"]) await assert.rejects(userQuery(owner, sql), code("42501"));
      await assert.rejects(userQuery(owner, "insert into public.stockroom_movements(id,item_id,delta,reason,quantity_after,created_by) values($1,$2,1,'Bypass',6,$3)", [randomUUID(), product[0], owner]), code("42501"));
    });
    await t.test("journal trigger also rejects direct administrator UPDATE and DELETE", async () => {
      await assert.rejects(db.query("update public.stockroom_movements set reason='Changed' where id=$1", [initial[0]]), code("55000"));
      await assert.rejects(db.query("delete from public.stockroom_movements where id=$1", [initial[0]]), code("55000"));
      assert.equal(await balance(product[0] as string), 5n);
    });
    await t.test("a reused movement reference cannot change quantity, reason, item or actor", async () => {
      for (const [index, value] of [[1, randomUUID()], [2, 10], [3, "Different reason"]] as const) {
        const changed = [...initial]; changed[index] = value;
        await assert.rejects(userQuery(owner, move, changed), code("22023"));
      }
      await assert.rejects(userQuery(member, move, initial), code("22023"));
      assert.equal(await balance(product[0] as string), 5n);
    });
    await t.test("insufficient stock rolls back both the journal and balance", async () => {
      const out = movement(product[0] as string, -6, "Customer sale");
      await assert.rejects(userQuery(owner, move, out), code("22023"));
      assert.equal(await balance(product[0] as string), 5n);
      assert.equal((await db.query("select count(*)::int n from public.stockroom_movements where id=$1", [out[0]])).rows[0].n, 0);
    });
    await t.test("simultaneous stock-outs cannot produce negative stock", async () => {
      const result = await Promise.allSettled([userQuery(owner, move, movement(product[0] as string, -4, "Sale A")), userQuery(member, move, movement(product[0] as string, -4, "Sale B"))]);
      assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
      assert.equal((result.find(r => r.status === "rejected") as PromiseRejectedResult).reason.code, "22023");
      assert.equal(await balance(product[0] as string), 1n);
    });
    await t.test("eight simultaneous identical receipts increment stock once", async () => {
      const receipt = movement(product[0] as string, 10, "Supplier delivery");
      const results = await Promise.all(Array.from({ length: 8 }, () => userQuery(owner, move, receipt)));
      assert.ok(results.every(r => r.rows[0].value.id === receipt[0]));
      assert.equal(await balance(product[0] as string), 11n);
      assert.equal((await db.query("select count(*)::int n from public.stockroom_movements where id=$1", [receipt[0]])).rows[0].n, 1);
    });
    await t.test("item metadata edits cannot change stock and reject stale versions", async () => {
      const current = (await db.query("select version from public.stockroom_items where id=$1", [product[0]])).rows[0].version;
      const edit = [...product]; edit[2] = "Updated chair"; edit[5] = current;
      assert.equal((await userQuery(owner, save, edit)).rows[0].value.name, "Updated chair");
      assert.equal((await userQuery(owner, save, edit)).rows[0].value.version, current + 1);
      const stale = [...edit]; stale[2] = "Stale change";
      await assert.rejects(userQuery(owner, save, stale), code("40001"));
      assert.equal(await balance(product[0] as string), 11n);
    });
    await t.test("item SKU is unique and item and movement bounds are enforced", async () => {
      await assert.rejects(userQuery(owner, save, item(undefined, "CHAIR-1")), code("23505"));
      for (const [index, value] of [[1, "bad sku"], [2, ""], [3, -1], [4, -1], [4, 1000000000001], [5, -1]] as const) {
        const values = item(); values[index] = value; await assert.rejects(userQuery(owner, save, values), code("22023"));
      }
      for (const [index, value] of [[1, randomUUID()], [2, 0], [2, 1000000001], [3, "x"], [3, "x".repeat(501)]] as const) {
        const values = movement(product[0] as string); values[index] = value; await assert.rejects(userQuery(owner, move, values), code("22023"));
      }
    });
    await t.test("only zero-stock items can be archived; journal replay works afterward", async () => {
      let version = (await db.query("select version from public.stockroom_items where id=$1", [product[0]])).rows[0].version;
      await assert.rejects(userQuery(owner, "select public.stockroom_archive_item($1,$2)", [product[0], version]), code("22023"));
      const final = movement(product[0] as string, -11, "Transfer remaining stock");
      await userQuery(owner, move, final);
      version = (await db.query("select version from public.stockroom_items where id=$1", [product[0]])).rows[0].version;
      await userQuery(owner, "select public.stockroom_archive_item($1,$2)", [product[0], version]);
      await userQuery(owner, "select public.stockroom_archive_item($1,$2)", [product[0], version]);
      assert.equal((await userQuery(owner, move, final)).rows[0].value.quantity_after, 0);
      await assert.rejects(userQuery(owner, move, movement(product[0] as string, 1)), code("22023"));
      assert.equal(await balance(product[0] as string), 0n);
    });
    await t.test("stored balances equal the append-only journal and survive migration replay", async () => {
      const before = (await db.query("select row_to_json(m) value from public.stockroom_movements m order by id")).rows;
      await db.query(migration); await db.query(migration);
      assert.deepEqual((await db.query("select row_to_json(m) value from public.stockroom_movements m order by id")).rows, before);
      const totals = await db.query("select i.quantity,coalesce(sum(m.delta),0) total from public.stockroom_items i left join public.stockroom_movements m on m.item_id=i.id group by i.id");
      assert.ok(totals.rows.every((row: any) => BigInt(row.quantity) === BigInt(row.total)));
    });
  } finally { await db.end(); await admin.query(`drop database ${name}`); await admin.end(); }
});
