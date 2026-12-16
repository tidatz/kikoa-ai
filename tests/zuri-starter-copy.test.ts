import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { PgDialect } from "drizzle-orm/pg-core";
import { randomUUID } from "node:crypto";
import { ENTRY_TEMPLATES } from "../src/lib/entry-templates.ts";
import { starterBlueprint } from "../server/engine/starter-blueprint.ts";
import { ZURI_MIGRATION } from "../server/engine/zuri-booking.ts";
import { TEMPLATE_CONTRACTS } from "../server/engine/template-contracts.ts";
import { projects, conversations, messages, projectSpecs, projectFiles, projectVersions, subscriptions, subscriptionPlans } from "../db/schema.ts";

process.env.NETLIFY_DB_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
const { createStarterRoutes } = await import("../server/routes/starters.ts");
const { sameOrigin } = await import("../server/auth.ts");
const dialect = new PgDialect();
const params = (expression: any) => dialect.sqlToQuery(expression).params;

function fixture(features = ["database"], maxProjects: number | null = 5) {
  const user = "fixture-" + randomUUID();
  const records = new Map<any, any[]>([...([projects, conversations, messages, projectSpecs, projectFiles, projectVersions] as const).map(table => [table, []] as [any, any[]])]);
  const calls: string[] = [];
  const plan = { id: "free", features, maxProjects, monthlyCredits: 30 };
  const tx: any = {
    select: () => ({ from: (table: any) => {
      const result: any = {
        then: (resolve: any, reject: any) => Promise.resolve(table === subscriptionPlans ? [plan] : records.get(table) ?? []).then(resolve, reject),
        where: (expression: any) => {
          const p = params(expression);
          let rows = table === subscriptions ? [] : (records.get(table) ?? []).filter(r => table === projects ? r.id === p[0] && r.ownerId === p[1] : r.projectId === p[0]);
          return { then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject), orderBy: async () => rows };
        },
      };
      return result;
    } }),
    execute: async (expression: any) => {
      const query = dialect.sqlToQuery(expression);
      if (query.sql.includes("pg_advisory_xact_lock")) { calls.push("lock"); return []; }
      if (query.sql.includes("count(*)")) return [{ n: records.get(projects)!.filter(r => r.ownerId === query.params[0]).length }];
      return [{ n: 0 }];
    },
    insert: (table: any) => ({ values: (value: any) => {
      const row = { id: randomUUID(), ...value };
      const save = () => { records.get(table)!.push(row); calls.push("insert"); return [row]; };
      return { then: (resolve: any, reject: any) => Promise.resolve().then(save).then(resolve, reject), returning: async () => save(), onConflictDoUpdate: async () => save() };
    } }),
    update: () => ({ set: () => ({ where: async () => { calls.push("update"); } }) }),
  };
  const transaction = async (id: string, callback: any) => { assert.equal(id, user); calls.push("transaction"); return callback(tx); };
  const app = new Hono().use("*", sameOrigin, async (c, next) => { (c as any).set("user", { id: user, email: "owner@example.test", emailVerified: true }); await next(); })
    .route("/api", createStarterRoutes(transaction as any));
  app.onError((error: any, c) => c.json({ error:{message:error.message,code:error.code,details:error.details} }, error.status || 500));
  const request = (copyId = randomUUID(), template = "zuri", origin = "http://localhost") => app.request("/api/starters/" + template + "/copy", {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ copyId }),
  });
  return { records, calls, request, user };
}

test("Zuri blueprint gives database-enabled plans all backend files and server-owned provenance", () => {
  const zuri = ENTRY_TEMPLATES.find(t => t.id === "zuri")!;
  const full = starterBlueprint(zuri, ["database"]);
  assert.equal(full.techProfile, "static-supabase");
  assert.equal(full.settings.starter.backend, "booking-requests");
  assert.deepEqual(Object.keys(full.files).sort(), ["booking.js", "index.html", ZURI_MIGRATION].sort());
  assert.equal(full.requirements.data?.persistenceRequired, true);
  assert.equal(full.requirements.booking?.confirmsAvailability, false);
  const free = starterBlueprint(zuri, []);
  assert.deepEqual(Object.keys(free.files), ["index.html"]);
  assert.equal(free.techProfile, "static-web");
  assert.equal(free.settings.starter.backend, "none");
  for (const template of ENTRY_TEMPLATES.filter(t => t.id !== "zuri")) {
    const business = starterBlueprint(template, ["database"], "owner@example.test");
    assert.deepEqual(Object.keys(business.files).sort(), [...TEMPLATE_CONTRACTS[template.id].requiredFiles, ...(TEMPLATE_CONTRACTS[template.id].optionalFiles ?? [])].sort());
    assert.equal(business.settings.starter.backend, TEMPLATE_CONTRACTS[template.id].backend);
    assert.equal(business.techProfile, "static-supabase");
  }
});

