import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertMigrationTarget, executeGuardedMigrations, migrationApprovalHash, migrationApprovalMatches, migrationApprovalPayload,
  migrationFiles, prepareMigrationPlan, type MigrationApproval, type MigrationJob, type MigrationState } from "../server/infra/migration-guard.ts";
import type { VerifiedBrowserDbRow } from "../server/infra/browser-db-config.ts";

const first = "supabase/migrations/0001_records.sql";
const second = "supabase/migrations/0002_cleanup.sql";
const additive = "create table public.records(id integer primary key);";
const destructive = "delete from public.records;";
const database: VerifiedBrowserDbRow = {
  id: "db-dev", projectId: "project-a", environment: "development", provider: "supabase", status: "active",
  externalRef: "a".repeat(20), apiUrl: `https://${"a".repeat(20)}.supabase.co`,
  anonKey: "sb_publishable_abcdefghijklmnopqrstuvwxyz", verifiedAt: "2026-12-08T00:00:00.000Z",
};
const job: MigrationJob = { databaseId: database.id, projectId: database.projectId, userId: "owner" };

function fixture(withDestructive = false) {
  const state: MigrationState = { database: { ...database }, databases: [{ ...database }], files: { [first]: additive, ...(withDestructive ? { [second]: destructive } : {}) }, applied: [], dedicatedProject: true };
  const calls = { authorized: 0, loaded: 0, consumed: 0, pending: [] as string[], executed: [] as string[], applied: [] as string[], failed: [] as string[] };
  let authorized = true, approvalAvailable = true;
  const deps: Parameters<typeof executeGuardedMigrations>[1] = {
    authorizeAdmin: async () => { calls.authorized++; if (!authorized) throw new Error("Current project admin permission required"); },
    loadState: async () => { calls.loaded++; return { ...state, approval: state.approval ? { ...state.approval } : null }; },
    validateTarget: async payload => assertMigrationTarget(payload, state.databases),
    consumeApproval: async () => { calls.consumed++; if (!approvalAvailable) return false; approvalAvailable = false; return true; },
    pending: async migration => { calls.pending.push(migration.name); },
    stage: async () => {},
    execute: async migration => { calls.executed.push(migration.sql); },
    applied: async migration => { calls.applied.push(migration.name); },
    failed: async migration => { calls.failed.push(migration.name); },
  };
  function approve(): MigrationJob {
    const payload = migrationApprovalPayload(job.userId, state.database!, migrationFiles(state.files), state.dedicatedProject);
    state.approval = { id: "approval", userId: job.userId, projectId: job.projectId, kind: "destructive_migration", status: "approved",
      expiresAt: new Date(Date.now() + 60_000), payload, payloadHash: migrationApprovalHash(payload) };
    return { ...job, approvalId: "approval" };
  }
  return { state, calls, deps, approve, revoke: () => { authorized = false; }, consumeBeforeRun: () => { approvalAvailable = false; } };
}

test("migration worker reauthorizes current admin before reading or applying queued work", async () => {
  const f = fixture(); f.revoke();
  await assert.rejects(executeGuardedMigrations(job, f.deps), /admin permission required/);
  assert.equal(f.calls.loaded, 0);
  assert.deepEqual(f.calls.executed, []);
});

test("migration jobs cannot target another project's database or a different database id", async () => {
  for (const changed of [{ projectId: "other-project" }, { databaseId: "other-db" }, { projectId: null }]) {
    const f = fixture();
    await assert.rejects(executeGuardedMigrations({ ...job, ...changed }, f.deps), /project|database/i);
    assert.deepEqual(f.calls.executed, []);
  }
});

