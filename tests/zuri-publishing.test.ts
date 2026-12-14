import test from "node:test";
import assert from "node:assert/strict";
import { assessZuriPublishing, isZuriBookingProject, productionApprovalMatches, readZuriBinding, zuriBindingLog, zuriMigrationManifest } from "../server/infra/zuri-publishing.ts";
import { browserDbModule, selectVerifiedBrowserDatabase, type VerifiedBrowserDbRow } from "../server/infra/browser-db-config.ts";
import { isPublicProjectFile, publicProjectFiles } from "../server/infra/public-project-files.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";
import { ZURI_MIGRATION, zuriBookingFiles } from "../server/engine/zuri-booking.ts";

const project = { id: "project-a", settings: { starter: { id: "zuri", version: 1, backend: "booking-requests" } } };
const database = (environment: "development" | "production", ref: string): VerifiedBrowserDbRow => ({
  id: `db-${environment}`, projectId: project.id, provider: "supabase", environment, externalRef: ref,
  status: "active", apiUrl: `https://${ref}.supabase.co`, anonKey: "sb_publishable_abcdefghijklmnopqrstuvwxyz",
  verifiedAt: "2026-12-08T00:00:00.000Z",
});
const dev = database("development", "a".repeat(20));
const prod = database("production", "b".repeat(20));
const files = zuriBookingFiles();
const records = (id: string, source = files) => zuriMigrationManifest(source).map(migration => ({
  databaseId: id, name: migration.path.split("/").at(-1)!, checksum: migration.checksum, status: "applied",
}));
const assess = (overrides: Partial<Parameters<typeof assessZuriPublishing>[0]> = {}) => assessZuriPublishing({
  project, files, environment: "production", databases: [dev, prod], migrations: records(prod.id), ...overrides,
});

test("Zuri publishing accepts verified separate production database and exact applied checkpoint", () => {
  const result = assess();
  assert.equal(result.error, null);
  assert.equal(result.database?.databaseId, prod.id);
  assert.equal(result.database?.config.url, prod.apiUrl);
  assert.equal(result.binding?.environment, "production");
  assert.deepEqual(result.binding?.migrations, zuriMigrationManifest(files));
});

test("unrelated static sites keep their existing publishing path", () => {
  const result = assess({ project: { id: "plain" }, files: { "index.html": "<h1>A static site</h1>" }, databases: [], migrations: [], requireBinding: true });
  assert.equal(result.required, false);
  assert.equal(result.error, null);
});

test("server starter identity and original spec cannot be bypassed by deleting generated file markers", () => {
  assert.equal(isZuriBookingProject(project, {}), true);
  assert.match(assess({ files: { "index.html": "<h1>Only a mock</h1>" } }).error!, /missing required booking files/);
  const specs = [{ brief: { entryTemplate: "zuri" }, architecture: { database: { required: true } } }];
  assert.equal(isZuriBookingProject({ id: project.id }, {}, specs), true);
  assert.equal(isZuriBookingProject({ id: project.id }, files), true);
  assert.equal(isZuriBookingProject({ id: "unrelated" }, { "index.html": "Simple site" }), false);
});

test("each required backend file must be present in a Zuri checkpoint", () => {
  for (const path of ["booking.js", "index.html", ZURI_MIGRATION]) {
    const modified = { ...files }; delete modified[path];
    assert.match(assess({ files: modified }).error!, /missing required booking files/);
  }
});

test("an applied migration in another database or environment cannot authorize production", () => {
  assert.match(assess({ migrations: records(dev.id) }).error!, /Apply the exact checkpoint migration/);
  assert.match(assess({ migrations: records("someone-elses-db") }).error!, /Apply the exact checkpoint migration/);
  assert.match(assess({ databases: [{ ...prod, projectId: "other-project" }] }).error!, /Connect and verify/);
  assert.match(assess({ databases: [dev] }).error!, /Connect and verify/);
});

