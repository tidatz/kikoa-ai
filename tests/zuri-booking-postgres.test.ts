import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { ZURI_BOOKING_SQL } from "../server/engine/zuri-booking-sql.ts";

const connection = process.env.ZURI_TEST_DATABASE_URL;
const functionName = "public.zuri_request_booking(uuid,date,date,integer,text,text)";
const rpc = "select public.zuri_request_booking($1::uuid,$2::date,$3::date,$4::integer,$5::text,$6::text) as id";

// This integration suite never uses DATABASE_URL or any platform/customer credential.
// Opt in with a disposable, loopback-only PostgreSQL cluster and the explicit test database name.
function safeTestUrl(value: string) {
  const url = new URL(value);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol), "Use a PostgreSQL test URL");
  assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(url.hostname), "Remote databases are forbidden");
  assert.match(url.pathname, /^\/zuri_(?:regression|test_[a-z0-9_]+)$/, "Use a dedicated zuri test database");
  assert.equal(url.search, "", "Connection overrides are forbidden");
  assert.equal(url.hash, "", "Connection overrides are forbidden");
  return url;
}

test("Zuri booking SQL against isolated PostgreSQL", { skip: !connection }, async (t) => {
  const baseUrl = safeTestUrl(connection!);
  // Optional test tools stay separate from the application dependency tree.
  const toolRequire = createRequire(process.env.ZURI_TEST_TOOLS_DIR
    ? path.join(process.env.ZURI_TEST_TOOLS_DIR, "package.json")
    : new URL("./fixtures/zuri-tools/package.json", import.meta.url));
  const { Client } = toolRequire("pg");
  const suffix = `${process.pid}_${randomBytes(6).toString("hex")}`;
  const databaseName = `zuri_test_${suffix}`;
  const outsiderRole = `zuri_test_outsider_${suffix}`;
  const dbUrl = new URL(baseUrl);
  dbUrl.pathname = `/${databaseName}`;
  const admin = new Client({ connectionString: baseUrl.href, statement_timeout: 10000 });
  const createdRoles: string[] = [];
  let db: any;
  let createdDatabase = false;
  const newClient = () => new Client({ connectionString: dbUrl.href, statement_timeout: 10000 });
  async function asRole(role: string, query: string, params: unknown[] = []) {
    assert.ok(["anon", "authenticated", outsiderRole].includes(role));
    const client = newClient();
    try {
      await client.connect();
      await client.query(`set role "${role}"`);
      return await client.query(query, params);
    } finally { await client.end(); }
  }
  const expectedError = (code: string) => (error: any) => {
    assert.equal(error.code, code, error.message);
    return true;
  };
  try {
    await admin.connect();
    await admin.query(`create database "${databaseName}"`);
    createdDatabase = true;
    db = newClient();
    await db.connect();
    for (const role of ["anon", "authenticated", outsiderRole]) {
      const existing = await admin.query("select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname=$1", [role]);
      if (!existing.rows.length) {
        await admin.query(`create role "${role}" nologin nosuperuser nobypassrls noinherit`);
        createdRoles.push(role);
      } else {
        assert.equal(existing.rows[0].rolsuper, false, "Do not test with a privileged public role");
        assert.equal(existing.rows[0].rolbypassrls, false, "Do not test with a role that bypasses RLS");
      }
    }
    // Reproduce Supabase's broad default table grants before creating the exact generated schema.
    await db.query("alter default privileges in schema public grant all on tables to anon, authenticated");
    await db.query(ZURI_BOOKING_SQL);
    const today = (await db.query("select (now() at time zone 'Africa/Dar_es_Salaam')::date::text as day")).rows[0].day;
    const day = (offset: number) => {
      const date = new Date(`${today}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const booking = (overrides: Partial<{ id: any; arrival: any; departure: any; guests: any; room: any; contact: any }> = {}) => {
      const b = { id: randomUUID(), arrival: day(1), departure: day(3), guests: 2, room: "garden", contact: "Guest@Example.com", ...overrides };
      return [b.id, b.arrival, b.departure, b.guests, b.room, b.contact];
    };
    const saved = booking();

    await t.test("RPC persists a normalized request and returns only its UUID", async () => {
      const result = await asRole("anon", rpc, saved);
      assert.deepEqual(result.rows, [{ id: saved[0] }]);
      const row = (await db.query("select * from public.zuri_booking_requests where request_id=$1", [saved[0]])).rows[0];
      assert.equal(row.contact, "guest@example.com");
      assert.equal(row.room, "garden");
      assert.equal(row.guests, 2);
      assert.ok(row.created_at instanceof Date);
    });

    await t.test("identical normalized retry across new connections leaves one unchanged row", async () => {
      const before = (await db.query("select row_to_json(r) as row from public.zuri_booking_requests r where request_id=$1", [saved[0]])).rows[0].row;
      const retry = [...saved]; retry[5] = "  GUEST@EXAMPLE.COM  ";
      assert.deepEqual((await asRole("authenticated", rpc, retry)).rows, [{ id: saved[0] }]);
      const after = await db.query("select row_to_json(r) as row from public.zuri_booking_requests r where request_id=$1", [saved[0]]);
      assert.equal(after.rows.length, 1);
      assert.deepEqual(after.rows[0].row, before);
    });

    for (const [field, replacement] of [[1, day(2)], [2, day(4)], [3, 3], [4, "ocean"], [5, "other@example.com"]] as const) {
      await t.test(`same UUID with changed parameter ${field} is rejected`, async () => {
        const changed = [...saved]; changed[field] = replacement;
        await assert.rejects(asRole("anon", rpc, changed), expectedError("22023"));
        assert.equal((await db.query("select count(*)::int as n from public.zuri_booking_requests where request_id=$1", [saved[0]])).rows[0].n, 1);
      });
    }

    await t.test("concurrent identical RPC calls save exactly one row", async () => {
      const values = booking();
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => asRole(i % 2 ? "anon" : "authenticated", rpc, values)));
      assert.ok(results.every(r => r.rows[0].id === values[0]));
      assert.equal((await db.query("select count(*)::int as n from public.zuri_booking_requests where request_id=$1", [values[0]])).rows[0].n, 1);
    });

    await t.test("concurrent changed payloads cannot overwrite the winning request", async () => {
      const first = booking(), second = [...first]; second[5] = "competitor@example.com";
      const results = await Promise.allSettled([asRole("anon", rpc, first), asRole("authenticated", rpc, second)]);
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
      const failure = results.find(r => r.status === "rejected") as PromiseRejectedResult;
      assert.equal(failure.reason.code, "22023");
      const expectedContact = results[0].status === "fulfilled" ? "guest@example.com" : "competitor@example.com";
      const row = (await db.query("select contact from public.zuri_booking_requests where request_id=$1", [first[0]])).rows;
      assert.deepEqual(row, [{ contact: expectedContact }]);
    });

    const invalids: [string, Record<string, unknown>, string?][] = [
      ["null UUID", { id: null }], ["malformed UUID", { id: "not-a-uuid" }, "22P02"],
      ["null arrival", { arrival: null }], ["null departure", { departure: null }],
      ["invalid date", { arrival: "2030-02-31" }, "22008"],
      ["past arrival", { arrival: day(-1), departure: day(1) }],
      ["arrival beyond one year", { arrival: day(366), departure: day(367) }],
      ["same-day departure", { departure: day(1) }], ["departure before arrival", { departure: day(0) }],
      ["stay longer than 30 nights", { departure: day(32) }],
      ["infinite arrival", { arrival: "infinity", departure: "infinity" }],
      ["infinite departure", { departure: "infinity" }],
      ["null guests", { guests: null }], ["zero guests", { guests: 0 }],
      ["too many guests", { guests: 5 }], ["fractional guests", { guests: "1.5" }, "22P02"],
      ["null room", { room: null }], ["unrecognized room", { room: "presidential" }],
      ["null contact", { contact: null }], ["empty contact", { contact: "" }],
      ["invalid email", { contact: "guest@example" }], ["email with whitespace", { contact: "guest name@example.com" }],
      ["email with newline", { contact: "guest\n@example.com" }],
      ["oversize contact", { contact: "a".repeat(243) + "@example.com" }],
    ];
    for (const [name, overrides, code = "22023"] of invalids) {
      await t.test(`rejects ${name} without inserting`, async () => {
        const before = (await db.query("select count(*)::int as n from public.zuri_booking_requests")).rows[0].n;
        await assert.rejects(asRole("anon", rpc, booking(overrides)), expectedError(code));
        assert.equal((await db.query("select count(*)::int as n from public.zuri_booking_requests")).rows[0].n, before);
      });
    }

    await t.test("inclusive arrival and stay bounds are accepted using the property date", async () => {
      for (const values of [booking({ arrival: day(0), departure: day(30), guests: 1 }),
        booking({ arrival: day(365), departure: day(395), guests: 4, room: "ocean" })]) {
        assert.equal((await asRole("anon", rpc, values)).rows[0].id, values[0]);
      }
      const client = newClient();
      try {
        await client.connect(); await client.query("set role anon");
        await client.query("set time zone 'Pacific/Honolulu'");
        await assert.rejects(client.query(rpc, booking({ arrival: day(-1), departure: day(1) })), expectedError("22023"));
      } finally { await client.end(); }
    });

    await t.test("an old committed request can be replayed after its arrival date without admitting new past requests", async () => {
      const old = booking({ arrival: day(-1), departure: day(1) });
      await db.query("insert into public.zuri_booking_requests(request_id,arrival,departure,guests,room,contact) values($1,$2,$3,$4,$5,lower(trim($6)))", old);
      assert.equal((await asRole("anon", rpc, old)).rows[0].id, old[0]);
      const changed = [...old]; changed[5] = "someone-else@example.com";
      await assert.rejects(asRole("anon", rpc, changed), expectedError("22023"));
      const fresh = [...old]; fresh[0] = randomUUID();
      await assert.rejects(asRole("anon", rpc, fresh), expectedError("22023"));
    });

    await t.test("RLS and security-definer search_path are configured in the actual database", async () => {
      assert.equal((await db.query("select relrowsecurity from pg_class where oid='public.zuri_booking_requests'::regclass")).rows[0].relrowsecurity, true);
      const fn = (await db.query("select prosecdef, proconfig from pg_proc where oid=$1::regprocedure", [functionName])).rows[0];
      assert.equal(fn.prosecdef, true);
      assert.ok(fn.proconfig.includes('search_path=""'));
      assert.equal((await db.query("select has_function_privilege($1,$2,'EXECUTE') as allowed", [outsiderRole, functionName])).rows[0].allowed, false);
      await assert.rejects(asRole(outsiderRole, rpc, booking()), expectedError("42501"));
    });

    for (const role of ["anon", "authenticated"]) {
      await t.test(`${role} has RPC-only access and cannot read or mutate contacts directly`, async () => {
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
          assert.equal((await db.query("select has_table_privilege($1,'public.zuri_booking_requests',$2) as allowed", [role, privilege])).rows[0].allowed, false);
        }
        for (const query of ["select * from public.zuri_booking_requests", "select contact from public.zuri_booking_requests",
          "update public.zuri_booking_requests set contact='attacker@example.com'", "delete from public.zuri_booking_requests",
          "truncate public.zuri_booking_requests"]) {
          await assert.rejects(asRole(role, query), expectedError("42501"));
        }
        await assert.rejects(asRole(role, "insert into public.zuri_booking_requests(request_id,arrival,departure,guests,room,contact) values($1,$2,$3,$4,$5,$6)", booking()), expectedError("42501"));
      });
    }

    await t.test("RLS still hides rows if table SELECT is accidentally granted", async () => {
      try {
        await db.query("grant select on public.zuri_booking_requests to anon, authenticated");
        for (const role of ["anon", "authenticated"]) assert.deepEqual((await asRole(role, "select * from public.zuri_booking_requests")).rows, []);
      } finally { await db.query("revoke select on public.zuri_booking_requests from anon, authenticated"); }
    });

    await t.test("migration replay preserves rows and removes table and column grants", async () => {
      const before = (await db.query("select row_to_json(r) as row from public.zuri_booking_requests r order by request_id")).rows;
      await db.query("grant all on public.zuri_booking_requests to public, anon, authenticated");
      await db.query("grant select(contact), update(contact) on public.zuri_booking_requests to public, anon, authenticated");
      await db.query(ZURI_BOOKING_SQL); await db.query(ZURI_BOOKING_SQL);
      assert.deepEqual((await db.query("select row_to_json(r) as row from public.zuri_booking_requests r order by request_id")).rows, before);
      for (const role of ["anon", "authenticated", outsiderRole]) {
        assert.equal((await db.query("select has_column_privilege($1,'public.zuri_booking_requests','contact','SELECT') as allowed", [role])).rows[0].allowed, false);
        assert.equal((await db.query("select has_column_privilege($1,'public.zuri_booking_requests','contact','UPDATE') as allowed", [role])).rows[0].allowed, false);
      }
      assert.equal((await asRole("anon", rpc, saved)).rows[0].id, saved[0]);
    });

    await t.test("concurrent migration recovery is serialized and preserves requests", async () => {
      const clients = [newClient(), newClient()];
      try {
        await Promise.all(clients.map(c => c.connect()));
        await Promise.all(clients.map(c => c.query(ZURI_BOOKING_SQL)));
      } finally { await Promise.all(clients.map(c => c.end())); }
      assert.equal((await asRole("anon", rpc, saved)).rows[0].id, saved[0]);
    });

    await t.test("a failed migration rolls back its ACL changes atomically", async () => {
      await db.query("grant select(contact) on public.zuri_booking_requests to anon");
      try {
        await assert.rejects(db.query(ZURI_BOOKING_SQL.replace(/commit;\s*$/, "select 1/0;\ncommit;")), expectedError("22012"));
        await db.query("rollback");
        assert.equal((await db.query("select has_column_privilege('anon','public.zuri_booking_requests','contact','SELECT') as allowed")).rows[0].allowed, true);
      } finally {
        await db.query("rollback");
        await db.query(ZURI_BOOKING_SQL);
      }
      assert.equal((await db.query("select has_column_privilege('anon','public.zuri_booking_requests','contact','SELECT') as allowed")).rows[0].allowed, false);
      assert.equal((await asRole("anon", rpc, saved)).rows[0].id, saved[0]);
    });
  } finally {
    if (db) await db.end();
    if (createdDatabase) {
      assert.match(databaseName, /^zuri_test_[0-9]+_[a-f0-9]+$/);
      await admin.query(`drop database "${databaseName}"`);
    }
    for (const role of createdRoles.reverse()) await admin.query(`drop role "${role}"`);
    await admin.end();
  }
});
