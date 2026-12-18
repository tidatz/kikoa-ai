import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { zuriBookingFiles } from "../server/engine/zuri-booking.ts";
import { ZURI_SCHEMA_CHECK, zuriSchemaResult } from "../server/infra/zuri-readiness.ts";

test("requires real DB booleans and never claims to have checked the browser", () => {
  assert.deepEqual(zuriSchemaResult([{guestRequest:true,staffDesk:true,tablePrivacy:true}]), {
    checks:{guestRequest:true,staffDesk:true,tablePrivacy:true},schemaVerified:true,browserVerified:false,
  });
  for (const invalid of [null, {}, [], [{guestRequest:"true",staffDesk:true,tablePrivacy:true}], [{guestRequest:true,staffDesk:true,tablePrivacy:true},{}]]) {
    assert.equal(zuriSchemaResult(invalid).schemaVerified,false);
  }
});

test("Zuri schema probe distinguishes no migrations, real booking setup, and policy drift", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
    const check = async () => zuriSchemaResult((await db.query(ZURI_SCHEMA_CHECK)).rows);
    assert.deepEqual((await check()).checks,{guestRequest:false,staffDesk:false,tablePrivacy:false});
    const files = zuriBookingFiles("owner@example.test");
    await db.exec(files["supabase/migrations/0001_zuri_booking_requests.sql"]);
    const verified = await check();
    assert.equal(verified.schemaVerified,true);
    assert.equal(verified.browserVerified,false);
    assert.deepEqual((await db.query("select count(*)::int n from public.zuri_booking_requests")).rows,[{n:0}]);
    await db.exec("alter table public.zuri_booking_requests disable row level security");
    const drift = await check();
    assert.equal(drift.schemaVerified,false);
    assert.equal(drift.checks.tablePrivacy,false);
    assert.equal(drift.checks.guestRequest,true);
  } finally { await db.close(); }
});
