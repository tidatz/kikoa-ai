import { and, eq, ne, inArray } from "drizzle-orm";
import { databases, databaseMigrations, projects, projectSpecs } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { browserDbModule, selectVerifiedBrowserDatabase, type DbEnvironment, type VerifiedBrowserDbRow } from "./browser-db-config.ts";
import { assessZuriPublishing, isZuriBookingProject, type ZuriDatabaseBinding } from "./zuri-publishing.ts";

export async function projectDatabaseRows(projectId: string, dedicatedProject = false) {
  const ownRows: VerifiedBrowserDbRow[] = await asSystem(tx => tx.select({
    id: databases.id, projectId: databases.projectId, provider: databases.provider,
    environment: databases.environment, status: databases.status, apiUrl: databases.apiUrl, anonKey: databases.anonKey,
    externalRef: databases.externalRef, verifiedAt: databases.verifiedAt,
  }).from(databases).where(eq(databases.projectId, projectId)));
  if (!dedicatedProject) return ownRows;
  const refs = [...new Set(ownRows.map(row => row.externalRef).filter((ref): ref is string => !!ref))];
  if (!refs.length) return ownRows;
  // A Zuri database has a property-wide table. Reusing it for another KIKOA project would mix those properties' bookings.
  const reused: Omit<VerifiedBrowserDbRow, "apiUrl" | "anonKey">[] = await asSystem(tx => tx.select({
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

export async function projectBookingContext(projectId: string, files: Record<string, string>) {
  const [project] = await asSystem(tx => tx.select({ id: projects.id, settings: projects.settings }).from(projects).where(eq(projects.id, projectId)));
  if (!project) throw new Error("Project no longer exists.");
  const specs = await asSystem(tx => tx.select({ brief: projectSpecs.brief, architecture: projectSpecs.architecture }).from(projectSpecs).where(eq(projectSpecs.projectId, projectId)));
  return { project, specs, required: isZuriBookingProject(project, files, specs) };
}

/** Used by both deployment checks and host serving; unready previews get a disabled booking form. */
export async function checkedProjectDatabase(projectId: string, files: Record<string, string>, environment: DbEnvironment,
  options: { expectedBinding?: ZuriDatabaseBinding | null; requireBinding?: boolean } = {}) {
  const { project, specs, required } = await projectBookingContext(projectId, files);
  if (!required) return { required: false, error: null, config: await readBrowserDatabase(projectId, environment), binding: null } as const;
  const rows = await projectDatabaseRows(projectId, true);
  const selected = selectVerifiedBrowserDatabase(rows, environment, projectId, true);
  const migrations = selected ? await asSystem(tx => tx.select({
    databaseId: databaseMigrations.databaseId, name: databaseMigrations.name, checksum: databaseMigrations.checksum, status: databaseMigrations.status,
  }).from(databaseMigrations).where(eq(databaseMigrations.databaseId, selected.databaseId))) : [];
  const result = assessZuriPublishing({ project, files, specs, environment, databases: rows, migrations, ...options });
  return { required: result.required, error: result.error, config: result.database?.config ?? null, binding: result.binding };
}
