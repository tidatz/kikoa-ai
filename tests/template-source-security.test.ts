import test from "node:test";
import assert from "node:assert/strict";
import { runStaticChecks, deploymentChecks } from "../server/engine/qa.ts";
import { templateBootstrapCodes, templateExportFiles } from "../server/engine/template-export.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";
import { publicProjectFiles, isPublicProjectFile } from "../server/infra/public-project-files.ts";
import { ENTRY_TEMPLATES } from "../src/lib/entry-templates.ts";
import { starterBlueprint } from "../server/engine/starter-blueprint.ts";
const security = (files: Record<string, string>) => runStaticChecks(files, { profile: "static-web" }).find(check => check.id === "security")!;

test("private backend environment lookups and SQL role names are allowed, literal credentials are not", () => {
  const privateFiles = { "supabase/functions/payline/index.ts": "const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');", "supabase/migrations/0001.sql": "grant execute on function public.example() to service_role;" };
  assert.equal(security(privateFiles).status, "passed");
  for (const content of ["sb_secret_" + "x".repeat(30), "snp_" + "x".repeat(24), "whsec_" + "a".repeat(48), "sk_live_" + "a".repeat(30), "-----BEGIN PRIVATE KEY-----"]) {
    for (const path of ["supabase/functions/payline/index.ts", "supabase/migrations/0001.sql", "app.js"]) assert.equal(security({ [path]: content }).status, "failed", path);
  }
  for (const path of ["app.js", "index.html", "src/App.tsx", "supabase/functions/../../app.js", "supabase/functions/../app.js", "public/handler.js"]) {
    assert.equal(security({ [path]: "SUPABASE_SERVICE_ROLE_KEY" }).status, "failed", path);
  }
});

test("credential checks also gate converted React templates and leaked preview assets", async () => {
  const files = starterBlueprint(ENTRY_TEMPLATES.find(t => t.id === "flowdesk")!, ["database"], "owner@example.test").files;
  const [code] = templateBootstrapCodes(files); assert.ok(code);
  const leaked = { ...files, "src/App.tsx": `export default () => <p>${code}</p>` };
  assert.equal(deploymentChecks(leaked, "vite-react").find(check => check.id === "security")!.status, "failed");
  for (const publicPath of ["index.html", "app.js", "404.html", "kikoa.config.js"]) {
    const material = { ...files, [publicPath]: `const setup = "${code}";` };
    const response = serveProjectFiles(material, publicPath, { sandboxed: true, cache: "no-store" });
    assert.equal(response.status, 503); assert.ok(!(await response.text()).includes(code));
  }
  const workspace = templateExportFiles(files);
  assert.ok(!Object.values(workspace).some(content => content.includes(code)), "Arbitrary build and custom commands must not receive the setup credential");
  assert.ok(files["supabase/migrations/0001_flowdesk.sql"].includes(code), "The private admin source remains unchanged");
});

test("every template exports browser assets without bootstrap codes, migrations, functions or environment configuration", () => {
  for (const template of ENTRY_TEMPLATES) {
    const blueprint = starterBlueprint(template, ["database"], "owner@example.test");
    const published = publicProjectFiles(blueprint.files);
    assert.deepEqual(Object.keys(published).sort(), template.id === "baraza" ? ["baraza.js","index.html"] : template.id === "zuri" ? ["booking.js", "index.html"] : ["app.js", "index.html", "template-core.js"]);
    assert.doesNotMatch(Object.values(published).join("\n"), /PRIVATE OWNER SETUP CODE|SNIPPE_API_KEY|SNIPPE_WEBHOOK_SECRET|SUPABASE_SERVICE_ROLE_KEY/);
    for (const path of Object.keys(blueprint.files).filter(path => path.startsWith("supabase/"))) assert.equal(isPublicProjectFile(path), false);
    assert.deepEqual(runStaticChecks(blueprint.files, { profile: "static-supabase" }).filter(check => check.critical && check.status === "failed"), [], template.name);
  }
});
