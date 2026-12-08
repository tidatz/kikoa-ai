import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { relayFiles, RELAY_MIGRATION } from "../server/engine/templates/relay-template.ts";
import { RELAY_CRON_PATH, RELAY_CRON_OPTIONAL_SQL, RELAY_CRON_WORKER_SQL } from "../server/engine/templates/relay-automation.ts";
import { migrationFiles } from "../server/infra/migration-guard.ts";
import { publicProjectFiles } from "../server/infra/public-project-files.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";

const configured = process.env.ZURI_TEST_DATABASE_URL;
const ownerEmail = "owner@example.invalid";
const errorCode = (code: string) => (error: any) => { assert.equal(error.code, code, error.message); return true; };

test("Relay optional automation is private and excluded from automatic migrations", async () => {
  const files = relayFiles(ownerEmail);
  assert.equal(files[RELAY_CRON_PATH], RELAY_CRON_OPTIONAL_SQL);
  assert.deepEqual(migrationFiles(files).map(file => file.path), [RELAY_MIGRATION]);
  assert.equal(Object.hasOwn(publicProjectFiles(files), RELAY_CRON_PATH), false);
  assert.equal(serveProjectFiles(files, RELAY_CRON_PATH, { sandboxed: true, cache: "no-store" }).status, 404);
  assert.doesNotMatch(RELAY_CRON_OPTIONAL_SQL, /create\s+extension/i);
  assert.match(RELAY_CRON_OPTIONAL_SQL, /cron\.schedule\('kikoa-relay-due','\*\/5 \* \* \* \*',command_text\)/);
  assert.match(RELAY_CRON_OPTIONAL_SQL, /cron\.unschedule\('kikoa-relay-due'\)/);
});