for (const template of ENTRY_TEMPLATES.filter(t => t.id !== "zuri")) {
  test(`${template.name} copy saves all backend files, setup instructions and checkpoint without provisioning`, async () => {
    const f = fixture(); const copyId = randomUUID();
    const response = await f.request(copyId, template.id);
    assert.equal(response.status, 201, await response.clone().text());
    const contract = TEMPLATE_CONTRACTS[template.id];
    const files = f.records.get(projectFiles)!;
    assert.deepEqual(files.map(r => r.path).sort(), [...contract.requiredFiles, ...(contract.optionalFiles ?? [])].sort());
    assert.equal(f.records.get(projects)![0].settings.starter.backend, contract.backend);
    assert.equal(f.records.get(projectVersions)![0].fileCount, contract.requiredFiles.length + (contract.optionalFiles?.length ?? 0));
    assert.equal(f.records.get(projectSpecs)![0].requirements.data.persistenceRequired, true);
    if(template.id==="baraza"){
      assert.match(f.records.get(messages)![0].content,/apply both migrations/);
      assert.match(files.find(r => r.path === contract.migrationPath)!.content,/enable row level security/);
      assert.equal(f.records.get(projectSpecs)![0].requirements.auth.required,true);
    } else {
    assert.match(f.records.get(messages)![0].content, /one-time owner setup code/);
    assert.match(files.find(r => r.path === contract.migrationPath)!.content, /PRIVATE OWNER SETUP CODE: [a-f0-9]{48}/);
    }
    const originals = files.map(r => [r.path, r.content]);
    const retry = await f.request(copyId, template.id);
    assert.equal(retry.status, 200);
    assert.deepEqual(f.records.get(projectFiles)!.map(r => [r.path, r.content]), originals);
    assert.equal(f.records.get(projectVersions)!.length, 1);
    const ineligible = fixture([]); assert.equal((await ineligible.request(randomUUID(), template.id)).status, 402);
    assert.deepEqual(ineligible.records.get(projectFiles), []);
    assert.deepEqual(ineligible.records.get(messages), []);
  });
}

test("staff-backed templates reject a missing owner identity before any project write", async () => {
  for (const template of ENTRY_TEMPLATES.filter(t => t.id !== "zuri" && t.id !== "baraza")) assert.throws(() => starterBlueprint(template, ["database"]), /owner email/);
});

test("copy route checkpoints the complete full-stack starter inside the caller transaction", async () => {
  const f = fixture();
  const response = await f.request();
  assert.equal(response.status, 201, await response.clone().text());
  const project = f.records.get(projects)![0];
  assert.equal(project.ownerId, f.user);
  assert.equal(project.techProfile, "static-supabase");
  assert.equal(project.settings.starter.backend, "booking-requests");
  assert.deepEqual(f.records.get(projectFiles)!.map(r => r.path).sort(), ["booking.js", "index.html", ZURI_MIGRATION].sort());
  assert.equal(f.records.get(projectVersions)![0].fileCount, 3);
  assert.equal(f.records.get(projectSpecs)![0].architecture.database.required, true);
  assert.match(f.records.get(messages)![0].content, /not confirm room availability or charge guests/);
  assert.deepEqual(f.calls.slice(0, 2), ["transaction", "lock"]);
});

test("retrying copyId returns the same project without new files, chat, checkpoint or charge", async () => {
  const f = fixture(), copyId = randomUUID();
  const first = await (await f.request(copyId)).json();
  const writes = f.calls.filter(c => c === "insert").length;
  const response = await f.request(copyId), retry = await response.json();
  assert.equal(response.status, 200);
  assert.equal(retry.data.alreadyCopied, true);
  assert.equal(retry.data.project.id, first.data.project.id);
  assert.equal(f.calls.filter(c => c === "insert").length, writes);
  assert.equal(f.records.get(projectVersions)!.length, 1);
});

test("retrying an older visual copy does not present it as a complete system", async()=>{
  const f=fixture(), copyId=randomUUID();
  assert.equal((await f.request(copyId)).status,201);
  f.records.get(projects)![0].techProfile="static-web";
  const before=f.calls.filter(c=>c==="insert").length;
  const result=await f.request(copyId);
  assert.equal(result.status,409);
  assert.equal((await result.json()).error.code,"starter_legacy_copy");
  assert.equal(f.calls.filter(c=>c==="insert").length,before);
});
test("copy identity is isolated by caller even when two callers use the same copyId", async () => {
  const first = fixture(), second = fixture(), copyId = randomUUID();
  const a = await (await first.request(copyId)).json(), b = await (await second.request(copyId)).json();
  assert.notEqual(a.data.project.id, b.data.project.id);
});

test("project limits and database requirements prevent creating partial system copies", async () => {
  const limited = fixture(["database"], 0);
  assert.equal((await limited.request()).status, 402);
  assert.equal(limited.calls.filter(c => c === "insert").length, 0);
  const frontend = fixture([]);
  for(const id of ["zuri","soko","flow-expense-log"]){
    const denied=await frontend.request(randomUUID(),id);
    assert.equal(denied.status,402);
    assert.equal((await denied.json()).error.details.reason,"database_required");
  }
  assert.equal(frontend.calls.filter(c=>c==="insert").length,0);
  assert.deepEqual(frontend.records.get(projects),[]);
  assert.deepEqual(frontend.records.get(projectFiles),[]);
});

test("cross-site requests and invalid starter inputs write nothing", async () => {
  const f = fixture();
  assert.equal((await f.request(randomUUID(), "zuri", "https://foreign.example")).status, 403);
  assert.equal((await f.request("not-a-uuid")).status, 400);
  assert.equal((await f.request(randomUUID(), "unknown")).status, 404);
  assert.equal(f.calls.filter(c => c === "insert").length, 0);
});

import {workflowId,workflows} from "../src/lib/workflows.ts";
for(const flow of workflows)test(flow[0]+" copies privately without an AI build",async()=>{
 const f=fixture(),id=randomUUID(),key=workflowId(flow);
 assert.equal((await f.request(id,key)).status,201);
 assert.equal((await f.request(id,key)).status,200);
 assert.equal(f.records.get(projects)!.length,1);
 assert.equal(f.records.get(projectVersions)![0].fileCount,3);
 assert.equal(f.records.get(projects)![0].settings.starter.flow,key);
 const free=fixture([]);
 assert.equal((await free.request(randomUUID(),key)).status,402);
 assert.deepEqual(free.records.get(projectVersions),[]);
});