test("every SQL migration in the checkpoint must be applied, unchanged, on the selected DB", () => {
  const modified = { ...files, "supabase/migrations/0002_booking_index.sql": "create index zuri_created on public.zuri_booking_requests(created_at);" };
  assert.match(assess({ files: modified }).error!, /0002_booking_index.sql/);
  assert.equal(assess({ files: modified, migrations: records(prod.id, modified) }).error, null);
  assert.match(assess({ files: { ...files, [ZURI_MIGRATION]: files[ZURI_MIGRATION] + "\n-- changed" } }).error!, /Apply the exact/);
  for (const status of ["failed", "pending"]) assert.match(assess({ migrations: records(prod.id).map(row => ({ ...row, status })) }).error!, /Apply the exact/);
});

test("an extra applied database migration blocks an older checkpoint before and after approval", () => {
  const checked = assess();
  assert.ok(checked.binding);
  const laterFiles = { ...files, "supabase/migrations/0002_changed_booking.sql": "alter table public.zuri_booking_requests add column internal_note text;" };
  const laterSchema = records(prod.id, laterFiles);
  for (const expectedBinding of [undefined, checked.binding]) {
    const result = assess({ migrations: laterSchema, expectedBinding });
    assert.ok(result.error, "A checkpoint must not silently target a later database schema");
    assert.equal(result.database, null);
    assert.equal(result.binding, null);
  }
  // A schema change in another database does not alter this deployment's schema identity.
  assert.equal(assess({ migrations: [...records(prod.id), ...records(dev.id, laterFiles)] }).error, null);
});

test("duplicate migration filenames in different directories fail closed", () => {
  const duplicate = { ...files, "supabase/migrations/nested/0001_zuri_booking_requests.sql": "select 1;" };
  assert.match(assess({ files: duplicate, migrations: records(prod.id, duplicate) }).error!, /names must be unique/);
});

test("preview and production both reject the same underlying Supabase project", () => {
  const same = { ...prod, externalRef: dev.externalRef, apiUrl: dev.apiUrl };
  assert.equal(selectVerifiedBrowserDatabase([dev, same], "development"), null);
  assert.equal(selectVerifiedBrowserDatabase([dev, same], "production"), null);
  assert.match(assess({ databases: [dev, same] }).error!, /must not share/);
});

test("different KIKOA projects cannot share the selected booking database in either environment", () => {
  for (const environment of ["development", "production"] as const) {
    const selected = environment === "development" ? dev : prod;
    for (const otherEnvironment of ["development", "production"] as const) {
      const reused = { ...selected, id: "another-project-db", projectId: "other-project", environment: otherEnvironment };
      const result = assess({ environment, databases: [dev, prod, reused], migrations: records(selected.id) });
      assert.ok(result.error, `Reject ${environment} reuse by another project's ${otherEnvironment} environment`);
      assert.equal(result.database, null);
      assert.equal(result.binding, null);
    }
  }
  const unrelated = { ...prod, id: "unrelated-db", projectId: "other-project", externalRef: "c".repeat(20), apiUrl: `https://${"c".repeat(20)}.supabase.co` };
  assert.equal(assess({ databases: [dev, prod, unrelated] }).error, null);
});

test("browser selection requires verified DB identity and rejects ambiguous or forged configuration", () => {
  for (const replacement of [
    { verifiedAt: null }, { verifiedAt: "not-a-date" }, { status: "provisioning" },
    { apiUrl: dev.apiUrl }, { externalRef: null }, { provider: "other" }, { anonKey: "sb_secret_never_public" },
  ]) assert.equal(selectVerifiedBrowserDatabase([{ ...prod, ...replacement }], "production"), null);
  assert.equal(selectVerifiedBrowserDatabase([prod, { ...prod, id: "second" }], "production"), null);
  const wrongKey = `e30.${Buffer.from(JSON.stringify({ role: "anon", ref: dev.externalRef })).toString("base64url")}.signature`;
  assert.equal(selectVerifiedBrowserDatabase([{ ...prod, anonKey: wrongKey }], "production"), null);
});

