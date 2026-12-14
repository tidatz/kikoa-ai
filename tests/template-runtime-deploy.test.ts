import test from "node:test";
import assert from "node:assert/strict";
import { executeTemplateRuntimeDeployment, runtimeDeploymentConfirmation, type RuntimeDeployRequest, type RuntimeDeployState } from "../server/infra/template-runtime-deploy.ts";
import { templateRuntimeSource } from "../server/infra/template-runtime.ts";
import { evidenceFor, metadata, runtimeFixture } from "./template-guard-fixtures.ts";

function harness(environment: "production" | "development" = "production") {
  const f = runtimeFixture(environment);
  const request: RuntimeDeployRequest = { actorId: "owner", projectId: f.project.id, databaseId: f.database.id,
    versionId: "version-a", environment, confirm: true, confirmation: runtimeDeploymentConfirmation(environment) };
  const state: RuntimeDeployState = { project: f.project, specs: [], databases: f.databases, migrations: f.migrations,
    version: { id: request.versionId, projectId: f.project.id, files: f.files } };
  const calls = { locks: 0, authorizations: 0, loads: 0, uploads: 0, persisted: [] as any[], verifies: 0 };
  const deps: Parameters<typeof executeTemplateRuntimeDeployment>[1] = {
    withProjectLock: async action => { calls.locks++; return action(); },
    authorizeAdmin: async () => { calls.authorizations++; },
    loadState: async () => { calls.loads++; return structuredClone(state); },
    deploy: async plan => { calls.uploads++; assert.deepEqual(plan.source, templateRuntimeSource(f.files)); return metadata; },
    persist: async receipt => { calls.persisted.push(receipt); },
    verify: async receipt => { calls.verifies++; return { evidence: evidenceFor(receipt), error: null }; },
  };
  return { f, request, state, calls, deps };
}

test("explicit runtime deploy locks, reauthorizes, uploads exact checkpoint and records a bound receipt", async () => {
  for (const environment of ["development", "production"] as const) {
    const h = harness(environment), result = await executeTemplateRuntimeDeployment(h.request, h.deps);
    assert.equal(result.deployed, true); assert.equal(result.ready, true);
    assert.equal(h.calls.locks, 1); assert.equal(h.calls.authorizations, 3); assert.equal(h.calls.loads, 3);
    assert.equal(h.calls.uploads, 1); assert.equal(h.calls.persisted.length, 1); assert.equal(h.calls.verifies, 1);
    assert.equal(result.receipt.databaseId, h.f.database.id); assert.equal(result.receipt.projectRef, h.f.database.externalRef);
    assert.equal(result.receipt.environment, environment); assert.equal(result.receipt.actorId, h.request.actorId);
    assert.equal(result.receipt.sourceHash, templateRuntimeSource(h.f.files).sourceHash);
    assert.equal(result.receipt.functionVersion, metadata.version);
  }
});

test("missing confirmation, wrong target/checkpoint and invalid exact migration state perform no upload", async () => {
  for (const patch of [
    { confirm: false }, { confirmation: "Deploy payment backend to development" },
    { versionId: "another-version" }, { projectId: "other-project" }, { databaseId: "other-database" },
    { environment: "development" as const, confirmation: "Deploy payment backend to development" },
  ]) {
    const h = harness();
    await assert.rejects(executeTemplateRuntimeDeployment({ ...h.request, ...patch }, h.deps));
    assert.equal(h.calls.uploads, 0); assert.equal(h.calls.persisted.length, 0);
  }
  for (const change of [
    (state: RuntimeDeployState) => { state.migrations = []; },
    (state: RuntimeDeployState) => { state.migrations = state.migrations.map(row => ({ ...row, checksum: "0".repeat(64) })); },
    (state: RuntimeDeployState) => { state.databases = [...state.databases, { ...state.databases[1], id: "reused", projectId: "another-business" }]; },
    (state: RuntimeDeployState) => { state.version!.projectId = "another-project"; },
    (state: RuntimeDeployState) => { delete state.version!.files["supabase/functions/payline/handler.ts"]; },
  ]) {
    const h = harness(); change(h.state);
    await assert.rejects(executeTemplateRuntimeDeployment(h.request, h.deps));
    assert.equal(h.calls.uploads, 0); assert.equal(h.calls.persisted.length, 0);
  }
});

