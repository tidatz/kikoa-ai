import test from "node:test";
import assert from "node:assert/strict";
import { executeTemplateRuntimeDeployment, prepareRuntimeDeployment, runtimeDeploymentConfirmation, runtimeDeploymentRequestForJob,
  type RuntimeDeployRequest, type RuntimeDeployState } from "../server/infra/template-runtime-deploy.ts";
import { evidenceFor, metadata, runtimeFixture } from "./template-guard-fixtures.ts";

function queued() {
  const f = runtimeFixture();
  const request: RuntimeDeployRequest = { actorId: "owner", projectId: f.project.id, databaseId: f.database.id,
    versionId: "version-a", environment: "production", confirm: true, confirmation: runtimeDeploymentConfirmation("production") };
  const state: RuntimeDeployState = { project: f.project, specs: [], databases: f.databases, migrations: f.migrations,
    version: { id: request.versionId, projectId: f.project.id, files: f.files } };
  const confirmed = { ...request, confirmedFingerprint: prepareRuntimeDeployment(request, state).fingerprint };
  const job = { kind: "template_runtime_deploy", userId: request.actorId, projectId: request.projectId, input: confirmed };
  let uploads = 0, saves = 0;
  const deps: Parameters<typeof executeTemplateRuntimeDeployment>[1] = {
    withProjectLock: async action => action(), authorizeAdmin: async () => {}, loadState: async () => structuredClone(state),
    deploy: async () => { uploads++; return metadata; }, persist: async () => { saves++; },
    verify: async receipt => ({ evidence: evidenceFor(receipt), error: null }),
  };
  return { state, confirmed, job, deps, counters: () => ({ uploads, saves }) };
}

test("runtime background job executes only the server-confirmed user/project/checkpoint fingerprint", async () => {
  const h = queued();
  const request = runtimeDeploymentRequestForJob(h.job);
  assert.deepEqual(request, h.confirmed);
  const result = await executeTemplateRuntimeDeployment(request, h.deps);
  assert.equal(result.deployed, true); assert.equal(result.ready, true);
  assert.deepEqual(h.counters(), { uploads: 1, saves: 1 });
});

test("foreign user/project, wrong job kind, missing confirmation or unbound queue payload fails before upload", async () => {
  for (const change of [
    { userId: "another-user" }, { projectId: "another-project" }, { projectId: null }, { kind: "db_migrate" },
  ]) {
    const h = queued(); assert.throws(() => runtimeDeploymentRequestForJob({ ...h.job, ...change }));
    assert.deepEqual(h.counters(), { uploads: 0, saves: 0 });
  }
  for (const change of [{ actorId: "another-user" }, { projectId: "another-project" }, { confirm: false },
    { environment: "development" }, { confirmedFingerprint: undefined }, { confirmedFingerprint: "untrusted" }]) {
    const h = queued(); assert.throws(() => runtimeDeploymentRequestForJob({ ...h.job, input: { ...h.confirmed, ...change } }));
    assert.deepEqual(h.counters(), { uploads: 0, saves: 0 });
  }
});

test("state changed after enqueue cannot silently become the background job's new confirmed target", async () => {
  for (const mutate of [
    (state: RuntimeDeployState) => { state.version!.files["supabase/functions/payline/handler.ts"] += "\n// edited after enqueue"; },
    (state: RuntimeDeployState) => { state.version!.files["index.html"] += "\n<p>Edited after enqueue</p>"; },
    (state: RuntimeDeployState) => { state.databases = state.databases.map(row => row.environment === "production"
      ? { ...row, externalRef: "c".repeat(20), apiUrl: `https://${"c".repeat(20)}.supabase.co` } : row); },
  ]) {
    const h = queued(), request = runtimeDeploymentRequestForJob(h.job); mutate(h.state);
    await assert.rejects(executeTemplateRuntimeDeployment(request, h.deps), /changed after confirmation/);
    assert.deepEqual(h.counters(), { uploads: 0, saves: 0 });
  }
});
