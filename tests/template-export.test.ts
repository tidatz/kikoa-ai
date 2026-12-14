import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { templateBootstrapCodes, templateExportFiles, templateFileContent, preserveTemplateBootstrap } from "../server/engine/template-export.ts";
import { applyOps } from "../server/engine/files.ts";
import { templateStaffSql } from "../server/engine/templates/shared.ts";
import { templateMigrationManifest } from "../server/infra/template-publishing.ts";
import { runStaticChecks } from "../server/engine/qa.ts";
import { starterBlueprint } from "../server/engine/starter-blueprint.ts";
import { ENTRY_TEMPLATES } from "../src/lib/entry-templates.ts";

const security = (files: Record<string, string>) => runStaticChecks(files, { profile: "static-web" }).find(check => check.id === "security")!;
const statements = (sql: string) => sql.replace(/^\s*--[^\r\n]*(?:\r?\n|$)/gm, "");

test("GitHub source exports remove every bootstrap code copy without changing private checkpoint checksums", () => {
  const migration = templateStaffSql("owner@example.com");
  const file = "supabase/migrations/0001_example.sql";
  const code = templateBootstrapCodes({ [file]: migration })[0];
  assert.match(code, /^[a-f0-9]{48}$/);
  const files = {
    [file]: migration,
    "index.html": `<p>${code}</p><p>${code.toUpperCase()}</p>`,
    "app.js": `const code='${code}'; // copied ${code}`,
    "src/App.tsx": `export const secret='${code}';`,
    "supabase/functions/example/index.ts": `const copied='${code}';`,
    "notes.txt": `The setup value was copied here: ${code}`,
  };
  const before = structuredClone(files), manifest = templateMigrationManifest(files);
  const exported = templateExportFiles(files);
  assert.notEqual(exported, files); assert.deepEqual(files, before);
  assert.deepEqual(templateMigrationManifest(files), manifest);
  assert.equal(manifest[0].checksum, createHash("sha256").update(migration).digest("hex"));
  assert.deepEqual(Object.keys(exported).sort(), Object.keys(files).sort());
  for (const content of Object.values(exported)) assert.doesNotMatch(content, new RegExp(code, "i"));
  assert.doesNotMatch(exported[file], /PRIVATE OWNER SETUP CODE:/);
  assert.equal(statements(exported[file]), statements(migration), "database statements and stored one-time token hash must not change");
  assert.deepEqual(templateExportFiles(exported), exported, "export is idempotent");
});

test("all full-stack template source exports retain SQL and server files while omitting bootstrap credentials", () => {
  for (const template of ENTRY_TEMPLATES) {
    const original = starterBlueprint(template, ["database"], "owner@example.com").files;
    const before = templateMigrationManifest(original), codes = templateBootstrapCodes(original);
    const exported = templateExportFiles(original);
    for (const code of codes) assert.ok(Object.values(exported).every(content => !content.toLowerCase().includes(code)), template.id);
    assert.deepEqual(Object.keys(exported), Object.keys(original));
    assert.deepEqual(templateMigrationManifest(original), before);
    for (const entry of before) assert.equal(statements(exported[entry.path]), statements(original[entry.path]), template.id);
  }
});

test("multiple migration setup codes and uppercase copies are redacted, filenames fail closed", () => {
  const files = { "supabase/migrations/0001.sql": templateStaffSql("a@example.com"), "supabase/migrations/0002.sql": templateStaffSql("b@example.com") };
  const codes = templateBootstrapCodes(files); assert.equal(codes.length, 2);
  const exported = templateExportFiles({ ...files, "README.txt": codes.join("\n") + "\n" + codes[0].toUpperCase() });
  assert.ok(codes.every(code => !Object.values(exported).join("\n").toLowerCase().includes(code)));
  assert.throws(() => templateExportFiles({ ...files, [`public/${codes[0]}.txt`]: "x" }), /export filename/);
});

test("static QA blocks known setup codes and setup banners in browser and bundled source", () => {
  const migration = templateStaffSql("owner@example.com"), privateFiles = { "supabase/migrations/0001.sql": migration };
  const code = templateBootstrapCodes(privateFiles)[0];
  assert.equal(security(privateFiles).status, "passed");
  for (const path of ["index.html", "app.js", "template-core.js", "kikoa.config.js", "src/App.tsx", "src/client.ts", "App.vue", "public/notes.txt", "supabase/functions/../../app.ts"]) {
    for (const content of [`const secret='${code}'`, `const secret='${code.toUpperCase()}'`, "PRIVATE OWNER SETUP CODE"]) {
      const result = security({ ...privateFiles, [path]: content });
      assert.equal(result.status, "failed", path);
      assert.match(result.detail, /private owner setup material/);
      assert.doesNotMatch(result.detail, new RegExp(code, "i"), "QA diagnostics never repeat the secret value");
    }
  }
});