test("current administrator or feature revocation blocks upload at either authorization boundary", async () => {
  for (const denyAt of [1, 2]) {
    const h = harness();
    h.deps.authorizeAdmin = async () => { if (++h.calls.authorizations === denyAt) throw new Error("Access or database feature revoked"); };
    await assert.rejects(executeTemplateRuntimeDeployment(h.request, h.deps), /revoked/);
    assert.equal(h.calls.uploads, 0); assert.equal(h.calls.persisted.length, 0);
  }
});

test("checkpoint/source drift before upload is rejected; upstream failure and invalid metadata never create a receipt", async () => {
  const h = harness(), original = h.deps.loadState;
  h.deps.loadState = async () => {
    const state = await original();
    if (h.calls.loads > 1) state.version!.files["supabase/functions/payline/handler.ts"] += "\n// changed";
    return state;
  };
  await assert.rejects(executeTemplateRuntimeDeployment(h.request, h.deps), /changed/);
  assert.equal(h.calls.uploads, 0); assert.equal(h.calls.persisted.length, 0);
  for (const upload of [async () => { throw new Error("Upload failed"); }, async () => ({ ...metadata, status: "FAILED" }), async () => ({ ...metadata, verify_jwt: true })]) {
    const h = harness(); h.deps.deploy = upload;
    await assert.rejects(executeTemplateRuntimeDeployment(h.request, h.deps)); assert.equal(h.calls.persisted.length, 0);
  }
});

test("revoked access or changed schema after provider upload prevents an attestation from being persisted", async () => {
  const revoked = harness();
  revoked.deps.authorizeAdmin = async () => { if (++revoked.calls.authorizations === 3) throw new Error("Revoked during upload"); };
  await assert.rejects(executeTemplateRuntimeDeployment(revoked.request, revoked.deps), /Revoked/);
  assert.equal(revoked.calls.uploads, 1); assert.equal(revoked.calls.persisted.length, 0);
  const changed = harness(), deploy = changed.deps.deploy;
  changed.deps.deploy = async plan => {
    const metadata = await deploy(plan);
    changed.state.migrations = [...changed.state.migrations, { ...changed.state.migrations[0], name: "0002_later.sql" }];
    return metadata;
  };
  await assert.rejects(executeTemplateRuntimeDeployment(changed.request, changed.deps), /absent from this checkpoint/);
  assert.equal(changed.calls.uploads, 1); assert.equal(changed.calls.persisted.length, 0);
});

test("a successful upload with missing secret configuration is recorded honestly as deployed but not ready", async () => {
  const h = harness();
  h.deps.verify = async () => ({ evidence: null, error: "Required secret configuration is not ready." });
  const result = await executeTemplateRuntimeDeployment(h.request, h.deps);
  assert.equal(result.deployed, true); assert.equal(result.ready, false); assert.match(result.error!, /not ready/);
  assert.equal(h.calls.persisted.length, 1); assert.equal(result.checkedAt, null);
});

test("concurrent runtime requests run inside the injected project lock without overlapping uploads", async () => {
  const one = harness(), two = harness(); let tail = Promise.resolve(), active = 0, peak = 0;
  const lock = async <T>(action: () => Promise<T>) => {
    const prior = tail; let release!: () => void;
    tail = new Promise<void>(resolve => { release = resolve; });
    await prior; try { return await action(); } finally { release(); }
  };
  for (const h of [one, two]) {
    h.deps.withProjectLock = lock;
    h.deps.deploy = async () => { active++; peak = Math.max(peak, active); await Promise.resolve(); active--; return metadata; };
  }
  await Promise.all([executeTemplateRuntimeDeployment(one.request, one.deps), executeTemplateRuntimeDeployment(two.request, two.deps)]);
  assert.equal(peak, 1); assert.equal(one.calls.persisted.length, 1); assert.equal(two.calls.persisted.length, 1);
});
