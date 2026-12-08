import { and, eq, sql } from "drizzle-orm";
import { databaseMigrations, integrations, projects, projectSpecs, projectVersions } from "../../db/schema.ts";
import { asSystem, type Tx } from "../db.ts";
import { projectFor, recordInstantApproval } from "../access.ts";
import { entitlements, hasFeature } from "../billing/entitlements.ts";
import { bad, conflict, notFound, payment } from "../http.ts";
import { decryptSecret } from "../crypto.ts";
import { audit } from "../audit.ts";
import { setStage, type JobRow } from "../jobs.ts";
import { projectDatabaseRows } from "./project-db-config.ts";
import { executeTemplateRuntimeDeployment, prepareRuntimeDeployment, runtimeDeploymentConfirmation, runtimeDeploymentRequestForJob,
  type RuntimeDeployRequest, type RuntimeDeployState } from "./template-runtime-deploy.ts";
import { readTemplateRuntimeReceipt } from "./template-runtime.ts";
import { deployProjectTemplateRuntime, verifyProjectTemplateRuntime } from "./template-runtime-provider.ts";

async function runtimeAdmin(tx: Tx, userId: string, projectId: string) {
  await projectFor(tx, userId, projectId, "admin");
  if (!hasFeature(await entitlements(tx, userId), "database")) throw payment("Database integration is included from the Starter package.");
}

async function runtimeState(tx: Tx, request: RuntimeDeployRequest): Promise<RuntimeDeployState> {
  const [project] = await tx.select({ id: projects.id, settings: projects.settings }).from(projects).where(eq(projects.id, request.projectId));
  if (!project) throw notFound("Project");
  const specs = await tx.select({ brief: projectSpecs.brief, architecture: projectSpecs.architecture }).from(projectSpecs).where(eq(projectSpecs.projectId, request.projectId));
  const [version] = await tx.select({ id: projectVersions.id, projectId: projectVersions.projectId, files: projectVersions.files }).from(projectVersions)
    .where(and(eq(projectVersions.id, request.versionId), eq(projectVersions.projectId, request.projectId)));
  const migrations = await tx.select({ databaseId: databaseMigrations.databaseId, name: databaseMigrations.name,
    checksum: databaseMigrations.checksum, status: databaseMigrations.status }).from(databaseMigrations).where(eq(databaseMigrations.databaseId, request.databaseId));
  // All callers use asSystem: tenant RLS must not hide another project's reuse of the selected Supabase ref.
  return { project, specs, version: version ?? null, databases: await projectDatabaseRows(request.projectId, true, tx), migrations };
}

async function runtimeCredential(tx: Tx, actorId: string) {
  const [integration] = await tx.select({ secretEnc: integrations.secretEnc }).from(integrations).where(and(
    eq(integrations.scope, "user"), eq(integrations.ownerId, actorId), eq(integrations.provider, "supabase"), eq(integrations.status, "connected")));
  if (!integration) return null;
  const secret = JSON.parse(await decryptSecret(integration.secretEnc));
  return typeof secret.token === "string" ? secret.token : null;
}

/** Fast local preflight for HTTP: no Supabase request, upload or payment occurs before the job is queued. */
export async function reviewTemplateRuntimeDeployment(request: RuntimeDeployRequest): Promise<RuntimeDeployRequest> {
  return asSystem(async tx => {
    await runtimeAdmin(tx, request.actorId, request.projectId);
    const plan = prepareRuntimeDeployment(request, await runtimeState(tx, request));
    return { ...request, confirmedFingerprint: plan.fingerprint };
  });
}

/** The existing durable worker runs the potentially slow upload; browser requests return a job ID immediately. */
export async function runTemplateRuntimeDeployJob(job: JobRow) {
  const request = runtimeDeploymentRequestForJob(job);
  await setStage(job.id, "deploy_backend", 10, "Checking the confirmed checkpoint, permissions and payment backend destination");
  let tx: Tx;
  const result = await executeTemplateRuntimeDeployment(request, {
    withProjectLock: action => asSystem(async locked => {
      const lock: any = await locked.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${`template-runtime:${request.projectId}`}, 0)) as acquired`);
      if (!(lock.rows ?? lock)[0]?.acquired) throw conflict("A payment backend deployment is already running for this project. Try again after it finishes.");
      tx = locked;
      return action();
    }),
    authorizeAdmin: () => runtimeAdmin(tx, request.actorId, request.projectId),
    loadState: () => runtimeState(tx, request),
    deploy: async plan => {
      try { return await deployProjectTemplateRuntime({ actorId: request.actorId, projectRef: plan.database.projectRef, files: plan.files },
        { credential: actorId => runtimeCredential(tx, actorId) }); }
      catch { throw bad("The payment backend upload could not be verified. Check your Supabase connection and function, then queue the selected checkpoint again."); }
    },
    persist: async receipt => {
      const [saved] = await tx.update(projects).set({ settings: sql`${projects.settings} || jsonb_build_object('templateRuntimes',
        coalesce(${projects.settings}->'templateRuntimes', '{}'::jsonb) || jsonb_build_object('payline',
          coalesce(${projects.settings}#>'{templateRuntimes,payline}', '{}'::jsonb) || jsonb_build_object(${request.environment}::text, ${JSON.stringify(receipt)}::jsonb)))`,
        updatedAt: new Date() }).where(eq(projects.id, request.projectId)).returning({ id: projects.id });
      if (!saved) throw notFound("Project");
      await recordInstantApproval(tx, { userId: request.actorId, projectId: request.projectId, kind: "template_runtime_deploy",
        summary: `${runtimeDeploymentConfirmation(request.environment)} from the confirmed checkpoint`,
        payload: { jobId: job.id, versionId: request.versionId, databaseId: request.databaseId, projectRef: receipt.projectRef,
          environment: request.environment, confirmedFingerprint: request.confirmedFingerprint,
          sourceHash: receipt.sourceHash, configHash: receipt.configHash, functionId: receipt.functionId, functionVersion: receipt.functionVersion } });
    },
    verify: (receipt, plan) => verifyProjectTemplateRuntime({ templateId: "payline", databaseId: request.databaseId,
      projectRef: plan.database.projectRef, environment: request.environment, publicKey: plan.database.config.publicKey,
      files: plan.files, receipt }, { fresh: true, credential: actorId => runtimeCredential(tx, actorId) }),
  });
  await audit({ actorId: request.actorId, action: "template-runtime.deploy", targetType: "database", targetId: request.databaseId,
    metadata: { template: "payline", jobId: job.id, environment: request.environment, versionId: request.versionId,
      functionVersion: result.receipt.functionVersion, ready: result.ready } });
  return { deployed: true, ready: result.ready, error: result.error, versionId: request.versionId,
    environment: request.environment, functionVersion: result.receipt.functionVersion, checkedAt: result.checkedAt };
}

/** Read-only HTTP verification shares one deadline across credential read, metadata and health requests. */
export async function checkTemplateRuntimeDeployment(request: RuntimeDeployRequest, signal: AbortSignal) {
  return asSystem(async tx => {
    await runtimeAdmin(tx, request.actorId, request.projectId);
    const state = await runtimeState(tx, request);
    const plan = prepareRuntimeDeployment(request, state);
    return verifyProjectTemplateRuntime({ templateId: "payline", databaseId: request.databaseId, projectRef: plan.database.projectRef,
      environment: request.environment, publicKey: plan.database.config.publicKey, files: plan.files,
      receipt: readTemplateRuntimeReceipt(state.project.settings, "payline", request.environment) },
    { fresh: true, signal, credential: actorId => runtimeCredential(tx, actorId) });
  });
}
