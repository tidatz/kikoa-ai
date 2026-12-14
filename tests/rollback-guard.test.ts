import test from "node:test";
import assert from "node:assert/strict";
import { executeGuardedRollback, type RollbackState } from "../server/infra/rollback-guard.ts";
import { assessTemplatePublishing, templateBindingLog } from "../server/infra/template-publishing.ts";
import { clock, runtimeFixture } from "./template-guard-fixtures.ts";

function harness() {
  const f = runtimeFixture(), initial = assessTemplatePublishing({ ...f.input, runtimeEvidence: f.evidence, now: clock });
  const state: RollbackState = { target: { id: "deployment-a", projectId: f.project.id, versionId: "version-a", environment: "production",
    status: "superseded", provider: "netlify", providerSiteId: "site-a", providerDeployId: "provider-a", verifiedAt: new Date(clock),
    logs: [templateBindingLog(initial.binding!)] }, version: { id: "version-a", projectId: f.project.id, files: f.files } };
  const calls = { promoted: 0, recorded: 0, authorized: 0, loaded: 0 };
  const deps: Parameters<typeof executeGuardedRollback>[0] = {
    load: async () => { calls.loaded++; return structuredClone(state); },
    authorize: async () => { calls.authorized++; },
    checkDatabase: async (projectId, files, expectedBinding) => {
      assert.equal(projectId, f.project.id);
      return assessTemplatePublishing({ ...f.input, files, expectedBinding, requireBinding: true, runtimeEvidence: f.evidence, now: clock });
    },
    promote: async () => { calls.promoted++; }, record: async () => { calls.recorded++; },
  };
  return { f, state, calls, deps };
}

test("rollback revalidates exact historical runtime/schema binding and current role before promotion", async () => {
  const h = harness(); assert.equal((await executeGuardedRollback(h.deps)).id, h.state.target.id);
  assert.equal(h.calls.loaded, 2); assert.equal(h.calls.authorized, 3); assert.equal(h.calls.promoted, 1); assert.equal(h.calls.recorded, 1);
});

test("historical checkpoint missing migrations, runtime drift or absent binding cannot promote externally", async () => {
  for (const change of [
    (h: ReturnType<typeof harness>) => { h.state.target.logs = []; },
    (h: ReturnType<typeof harness>) => { h.f.input.migrations.push({ ...h.f.input.migrations[0], name: "0002_later.sql" }); },
    (h: ReturnType<typeof harness>) => { h.f.evidence.binding.functionVersion++; },
    (h: ReturnType<typeof harness>) => { h.state.version!.projectId = "other"; },
    (h: ReturnType<typeof harness>) => { h.state.target.environment = "preview"; },
    (h: ReturnType<typeof harness>) => { h.state.target.providerDeployId = null; },
  ]) {
    const h = harness(); change(h);
    await assert.rejects(executeGuardedRollback(h.deps)); assert.equal(h.calls.promoted, 0); assert.equal(h.calls.recorded, 0);
  }
});

test("revoked write role or changed target immediately before rollback blocks the provider call", async () => {
  for (const denyAt of [1, 2]) {
    const h = harness(); h.deps.authorize = async () => { if (++h.calls.authorized === denyAt) throw new Error("Role revoked"); };
    await assert.rejects(executeGuardedRollback(h.deps), /revoked/); assert.equal(h.calls.promoted, 0);
  }
  const h = harness(), load = h.deps.load;
  h.deps.load = async () => { const state = await load(); if (h.calls.loaded > 1) state.target.providerDeployId = "changed"; return state; };
  await assert.rejects(executeGuardedRollback(h.deps), /target changed/); assert.equal(h.calls.promoted, 0);
});
