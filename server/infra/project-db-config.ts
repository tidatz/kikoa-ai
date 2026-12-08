import { and, eq, ne, inArray } from "drizzle-orm";
import { databases, databaseMigrations, projects, projectSpecs } from "../../db/schema.ts";
import { asSystem, type Tx } from "../db.ts";
import { browserDbModule, selectVerifiedBrowserDatabase, type DbEnvironment, type VerifiedBrowserDbRow } from "./browser-db-config.ts";
import { projectTemplateContracts } from "../engine/template-contracts.ts";
import { assessTemplatePublishing, type TemplateDatabaseBinding } from "./template-publishing.ts";
import { readTemplateRuntimeReceipt } from "./template-runtime.ts";
import { verifyProjectTemplateRuntime } from "./template-runtime-provider.ts";

export async function projectDatabaseRows(projectId: string, dedicatedProject = false, transaction?: Tx) {
  const read = <T>(query: (tx: Tx) => Promise<T>): Promise<T> => transaction ? query(transaction) : asSystem(query);
  const ownRows: VerifiedBrowserDbRow[] = await read(tx => tx.select({
    id: databases.id, projectId: databases.projectId, provider: databases.provider,
    environment: databases.environment, status: databases.status, apiUrl: databases.apiUrl, anonKey: databases.anonKey,
    externalRef: databases.externalRef, verifiedAt: databases.verifiedAt,
  }).from(databases).where(eq(databases.projectId, projectId)));
  if (!dedicatedProject) return ownRows;
  const refs = [...new Set(ownRows.map(row => row.externalRef).filter((ref): ref is string => !!ref))];
  if (!refs.length) return ownRows;
  // Starter tables belong to one business. Reusing the database would mix records between independent projects.
  const reused: Omit<VerifiedBrowserDbRow, "apiUrl" | "anonKey">[] = await read(tx => tx.select({
    id: databases.id, projectId: databases.projectId, provider: databases.provider, environment: databases.environment,
    status: databases.status, externalRef: databases.externalRef, verifiedAt: databases.verifiedAt,
  }).from(databases).where(and(ne(databases.projectId, projectId), inArray(databases.externalRef, refs))));
  return [...ownRows, ...reused.map(row => ({ ...row, apiUrl: null, anonKey: null }))];
}

export async function readBrowserDatabase(projectId: string, environment: DbEnvironment) {
  return selectVerifiedBrowserDatabase(await projectDatabaseRows(projectId), environment, projectId)?.config ?? null;
}
export async function projectDbModule(projectId: string, environment: DbEnvironment) {
  return browserDbModule(await readBrowserDatabase(projectId, environment));
}

export async function projectTemplateContext(projectId: string, files: Record<string, string>) {
  const [project] = await asSystem(tx => tx.select({ id: projects.id, settings: projects.settings }).from(projects).where(eq(projects.id, projectId)));
  if (!project) throw new Error("Project no longer exists.");
  const specs = await asSystem(tx => tx.select({ brief: projectSpecs.brief, architecture: projectSpecs.architecture }).from(projectSpecs).where(eq(projectSpecs.projectId, projectId)));
  const contracts = projectTemplateContracts(project, files, specs);
  return { project, specs, contracts, required: contracts.length > 0 };
}
export const projectBookingContext = projectTemplateContext;

/** Used by deployment checks and host serving; unready previews get a disabled backend. */
export async function checkedProjectDatabase(projectId: string, files: Record<string, string>, environment: DbEnvironment,
  options: { expectedBinding?: TemplateDatabaseBinding | null; requireBinding?: boolean; freshRuntimeCheck?: boolean } = {}) {
  const { project, specs, required } = await projectTemplateContext(projectId, files);
  if (!required) return { required: false, error: null, config: await readBrowserDatabase(projectId, environment), binding: null } as const;
  const rows = await projectDatabaseRows(projectId, true);
  const selected = selectVerifiedBrowserDatabase(rows, environment, projectId, true);
  const migrations = selected ? await asSystem(tx => tx.select({
    databaseId: databaseMigrations.databaseId, name: databaseMigrations.name, checksum: databaseMigrations.checksum, status: databaseMigrations.status,
  }).from(databaseMigrations).where(eq(databaseMigrations.databaseId, selected.databaseId))) : [];
  const input = { project, files, specs, environment, databases: rows, migrations, expectedBinding: options.expectedBinding, requireBinding: options.requireBinding };
  let result = assessTemplatePublishing(input);
  if (result.code === "runtime_unverified" && result.contract?.runtime && selected) {
    const runtime = await verifyProjectTemplateRuntime({
      templateId: result.contract.id, databaseId: selected.databaseId, projectRef: selected.projectRef, environment,
      publicKey: selected.config.publicKey, files, receipt: readTemplateRuntimeReceipt(project.settings, result.contract.id, environment),
    }, { fresh: options.freshRuntimeCheck });
    if (!runtime.evidence) return { required: true, error: runtime.error ?? result.error, config: null, binding: null };
    result = assessTemplatePublishing({ ...input, runtimeEvidence: runtime.evidence });
  }
  return { required: result.required, error: result.error, config: result.database?.config ?? null, binding: result.binding };
}
