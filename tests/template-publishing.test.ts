import test from "node:test";
import assert from "node:assert/strict";
import { TEMPLATE_CONTRACTS, projectTemplateContracts } from "../server/engine/template-contracts.ts";
import { assessTemplateDatabase, assessTemplatePublishing, readTemplateBinding, templateBindingLog, templateMigrationManifest } from "../server/infra/template-publishing.ts";
import { publicProjectFiles } from "../server/infra/public-project-files.ts";
import { fixture, runtimeFixture, clock } from "./template-guard-fixtures.ts";

test("all seven generated full-stack templates satisfy their exact database contract", () => {
  for (const contract of Object.values(TEMPLATE_CONTRACTS)) {
    for (const environment of ["development", "production"] as const) {
      const f = fixture(contract.id, environment);
      const result = assessTemplateDatabase(f.input);
      assert.equal(result.error, null, `${contract.id}/${environment}`);
      assert.equal(result.database?.databaseId, f.database.id);
      assert.equal(result.database?.config.url, f.database.apiUrl);
      assert.deepEqual(result.binding?.migrations, templateMigrationManifest(f.files));
      assert.deepEqual(readTemplateBinding([templateBindingLog(result.binding!)]), result.binding);
      assert.equal(templateBindingLog(result.binding!).startsWith(contract.id === "zuri" ? "KIKOA_ZURI_DATABASE_BINDING " : "KIKOA_TEMPLATE_DATABASE_BINDING "), true);
    }
  }
});

test("server identity and original specs preserve every template's contract when backend files are removed", () => {
  for (const contract of Object.values(TEMPLATE_CONTRACTS)) {
    const f = fixture(contract.id);
    assert.deepEqual(projectTemplateContracts(f.project, {}).map(value => value.id), [contract.id]);
    assert.deepEqual(projectTemplateContracts({ id: f.project.id }, {}, [{ brief: { entryTemplate: contract.id }, architecture: { database: { required: true } } }]).map(value => value.id), [contract.id]);
    for (const path of contract.requiredFiles) {
      const files = { ...f.files }; delete files[path];
      assert.ok(assessTemplateDatabase({ ...f.input, files }).error, `${contract.id}: ${path}`);
    }
    assert.equal(assessTemplateDatabase({ ...f.input, files: {} }).database, null);
  }
});

test("all six require separate dedicated verified databases and immutable complete migration history", () => {
  for (const contract of Object.values(TEMPLATE_CONTRACTS)) {
    for (const environment of ["development", "production"] as const) {
      const f = fixture(contract.id, environment);
      const cases = [
        { migrations: [] },
        { migrations: f.migrations.map(row => ({ ...row, databaseId: "other" })) },
        { migrations: f.migrations.map(row => ({ ...row, checksum: "0".repeat(64) })) },
        { migrations: [...f.migrations, { ...f.migrations[0], name: "0002_absent.sql" }] },
        { databases: f.databases.map(row => ({ ...row, verifiedAt: null })) },
        { databases: [...f.databases, { ...f.database, id: "other", projectId: "another-business" }] },
        { databases: f.databases.map(row => ({ ...row, externalRef: f.database.externalRef, apiUrl: f.database.apiUrl })) },
      ];
      for (const change of cases) {
        const result = assessTemplateDatabase({ ...f.input, ...change });
        assert.ok(result.error, contract.id + "/" + environment);
        assert.equal(result.database, null);
      }
    }
  }
});

test("starter provenance and a complete migration cannot hide an added payment backend", () => {
  const f = fixture("stockroom");
  const payline = fixture("payline");
  const specs = [{ brief: { entryTemplate: "stockroom" }, architecture: { database: { required: true } } }];
  const variants = [
    { ...f.files, ...payline.files },
    { ...f.files, "extra-client.js": "fetch('/rest/v1/rpc/payline_invoice')" },
    { ...f.files, "supabase/functions/payline/index.ts": "Deno.serve(() => new Response('ok'))" },
  ];
  for (const files of variants) {
    const migrations = templateMigrationManifest(files).map(entry => ({ databaseId: f.database.id,
      name: entry.path.split("/").at(-1)!, checksum: entry.checksum, status: "applied" }));
    for (const project of [f.project, { id: f.project.id }]) {
      assert.deepEqual(projectTemplateContracts(project, files, specs).map(contract => contract.id).sort(), ["payline", "stockroom"]);
      const result = assessTemplatePublishing({ ...f.input, project, specs, files, migrations });
      assert.match(result.error!, /conflicting starter backend contracts/);
      assert.equal(result.database, null);
    }
    assert.deepEqual(projectTemplateContracts({ id: f.project.id }, files).map(contract => contract.id).sort(), ["payline", "stockroom"]);
  }
  assert.deepEqual(projectTemplateContracts(f.project, f.files, specs).map(contract => contract.id), ["stockroom"]);
});

test("Payline requires fresh exact runtime evidence in both environments; database setup can precede deployment", () => {
  for (const environment of ["development", "production"] as const) {
    const f = runtimeFixture(environment);
    assert.equal(assessTemplateDatabase(f.input).error, null);
    assert.equal(assessTemplatePublishing(f.input).code, "runtime_unverified");
    const result = assessTemplatePublishing({ ...f.input, runtimeEvidence: f.evidence, now: clock });
    assert.equal(result.error, null);
    assert.deepEqual(result.binding?.runtime, f.evidence.binding);
    assert.equal(assessTemplatePublishing({ ...f.input, runtimeEvidence: f.evidence, now: clock, expectedBinding: result.binding, requireBinding: true }).error, null);
    for (const evidence of [
      { ...f.evidence, databaseId: "other" }, { ...f.evidence, projectRef: "c".repeat(20) },
      { ...f.evidence, environment: environment === "development" ? "production" : "development" },
      { ...f.evidence, checkedAt: new Date(clock - 60_001).toISOString() },
      { ...f.evidence, checkedAt: new Date(clock + 5001).toISOString() },
      { ...f.evidence, binding: { ...f.evidence.binding, sourceHash: "0".repeat(64) } },
      { ...f.evidence, binding: { ...f.evidence.binding, configHash: "0".repeat(64) } },
    ]) assert.equal(assessTemplatePublishing({ ...f.input, runtimeEvidence: evidence as typeof f.evidence, now: clock }).database, null);
    const changedRuntime = { ...f.evidence, binding: { ...f.evidence.binding, functionVersion: 8, bundleSha256: "e".repeat(64) } };
    assert.ok(assessTemplatePublishing({ ...f.input, runtimeEvidence: changedRuntime, expectedBinding: result.binding, now: clock }).error);
  }
});

test("template runtime sources and migrations never enter the public static artifact", () => {
  const f = fixture();
  const artifact = publicProjectFiles(f.files);
  assert.ok(artifact["index.html"]); assert.ok(artifact["app.js"]); assert.ok(artifact["template-core.js"]);
  for (const path of Object.keys(f.files).filter(path => path.startsWith("supabase/"))) assert.equal(Object.hasOwn(artifact, path), false, path);
  const unrelated = assessTemplatePublishing({ ...f.input, project: { id: "plain" }, files: { "index.html": "Plain website" }, databases: [], migrations: [] });
  assert.equal(unrelated.required, false);
});
