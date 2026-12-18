import { and, desc, eq, inArray } from "drizzle-orm";
import { databaseMigrations, deployments, projectSpecs } from "../../db/schema.ts";
import { asSystem, type Tx } from "../db.ts";
import { backendReasons } from "../../src/lib/backend-permission.ts";
import { requiresReleaseReview } from "../../src/lib/release-review.ts";
import { projectTemplateContracts, type TemplateProject } from "../engine/template-contracts.ts";
import { checkedProjectDatabase, projectDatabaseRows } from "./project-db-config.ts";
import { releaseContentFingerprint, readyReleaseDatabase, ReleaseReadinessError } from "./application-release.ts";

export async function releaseCandidate(tx:Tx, project:TemplateProject & {id:string;techProfile:string | null}, version:{id:string;files:unknown},
  production = false) {
  const files = version.files as Record<string,string>;
  const specs = await tx.select({id:projectSpecs.id, version:projectSpecs.version, status:projectSpecs.status, brief:projectSpecs.brief,
    requirements:projectSpecs.requirements, architecture:projectSpecs.architecture}).from(projectSpecs)
    .where(eq(projectSpecs.projectId,project.id)).orderBy(desc(projectSpecs.version));
  const [latest] = specs;
  const approved = specs.find((s:{status:string})=>s.status === "approved");
  const contracts = projectTemplateContracts(project, files, specs);
  type Plan = Parameters<typeof backendReasons>[0];
  const required = requiresReleaseReview(project.techProfile, latest as Plan, Object.keys(files), contracts.length > 0)
    || backendReasons(approved as Plan).length > 0;
  const savedStarter = (project.settings as {starter?:{ id?:unknown;backend?:unknown }} | null)?.starter;
  const starterFromBrief = (latest?.brief as {entryTemplate?:unknown} | null)?.entryTemplate;
  const trustedStarter = latest?.version === 1 && latest?.status === "draft"
    && contracts.some(c=>c.id===savedStarter?.id && c.backend===savedStarter?.backend && c.id===starterFromBrief);
  if (required && latest?.status !== "approved" && !trustedStarter)
    throw new ReleaseReadinessError("Approve the current backend plan before deploying this checkpoint.");
  if (required && project.techProfile !== "static-supabase")
    throw new ReleaseReadinessError("This release path supports verified backends through the Supabase web profile. React and custom server runtimes must be verified separately before KIKOA can publish them.");
  const plan = required ? (latest ?? null) : (approved ?? null);
  if (required && production) {
    const knownRuntime = new Set(contracts.flatMap(c=>c.runtime?.requiredSources ?? []));
    if (Object.keys(files).some(path=>path.startsWith("supabase/functions/") && !knownRuntime.has(path)))
      throw new ReleaseReadinessError("This checkpoint has a custom Edge Function that KIKOA cannot yet verify in production. Use SQL/RPC or a supported verified runtime. Its development preview is still available.");
    if ((plan as Plan)?.requirements?.payments?.required === true && !knownRuntime.size)
      throw new ReleaseReadinessError("This plan requires real payments. Use a verified Payline backend before publishing; a payment UI alone is not ready.");
  }
  const spec = plan ? {id:plan.id,status:plan.status,requirements:plan.requirements,architecture:plan.architecture} : null;
  return { required, spec, files, fingerprint:releaseContentFingerprint({ projectId:project.id,versionId:version.id,
    profile:project.techProfile,spec,files }) };
}

export async function releaseDatabase(projectId:string, files:Record<string,string>, environment:"development" | "production",
  observed?: Awaited<ReturnType<typeof checkedProjectDatabase>>) {
  const context = observed ?? await checkedProjectDatabase(projectId, files, environment, { freshRuntimeCheck: true });
  if (context.error) throw new ReleaseReadinessError(context.error);
  const rows = await projectDatabaseRows(projectId, true);
  const databaseIds = rows.filter(row=>row.projectId===projectId).map(row=>row.id);
  const ledger = databaseIds.length ? await asSystem(tx=>tx.select({databaseId:databaseMigrations.databaseId,
    name:databaseMigrations.name,checksum:databaseMigrations.checksum,status:databaseMigrations.status})
    .from(databaseMigrations).where(inArray(databaseMigrations.databaseId,databaseIds))) : [];
  return readyReleaseDatabase(rows, ledger, projectId, files, environment, context.binding?.runtime);
}

export async function getReleasePreview(tx:Tx, projectId:string, id:string) {
  const [preview] = await tx.select().from(deployments).where(and(eq(deployments.id,id),eq(deployments.projectId,projectId)));
  return preview;
}