test("only project admins receive bootstrap credentials; other readers use the complete snapshot to redact copies", () => {
  const migrationPath = "supabase/migrations/0001.sql", migration = templateStaffSql("owner@example.com");
  const code = templateBootstrapCodes({ [migrationPath]: migration })[0];
  const files = { [migrationPath]: migration, "app.js": `const accidentalCopy='${code}'`, "styles.css": "body{color:green}" };
  assert.equal(templateFileContent(files, migrationPath, "admin"), migration);
  assert.equal(templateFileContent(files, "app.js", "admin"), files["app.js"]);
  for (const role of ["read", "write"] as const) {
    assert.doesNotMatch(templateFileContent(files, migrationPath, role)!, new RegExp(code));
    assert.doesNotMatch(templateFileContent(files, "app.js", role)!, new RegExp(code));
    assert.equal(templateFileContent(files, "styles.css", role), files["styles.css"]);
  }
  assert.equal(files[migrationPath], migration);
});

test("editing a redacted migration restores only its private comment and protects the initial owner seed", () => {
  const file = "supabase/migrations/0001.sql", migration = templateStaffSql("owner@example.com") + "\nselect 1;\n";
  const code = templateBootstrapCodes({ [file]: migration })[0], digest = createHash("sha256").update(code).digest("hex");
  const visible = templateExportFiles({ [file]: migration })[file];
  assert.equal(preserveTemplateBootstrap(file, migration, visible), migration);
  assert.equal(preserveTemplateBootstrap(file, migration, visible.replace("select 1;", "select 2;")), migration.replace("select 1;", "select 2;"));
  assert.equal(preserveTemplateBootstrap(file, migration, migration), migration);
  for (const changed of [visible.replace(digest, "0".repeat(64)), visible.replace("'owner@example.com'", "'attacker@example.com'"), visible.replace(/insert into public\.kikoa_template_owner[\s\S]*?do nothing;/, "")]) {
    assert.throws(() => preserveTemplateBootstrap(file, migration, changed), error => {
      assert.match((error as Error).message, /initial owner setup seed is protected/);
      assert.doesNotMatch((error as Error).message, new RegExp(code)); return true;
    });
  }
  const seed = visible.match(/insert into public\.kikoa_template_owner[\s\S]*?do nothing;/)![0];
  assert.throws(() => preserveTemplateBootstrap(file, migration, visible.replace(seed, "/* " + seed + " */")), /protected/);
});

test("actual applyOps preserves private bootstrap on write/patch and rejects seed changes atomically without secret diagnostics", async () => {
  const file = "supabase/migrations/0001.sql", original = templateStaffSql("owner@example.com") + "\nselect 1;\n";
  const code = templateBootstrapCodes({ [file]: original })[0], digest = createHash("sha256").update(code).digest("hex");
  const saved: Record<string, string> = { [file]: original, "index.html": "Original page" };
  const writes: string[] = [];
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => Object.entries(saved).map(([path, content]) => ({ path, content })) }) }) }),
    insert: () => ({ values: (value: { path: string; content: string }) => ({ onConflictDoUpdate: async () => { saved[value.path] = value.content; writes.push(value.path); } }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  } as unknown as Parameters<typeof applyOps>[0];
  const limits = { maxFiles: 20, maxBytes: 100000 };
  let visible = templateExportFiles(saved)[file];
  const results = await applyOps(tx, "project", [{ op: "write", path: file, content: visible.replace("select 1;", "select 2;") }], limits, { requireAll: true });
  assert.equal(saved[file], original.replace("select 1;", "select 2;")); assert.doesNotMatch(JSON.stringify(results), new RegExp(code));
  visible = templateExportFiles(saved)[file];
  await applyOps(tx, "project", [{ op: "patch", path: file, edits: [{ find: visible, replace: visible.replace("select 2;", "select 3;") }] }], limits, { requireAll: true });
  assert.equal(saved[file], original.replace("select 1;", "select 3;"));
  const before = { ...saved }, count = writes.length;
  await assert.rejects(applyOps(tx, "project", [
    { op: "write", path: "index.html", content: "Should not save" },
    { op: "write", path: file, content: templateExportFiles(saved)[file].replace(digest, "0".repeat(64)) },
  ], limits, { requireAll: true }), error => { assert.doesNotMatch((error as Error).message, new RegExp(code)); return true; });
  assert.deepEqual(saved, before); assert.equal(writes.length, count);
  const failed = await applyOps(tx, "project", [{ op: "patch", path: file, edits: [{ find: "Missing " + code, replace: "x" }] }], limits);
  assert.equal(failed[0].ok, false); assert.doesNotMatch(JSON.stringify(failed), new RegExp(code));
});
