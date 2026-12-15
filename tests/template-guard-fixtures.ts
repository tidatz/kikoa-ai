import {workflows} from "../src/lib/workflows.ts";
import {recordsBlueprint} from "../server/engine/templates/records.ts";
import { ENTRY_TEMPLATES } from "../src/lib/entry-templates.ts";
import { starterBlueprint } from "../server/engine/starter-blueprint.ts";
import { templateMigrationManifest } from "../server/infra/template-publishing.ts";
import type { FullStackTemplateId } from "../server/engine/template-contracts.ts";
import type { DbEnvironment, VerifiedBrowserDbRow } from "../server/infra/browser-db-config.ts";
import { createTemplateRuntimeReceipt, type TemplateRuntimeReceipt, type TemplateRuntimeEvidence } from "../server/infra/template-runtime.ts";

export const clock = Date.parse("2026-12-08T05:00:00Z");
export const metadata = { id: "function-fixture", slug: "payline", status: "ACTIVE", version: 7, verify_jwt: false, ezbr_sha256: "f".repeat(64) };
export function fixture(id: FullStackTemplateId = "payline", environment: DbEnvironment = "production") {
  const blueprint = id==="records"?recordsBlueprint(workflows[0],["database"]):starterBlueprint(ENTRY_TEMPLATES.find(template => template.id === id)!, ["database"], "owner@example.test");
  const project = { id: "project-a", settings: blueprint.settings };
  const db = (env: DbEnvironment, ref: string): VerifiedBrowserDbRow => ({
    id: "db-" + env, projectId: project.id, provider: "supabase", environment: env, status: "active", externalRef: ref,
    apiUrl: `https://${ref}.supabase.co`, anonKey: "sb_publishable_abcdefghijklmnopqrstuvwxyz", verifiedAt: new Date(clock),
  });
  const dev = db("development", "a".repeat(20)), prod = db("production", "b".repeat(20));
  const database = environment === "production" ? prod : dev;
  const files = blueprint.files;
  const migrations = templateMigrationManifest(files).map(entry => ({ databaseId: database.id, name: entry.path.split("/").at(-1)!, checksum: entry.checksum, status: "applied" }));
  const input = { project, files, environment, databases: [dev, prod], migrations };
  return { ...input, input, database, dev, prod };
}
export function runtimeFixture(environment: DbEnvironment = "production") {
  const f = fixture("payline", environment);
  const receipt = createTemplateRuntimeReceipt({ templateId: "payline", actorId: "owner", databaseId: f.database.id,
    projectRef: f.database.externalRef!, environment, files: f.files, metadata, now: clock });
  const input = { templateId: "payline" as const, databaseId: f.database.id, projectRef: f.database.externalRef!, environment,
    publicKey: f.database.anonKey!, files: f.files, receipt };
  return { ...f, runtimeInput: input, receipt, evidence: evidenceFor(receipt) };
}
export function evidenceFor(receipt: TemplateRuntimeReceipt): TemplateRuntimeEvidence {
  const { functionSlug, functionId, functionVersion, bundleSha256, sourceHash, configHash, verifyJwt } = receipt;
  return { templateId: "payline", databaseId: receipt.databaseId, projectRef: receipt.projectRef, environment: receipt.environment,
    verified: true, checkedAt: new Date(clock).toISOString(), binding: { functionSlug, functionId, functionVersion, bundleSha256, sourceHash, configHash, verifyJwt } };
}
export const healthFor = (receipt: TemplateRuntimeReceipt, probe: string) => ({
  ok: true, template: "payline", contractVersion: 1, projectRef: receipt.projectRef,
  deploymentId: `${receipt.projectRef}_${receipt.functionId}_${receipt.functionVersion}`, probe,
  checks: { database: true, providerConfigured: true, webhookConfigured: true },
});