async function fixture() {
  const url = new URL(configured!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Remote databases are forbidden");
  assert.match(url.pathname, /^\/zuri_(regression|test_[a-z0-9_]+)$/);
  assert.equal(url.search, ""); assert.equal(url.hash, "");
  const require = createRequire(process.env.ZURI_TEST_TOOLS_DIR
    ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json")
    : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = require("pg");
  const admin = new Client({ connectionString: url.href });
  const databaseName = "zuri_test_" + randomUUID().replaceAll("-", "");
  url.pathname = "/" + databaseName;
  const db = new Client({ connectionString: url.href });
  const createdRoles: string[] = [];
  let adminConnected = false, databaseCreated = false, dbConnected = false, restoreServiceBypass = false, closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    const errors: unknown[] = [];
    const cleanup = async (action: () => Promise<unknown>) => { try { await action(); } catch (error) { errors.push(error); } };
    if (dbConnected) await cleanup(() => db.end());
    if (databaseCreated) await cleanup(() => admin.query(`drop database ${databaseName} with (force)`));
    // Other serial suites use a restricted service_role. Restore its exact original attribute.
    if (restoreServiceBypass) await cleanup(async () => {
      await admin.query("alter role service_role nobypassrls");
      assert.equal((await admin.query("select rolbypassrls from pg_roles where rolname='service_role'")).rows[0].rolbypassrls, false);
    });
    for (const role of createdRoles) await cleanup(() => admin.query(`drop role ${role}`));
    if (adminConnected) await cleanup(() => admin.end());
    if (errors.length) throw new AggregateError(errors, "Relay local fixture cleanup failed");
  }
  try {
    await admin.connect(); adminConnected = true;
    await admin.query(`create database ${databaseName}`); databaseCreated = true;
    await db.connect(); dbConnected = true;
    for (const role of ["anon", "authenticated", "service_role"]) {
      const existing = (await admin.query("select rolsuper,rolbypassrls from pg_roles where rolname=$1", [role])).rows[0];
      if (!existing) {
        await admin.query(`create role ${role} nologin nosuperuser noinherit ${role === "service_role" ? "bypassrls" : "nobypassrls"}`);
        createdRoles.push(role);
      } else {
        assert.equal(existing.rolsuper, false);
        if (role === "service_role" && !existing.rolbypassrls) {
          // This is only the explicitly guarded disposable loopback cluster; suites run serially.
          await admin.query("alter role service_role bypassrls"); restoreServiceBypass = true;
        } else assert.equal(existing.rolbypassrls, role === "service_role");
      }
    }
    await db.query(`create schema auth;
    create table auth.users(id uuid primary key,email text not null,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
        nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
    $$;
    alter default privileges in schema public grant all on tables to anon,authenticated;
    alter default privileges in schema public grant execute on functions to anon,authenticated;`);
    await db.query(relayFiles(ownerEmail)[RELAY_MIGRATION]);
    const owner = randomUUID(), outsider = randomUUID();
    await db.query("insert into auth.users values($1,$2,now()),($3,'visitor@example.invalid',now())", [owner, ownerEmail, outsider]);
    await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner')", [owner]);
    async function connection() { const client = new Client({ connectionString: url.href, statement_timeout: 10_000 }); await client.connect(); return client; }
    async function as(role: string, uid: string, sql: string, args: unknown[] = []) {
      assert.ok(["anon", "authenticated", "service_role"].includes(role));
      const client = await connection();
      try {
        await client.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await client.query(`set role ${role}`); return await client.query(sql, args);
      } finally { await client.end(); }
    }
    async function schedule() {
      const workflow = randomUUID();
      await as("authenticated", owner, "select public.relay_save_workflow($1,'Scheduled follow-up',$2::jsonb,true)",
        [workflow, JSON.stringify([{ kind: "create_task", text: "Review the request" }, { kind: "append_event", text: "Review scheduled" }])]);
      await as("authenticated", owner, "select public.relay_save_schedule($1,60,now()-interval '3 hours',true)", [workflow]);
      return workflow;
    }
    return { db, owner, outsider, connection, as, schedule, close };
  } catch (error) {
    try { await close(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Relay local fixture setup and cleanup failed");
    }
    throw error;
  }
}

test("Relay optional worker real PostgreSQL authorization, delegation and atomic due execution", { skip: !configured }, async t => {
  const f = await fixture(); t.after(f.close);
  await t.test("activation fails closed without pg_cron and creates no private objects", async () => {
    assert.equal((await f.db.query("select exists(select 1 from pg_extension where extname='pg_cron') as installed")).rows[0].installed, false);
    await assert.rejects(f.db.query(RELAY_CRON_OPTIONAL_SQL), errorCode("55000"));
    await f.db.query("rollback");
    assert.equal((await f.db.query("select to_regnamespace('kikoa_relay_private') as schema")).rows[0].schema, null);
  });
  await t.test("browser and service roles cannot activate the optional SQL or install its worker", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      await assert.rejects(f.as(role, f.owner, RELAY_CRON_OPTIONAL_SQL), errorCode("42501"));
      await assert.rejects(f.as(role, f.owner, RELAY_CRON_WORKER_SQL), errorCode("42501"));
    }
  });
  await t.test("worker revokes broad default grants, including the service role that bypasses RLS", async () => {
    await f.db.query(`alter default privileges grant all on schemas to anon,authenticated,service_role;
      alter default privileges grant all on tables to anon,authenticated,service_role;
      alter default privileges grant execute on functions to anon,authenticated,service_role;`);
    await f.db.query(RELAY_CRON_WORKER_SQL);
    await f.db.query(RELAY_CRON_WORKER_SQL); // Reapplying this owner-managed installer preserves the boundary.
    for (const role of ["anon", "authenticated", "service_role"]) {
      const privileges = (await f.db.query(`select
        has_schema_privilege($1,'kikoa_relay_private','USAGE') as schema,
        has_table_privilege($1,'kikoa_relay_private.automation_batches','SELECT,INSERT,UPDATE,DELETE') as rows,
        has_function_privilege($1,'kikoa_relay_private.run_due()','EXECUTE') as run`, [role])).rows[0];
      assert.deepEqual(privileges, { schema: false, rows: false, run: false });
      await assert.rejects(f.as(role, f.owner, "select kikoa_relay_private.run_due()"), errorCode("42501"));
      await assert.rejects(f.as(role, f.owner, "select * from kikoa_relay_private.automation_batches"), errorCode("42501"));
    }
  });
  const previousClaims = JSON.stringify({ sub: f.outsider, role: "authenticated", marker: "original-claim-context" });
  async function context(client = f.db) {
    return (await client.query("select current_setting('request.jwt.claim.sub',true) as sub,current_setting('request.jwt.claims',true) as claims")).rows[0];
  }
  async function setContext(client = f.db) {
    await client.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [f.outsider, previousClaims]);
  }
  await t.test("worker derives the confirmed owner, records real effects and restores both caller claims", async () => {
    const workflow = await f.schedule(); await setContext();
    const before = await context();
    const receipts = (await f.db.query("select kikoa_relay_private.run_due() as value")).rows[0].value;
    assert.equal(receipts.length, 1); assert.equal(receipts[0].workflow_id, workflow); assert.equal(receipts[0].status, "succeeded");
    assert.deepEqual(await context(), before);
    const run = (await f.db.query("select actor_id from public.relay_runs where run_id=$1", [receipts[0].run_id])).rows[0];
    assert.equal(run.actor_id, f.owner);
    const batch = (await f.db.query("select delegated_owner_id,results from kikoa_relay_private.automation_batches")).rows[0];
    assert.equal(batch.delegated_owner_id, f.owner); assert.deepEqual(batch.results, receipts);
    for (const table of ["relay_tasks", "relay_events"]) assert.equal((await f.db.query(`select count(*)::int n from public.${table} where run_id=$1`, [receipts[0].run_id])).rows[0].n, 1);
  });
  await t.test("concurrent scheduler callbacks execute once and empty ticks add no application audit rows", async () => {
    const workflow = await f.schedule();
    const results = await Promise.all(Array.from({ length: 6 }, async () => {
      const client = await f.connection();
      try {
        await setContext(client); const before = await context(client);
        const receipts = (await client.query("select kikoa_relay_private.run_due() as value")).rows[0].value;
        assert.deepEqual(await context(client), before); return receipts;
      } finally { await client.end(); }
    }));
    const receipts = results.flat(); assert.equal(receipts.length, 1); assert.equal(receipts[0].workflow_id, workflow);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_runs where workflow_id=$1", [workflow])).rows[0].n, 1);
    const before = (await f.db.query("select count(*)::int n from kikoa_relay_private.automation_batches")).rows[0].n;
    assert.deepEqual((await f.db.query("select kikoa_relay_private.run_due() as value")).rows[0].value, []);
    assert.equal((await f.db.query("select count(*)::int n from kikoa_relay_private.automation_batches")).rows[0].n, before);
  });
  await t.test("revoking owner membership or email confirmation prevents future delegated actions", async () => {
    const workflow = await f.schedule(); await setContext(); const before = await context();
    await f.db.query("update auth.users set email_confirmed_at=null where id=$1", [f.owner]);
    await assert.rejects(f.db.query("select kikoa_relay_private.run_due()"), errorCode("42501"));
    assert.deepEqual(await context(), before);
    await f.db.query("update auth.users set email_confirmed_at=now() where id=$1", [f.owner]);
    await f.db.query("delete from public.kikoa_staff where user_id=$1", [f.owner]);
    await assert.rejects(f.db.query("select kikoa_relay_private.run_due()"), errorCode("42501"));
    assert.deepEqual(await context(), before);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_runs where workflow_id=$1", [workflow])).rows[0].n, 0);
    await f.db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner')", [f.owner]);
    await f.db.query("select kikoa_relay_private.run_due()");
  });
  await t.test("delegation audit failure rolls back actions, schedule advance and the execution receipt", async () => {
    const workflow = await f.schedule(); await setContext(); const before = await context();
    const scheduled = (await f.db.query("select next_run_at from public.relay_schedules where workflow_id=$1", [workflow])).rows[0].next_run_at;
    await f.db.query(`create function kikoa_relay_private.test_audit_failure() returns trigger language plpgsql as $$begin raise exception 'Injected audit failure'; end$$;
      create trigger test_audit_failure before insert on kikoa_relay_private.automation_batches for each row execute function kikoa_relay_private.test_audit_failure();`);
    await assert.rejects(f.db.query("select kikoa_relay_private.run_due()"), errorCode("P0001"));
    assert.deepEqual(await context(), before);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_runs where workflow_id=$1", [workflow])).rows[0].n, 0);
    assert.deepEqual((await f.db.query("select next_run_at from public.relay_schedules where workflow_id=$1", [workflow])).rows[0].next_run_at, scheduled);
    await f.db.query("drop trigger test_audit_failure on kikoa_relay_private.automation_batches; drop function kikoa_relay_private.test_audit_failure()");
    const retry = (await f.db.query("select kikoa_relay_private.run_due() as value")).rows[0].value;
    assert.equal(retry.length, 1); assert.equal(retry[0].workflow_id, workflow); assert.equal(retry[0].status, "succeeded");
  });
});