test("verified destination must be exclusive to one project and environment", async () => {
  for (const extra of [
    { ...database, id: "db-prod", environment: "production" },
    { ...database, id: "foreign", projectId: "another-project" },
    { ...database, id: "foreign-prod", projectId: "another-project", environment: "production" },
  ]) {
    const f = fixture(); f.state.databases = [database, extra];
    await assert.rejects(executeGuardedMigrations(job, f.deps), /dedicated/);
    assert.deepEqual(f.calls.executed, []);
  }
  const f = fixture(); f.state.databases = [{ ...database, verifiedAt: null }];
  await assert.rejects(executeGuardedMigrations(job, f.deps), /verified/);
  assert.deepEqual(f.calls.executed, []);
});

test("unrelated app migrations preserve intentional cross-project database sharing", async () => {
  const f = fixture();
  f.state.dedicatedProject = false;
  f.state.databases = [database, { ...database, id: "another-app-db", projectId: "another-project", environment: "production" }];
  assert.deepEqual(await executeGuardedMigrations(job, f.deps), { applied: ["0001_records.sql"] });
  assert.deepEqual(f.calls.executed, [additive]);
});

test("applied SQL edits and missing history fail before any later SQL is applied", async () => {
  for (const change of ["edited", "missing"]) {
    const f = fixture(true);
    f.state.applied = migrationFiles(f.state.files).slice(0, 1).map(migration => ({ databaseId: database.id, name: migration.name, checksum: migration.checksum, status: "applied" }));
    if (change === "edited") f.state.files[first] += "\n-- changed";
    else delete f.state.files[first];
    await assert.rejects(executeGuardedMigrations(job, f.deps), /Applied migration.*(changed|missing)/);
    assert.deepEqual(f.calls.executed, []);
    assert.deepEqual(f.calls.pending, []);
  }
});

test("complete migration history makes repeated already-applied work a no-op", async () => {
  const f = fixture();
  f.state.applied = migrationFiles(f.state.files).map(migration => ({ databaseId: database.id, name: migration.name, checksum: migration.checksum, status: "applied" }));
  assert.deepEqual(await executeGuardedMigrations(job, f.deps), { applied: [] });
  assert.deepEqual(f.calls.executed, []);
  assert.equal(f.calls.consumed, 0);
});

test("a destructive file blocks the entire batch until approval, including preceding additive files", async () => {
  const f = fixture(true);
  const result = await executeGuardedMigrations(job, f.deps);
  assert.equal("ok" in result && result.ok, false);
  assert.deepEqual(f.calls.pending, ["0002_cleanup.sql"]);
  assert.deepEqual(f.calls.executed, []);
  assert.equal(f.calls.consumed, 0);
});

test("destructive approval binds DB/ref/env/user/project and every ordered SQL path/name/checksum", () => {
  const f = fixture(true); f.approve();
  const plan = prepareMigrationPlan(job, f.state);
  assert.deepEqual(plan.payload, {
    databaseId: database.id, databaseRef: database.externalRef, dedicatedProject: true, environment: database.environment,
    migrations: migrationFiles(f.state.files).map(({ checksum, name, path }) => ({ checksum, name, path })),
    projectId: job.projectId, userId: job.userId,
  });
  assert.equal(migrationApprovalHash(plan.payload), createHash("sha256").update(JSON.stringify(plan.payload)).digest("hex"));
  // JSONB can reorder object keys; it must not invalidate an otherwise unchanged approval.
  const reordered = { ...f.state.approval!, payload: Object.fromEntries(Object.entries(plan.payload).reverse()) };
  assert.equal(migrationApprovalMatches(reordered, plan.payload), true);
});

test("wrong user/project/kind/status/hash/expiry/payload approvals execute no SQL", async () => {
  const replacements: Partial<MigrationApproval>[] = [
    { userId: "other" }, { projectId: "other-project" }, { kind: "production_deploy" }, { status: "pending" },
    { status: "consumed" }, { status: "rejected" }, { payloadHash: "changed" }, { expiresAt: new Date(0) },
    { expiresAt: "invalid" }, { payload: { databaseId: "different" } },
  ];
  for (const change of replacements) {
    const f = fixture(true); const approvedJob = f.approve();
    f.state.approval = { ...f.state.approval!, ...change };
    await assert.rejects(executeGuardedMigrations(approvedJob, f.deps), /approval is expired|no longer matches/);
    assert.deepEqual(f.calls.executed, []);
    assert.equal(f.calls.consumed, 0);
  }
});