test("database/checksum binding survives serialization and rejects changes after checks", () => {
  const result = assess();
  assert.ok(result.binding);
  const binding = readZuriBinding(["ordinary deployment message", zuriBindingLog(result.binding)]);
  assert.deepEqual(binding, result.binding);
  assert.equal(assess({ expectedBinding: binding, requireBinding: true }).error, null);
  assert.match(assess({ requireBinding: true }).error!, /not recorded/);
  const changed = { ...prod, id: "reconnected-db", externalRef: "c".repeat(20), apiUrl: `https://${"c".repeat(20)}.supabase.co` };
  assert.match(assess({ databases: [dev, changed], migrations: records(changed.id), expectedBinding: binding }).error!, /changed after deployment checks/);
  const newFiles = { ...files, "supabase/migrations/0002_next.sql": "select 1;" };
  assert.match(assess({ files: newFiles, migrations: records(prod.id, newFiles), expectedBinding: binding }).error!, /changed after deployment checks/);
  assert.equal(readZuriBinding(["KIKOA_ZURI_DATABASE_BINDING {bad}"]), null);
  assert.equal(readZuriBinding(["KIKOA_ZURI_DATABASE_BINDING {}"]), null);
});

test("unready development preview returns a disabled browser config, never production credentials", () => {
  const result = assess({ environment: "development", databases: [prod] });
  assert.equal(result.database, null);
  assert.match(browserDbModule(result.database?.config ?? null), /SUPABASE_URL = null/);
  const ready = assess({ environment: "development", migrations: records(dev.id) });
  assert.equal(ready.database?.config.url, dev.apiUrl);
});

test("production approval must match user, project, kind, payload and unexpired single-use status", () => {
  const now = new Date("2026-12-08T00:00:00Z").getTime();
  const deployment = { userId: "owner", projectId: project.id };
  const approval = { ...deployment, status: "approved", kind: "production_deploy", payloadHash: "expected", expiresAt: new Date(now + 1000) };
  assert.equal(productionApprovalMatches(approval, deployment, "expected", now), true);
  for (const replacement of [
    { status: "pending" }, { status: "consumed" }, { status: "rejected" }, { userId: "another-user" },
    { projectId: "another-project" }, { kind: "paid_service" }, { payloadHash: "changed" }, { expiresAt: new Date(now) },
    { expiresAt: "not-a-date" },
  ]) assert.equal(productionApprovalMatches({ ...approval, ...replacement }, deployment, "expected", now), false);
  assert.equal(productionApprovalMatches(null, deployment, "expected", now), false);
});

test("static artifacts include browser files and exclude database source, secrets and internal files", () => {
  const source = { ...files, "kikoa.config.js": browserDbModule(null), ".env": "TOKEN=secret", "server/secrets.js": "private",
    "assets/.secret.json": "private", "supabase/readme.txt": "database internals", "data.sql": "private SQL", "package.json": "{}" };
  const artifact = publicProjectFiles(source);
  assert.equal(artifact["index.html"], files["index.html"]);
  assert.equal(artifact["booking.js"], files["booking.js"]);
  assert.ok(artifact["kikoa.config.js"]);
  for (const path of [ZURI_MIGRATION, ".env", "server/secrets.js", "assets/.secret.json", "supabase/readme.txt", "data.sql", "package.json"]) {
    assert.equal(isPublicProjectFile(path), false, path);
    assert.equal(Object.hasOwn(artifact, path), false, path);
  }
});

test("KIKOA HTTP serving refuses SQL/dotfile/source downloads and keeps exact sandbox policy", async () => {
  const source = { ...files, ".env": "secret", "server/private.js": "private", "404.html": "Not found", "kikoa.config.js": browserDbModule(null) };
  const opts = { sandboxed: true, cache: "no-store" };
  for (const path of [ZURI_MIGRATION, ".env", "%2eenv", "server/private.js", "../index.html", "a/%2e%2e/index.html"]) {
    const response = serveProjectFiles(source, path, opts);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(await response.text(), /secret|private|create table/);
  }
  const response = serveProjectFiles(source, "", opts);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-security-policy"), "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-popups-to-escape-sandbox");
  assert.match(await response.text(), /Object.defineProperty\(window/);
  const module = serveProjectFiles(source, "kikoa.config.ts", opts);
  assert.match(module.headers.get("content-type")!, /text\/javascript/);
  assert.equal(module.headers.get("access-control-allow-origin"), "*");
  assert.equal(serveProjectFiles(source, "%xx", opts).status, 400);
});
