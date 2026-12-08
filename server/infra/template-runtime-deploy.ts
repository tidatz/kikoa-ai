import { createHash } from "node:crypto";
import type { DbEnvironment, VerifiedBrowserDbRow } from "./browser-db-config.ts";
import { assessTemplateDatabase, type MigrationRecord } from "./template-publishing.ts";
import type { TemplateProject, TemplateSpec } from "../engine/template-contracts.ts";
import { createTemplateRuntimeReceipt, templateRuntimeSource, type TemplateRuntimeReceipt, type TemplateRuntimeEvidence } from "./template-runtime.ts";

export type RuntimeDeployRequest = {
  actorId: string; projectId: string; databaseId: string; versionId: string; environment: DbEnvironment;
  confirm: boolean; confirmation: string; confirmedFingerprint?: string;
};
export type RuntimeDeployState = {
  project: TemplateProject; specs: readonly TemplateSpec[]; databases: readonly VerifiedBrowserDbRow[]; migrations: readonly MigrationRecord[];
  version: { id: string; projectId: string; files: Record<string, string> } | null;
};
export const runtimeDeploymentConfirmation = (environment: DbEnvironment) => `Deploy payment backend to ${environment}`;
export class RuntimeDeploymentError extends Error {}

export function prepareRuntimeDeployment(request: RuntimeDeployRequest, state: RuntimeDeployState) {
  if (request.confirm !== true || request.confirmation !== runtimeDeploymentConfirmation(request.environment)) {
    throw new RuntimeDeploymentError("Confirm the selected payment backend deployment and environment first.");
  }
  if (state.project.id !== request.projectId || !state.version || state.version.id !== request.versionId || state.version.projectId !== request.projectId) {
    throw new RuntimeDeploymentError("The selected checkpoint does not belong to this project.");
  }
  const files = { ...state.version.files };
  const result = assessTemplateDatabase({ project: state.project, files, specs: state.specs, environment: request.environment,
    databases: state.databases, migrations: state.migrations });
  if (!result.required || result.contract?.id !== "payline") throw new RuntimeDeploymentError("Only a complete Payline checkpoint can deploy this payment backend.");
  if (result.error || !result.database || result.database.databaseId !== request.databaseId) {
    throw new RuntimeDeploymentError(result.error ?? "The selected verified database does not match this deployment.");
  }
  let source: ReturnType<typeof templateRuntimeSource>;
  try { source = templateRuntimeSource(files, "payline"); }
  catch { throw new RuntimeDeploymentError("The Payline checkpoint has invalid or incomplete function source/configuration."); }
  const fingerprint = createHash("sha256").update(JSON.stringify({
    projectId: request.projectId, databaseId: request.databaseId, versionId: request.versionId, environment: request.environment,
    databaseBinding: result.binding, sourceHash: source.sourceHash, configHash: source.configHash,
    checkpoint: Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  })).digest("hex");
  if (request.confirmedFingerprint !== undefined && request.confirmedFingerprint !== fingerprint) {
    throw new RuntimeDeploymentError("The checkpoint, database or migration history changed after confirmation. Review and queue the backend deployment again.");
  }
  return { files, source, database: result.database, fingerprint };
}
export type RuntimeDeploymentPlan = ReturnType<typeof prepareRuntimeDeployment>;

/** Only the server can enqueue this payload; worker ownership must still match before any database/provider work. */
export function runtimeDeploymentRequestForJob(job: { kind: string; userId: string; projectId: string | null; input: unknown }): RuntimeDeployRequest {
  const input = job.input as RuntimeDeployRequest | null;
  if (job.kind !== "template_runtime_deploy" || !job.projectId || !input || input.actorId !== job.userId || input.projectId !== job.projectId
    || typeof input.databaseId !== "string" || !input.databaseId || typeof input.versionId !== "string" || !input.versionId
    || !["development", "production"].includes(input.environment) || input.confirm !== true
    || input.confirmation !== runtimeDeploymentConfirmation(input.environment)
    || typeof input.confirmedFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.confirmedFingerprint)) {
    throw new RuntimeDeploymentError("The payment backend job does not match its confirmed user, project, environment and checkpoint.");
  }
  return { actorId: job.userId, projectId: job.projectId, databaseId: input.databaseId, versionId: input.versionId,
    environment: input.environment, confirm: true, confirmation: input.confirmation, confirmedFingerprint: input.confirmedFingerprint };
}

/** All provider writes stay behind explicit confirmation, current admin access and a project-wide lock. */
export async function executeTemplateRuntimeDeployment(request: RuntimeDeployRequest, deps: {
  withProjectLock: <T>(action: () => Promise<T>) => Promise<T>;
  authorizeAdmin: () => Promise<unknown>;
  loadState: () => Promise<RuntimeDeployState>;
  deploy: (plan: RuntimeDeploymentPlan) => Promise<unknown>;
  persist: (receipt: TemplateRuntimeReceipt) => Promise<unknown>;
  verify: (receipt: TemplateRuntimeReceipt, plan: RuntimeDeploymentPlan) => Promise<{ evidence: TemplateRuntimeEvidence | null; error: string | null }>;
}) {
  return deps.withProjectLock(async () => {
    await deps.authorizeAdmin();
    const initial = prepareRuntimeDeployment(request, await deps.loadState());
    const recheck = async () => {
      await deps.authorizeAdmin();
      const current = prepareRuntimeDeployment(request, await deps.loadState());
      if (current.fingerprint !== initial.fingerprint) throw new RuntimeDeploymentError("The checkpoint, database or migration history changed. Review the backend deployment again.");
    };
    await recheck();
    const metadata = await deps.deploy(initial);
    let receipt: TemplateRuntimeReceipt;
    try { receipt = createTemplateRuntimeReceipt({ templateId: "payline", actorId: request.actorId, databaseId: request.databaseId,
      projectRef: initial.database.projectRef, environment: request.environment, files: initial.files, metadata }); }
    catch { throw new RuntimeDeploymentError("Supabase did not confirm an active, identifiable Payline deployment. No trusted receipt was recorded."); }
    await recheck();
    // A successful source upload is recorded even if secrets still need configuring. It is not a readiness claim.
    await deps.persist(receipt);
    const verification = await deps.verify(receipt, initial);
    return { deployed: true, ready: !!verification.evidence, error: verification.error, receipt,
      checkedAt: verification.evidence?.checkedAt ?? null };
  });
}