test("any SQL addition, removal, rename or edit after approval requires a new approval", async () => {
  for (const change of ["edit-destructive", "edit-additive", "add", "remove", "rename"]) {
    const f = fixture(true); const approvedJob = f.approve();
    if (change === "edit-destructive") f.state.files[second] = "truncate table public.records;";
    if (change === "edit-additive") f.state.files[first] += "\n-- changed additive file";
    if (change === "add") f.state.files["supabase/migrations/0003_extra.sql"] = "select 1;";
    if (change === "remove") delete f.state.files[first];
    if (change === "rename") { f.state.files["supabase/migrations/reviewed/0001_records.sql"] = f.state.files[first]; delete f.state.files[first]; }
    await assert.rejects(executeGuardedMigrations(approvedJob, f.deps), /no longer matches/);
    assert.deepEqual(f.calls.executed, []);
    assert.equal(f.calls.consumed, 0);
  }
});

test("concurrent workers can execute destructive SQL only after one atomic approval consumption", async () => {
  const f = fixture(true); const approvedJob = f.approve();
  const results = await Promise.allSettled([executeGuardedMigrations(approvedJob, f.deps), executeGuardedMigrations(approvedJob, f.deps)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  assert.deepEqual(f.calls.executed, [additive, destructive]);
  assert.deepEqual(f.calls.applied, ["0001_records.sql", "0002_cleanup.sql"]);
});

test("approval consumption failure stops all provider writes", async () => {
  const f = fixture(true); const approvedJob = f.approve(); f.consumeBeforeRun();
  await assert.rejects(executeGuardedMigrations(approvedJob, f.deps), /already used/);
  assert.deepEqual(f.calls.executed, []);
});

test("permission revocation during a multi-file job stops the next provider write", async () => {
  const f = fixture(); f.state.files[second] = "create index records_id on public.records(id);";
  f.deps.applied = async migration => { f.calls.applied.push(migration.name); f.revoke(); };
  await assert.rejects(executeGuardedMigrations(job, f.deps), /admin permission required/);
  assert.deepEqual(f.calls.executed, [additive]);
});

test("destination change after preflight is caught immediately before provider writes", async () => {
  const f = fixture(); const load = f.deps.loadState;
  f.deps.loadState = async () => {
    const snapshot = await load();
    f.state.databases = [{ ...database, externalRef: "b".repeat(20), apiUrl: `https://${"b".repeat(20)}.supabase.co` }];
    return snapshot;
  };
  await assert.rejects(executeGuardedMigrations(job, f.deps), /database changed/);
  assert.deepEqual(f.calls.executed, []);
});

test("execution uses the approved SQL snapshot if editable files change during a batch", async () => {
  const f = fixture(true); const approvedJob = f.approve();
  f.deps.execute = async migration => { f.calls.executed.push(migration.sql); f.state.files[second] = "drop schema public cascade;"; };
  const result = await executeGuardedMigrations(approvedJob, f.deps);
  assert.deepEqual(result, { applied: ["0001_records.sql", "0002_cleanup.sql"] });
  assert.deepEqual(f.calls.executed, [additive, destructive]);
});

test("provider failure is recorded and prevents later migration execution", async () => {
  const f = fixture(); f.state.files[second] = "select 2;";
  f.deps.execute = async migration => { f.calls.executed.push(migration.sql); throw new Error("local fixture failure"); };
  const result = await executeGuardedMigrations(job, f.deps);
  assert.match("error" in result ? result.error : "", /local fixture failure/);
  assert.deepEqual(f.calls.executed, [additive]);
  assert.deepEqual(f.calls.failed, ["0001_records.sql"]);
  assert.deepEqual(f.calls.applied, []);
});
