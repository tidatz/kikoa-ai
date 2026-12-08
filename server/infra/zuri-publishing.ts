import { createHash } from "node:crypto";
import { ZURI_MIGRATION } from "../engine/zuri-booking.ts";
import { selectVerifiedBrowserDatabase, type VerifiedBrowserDbRow, type DbEnvironment } from "./browser-db-config.ts";

type Project = { id: string; settings?: unknown };
type Spec = { brief?: unknown; architecture?: unknown };
export type MigrationRecord = { databaseId: string; name: string; checksum: string; status: string };
export type ZuriDatabaseBinding = {
  databaseId: string; projectRef: string; environment: DbEnvironment;
  migrations: { path: string; checksum: string }[];
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const BINDING_PREFIX = "KIKOA_ZURI_DATABASE_BINDING ";

/** The copied starter identity is server-owned, so deleting/renaming generated files cannot remove the gate. */
export function isZuriBookingProject(project: Project, files: Record<string, string>, specs: readonly Spec[] = []) {
  const starter = (project.settings as { starter?: { id?: string; backend?: string } } | null)?.starter;
  if (starter?.id === "zuri" && starter.backend === "booking-requests") return true;
  if (specs.some(spec => (spec.brief as { entryTemplate?: string } | null)?.entryTemplate === "zuri"
    && (spec.architecture as { database?: { required?: boolean } } | null)?.database?.required === true)) return true;
  return Object.hasOwn(files, ZURI_MIGRATION) || Object.values(files).some(content => /\bzuri_request_booking\b/.test(content));
}

export function zuriMigrationManifest(files: Record<string, string>) {
  return Object.keys(files).filter(path => path.startsWith("supabase/migrations/") && path.endsWith(".sql"))
    .sort().map(path => ({ path, checksum: digest(files[path]) }));
}

/** A deployment's exact database and schema identity, without credentials or guest data. */
export function zuriBindingLog(binding: ZuriDatabaseBinding) {
  return BINDING_PREFIX + JSON.stringify(binding);
}

export function readZuriBinding(logs: unknown): ZuriDatabaseBinding | null {
  if (!Array.isArray(logs)) return null;
  const line = [...logs].reverse().find(value => typeof value === "string" && value.startsWith(BINDING_PREFIX));
  if (!line) return null;
  try {
    const value = JSON.parse(line.slice(BINDING_PREFIX.length));
    if (typeof value.databaseId !== "string" || !/^[a-z0-9]{20}$/.test(value.projectRef)
      || !["development", "production"].includes(value.environment) || !Array.isArray(value.migrations)
      || !value.migrations.every((entry: any) => typeof entry.path === "string" && /^[a-f0-9]{64}$/.test(entry.checksum))) return null;
    return value;
  } catch { return null; }
}

export function assessZuriPublishing(input: {
  project: Project; files: Record<string, string>; specs?: readonly Spec[];
  environment: DbEnvironment; databases: readonly VerifiedBrowserDbRow[]; migrations: readonly MigrationRecord[];
  expectedBinding?: ZuriDatabaseBinding | null; requireBinding?: boolean;
}) {
  const { project, files, environment } = input;
  const required = isZuriBookingProject(project, files, input.specs);
  if (!required) return { required: false, error: null, database: null, binding: null } as const;
  const fail = (error: string) => ({ required: true, error, database: null, binding: null } as const);
  if (!files[ZURI_MIGRATION]?.trim() || !files["booking.js"]?.trim() || !files["index.html"]?.trim()) {
    return fail("Zuri Stays is missing required booking files or its booking migration. Restore the full-stack starter before publishing.");
  }
  const database = selectVerifiedBrowserDatabase(input.databases, environment, project.id, true);
  if (!database) return fail(`Connect and verify a separate ${environment} Supabase database. Development and production must not share a Supabase project.`);
  const migrations = zuriMigrationManifest(files);
  const names = migrations.map(migration => migration.path.split("/").at(-1)!);
  if (new Set(names).size !== names.length) return fail("Migration names must be unique; two migration paths use the same filename.");
  if (input.migrations.some(applied => applied.databaseId === database.databaseId && applied.status === "applied" && !names.includes(applied.name))) {
    return fail("The database contains applied migrations absent from this checkpoint. Restore the complete migration history and create a new deployment.");
  }
  for (const migration of migrations) {
    if (!input.migrations.some(applied => applied.databaseId === database.databaseId
      && applied.name === migration.path.split("/").at(-1) && applied.status === "applied" && applied.checksum === migration.checksum)) {
      return fail(`Apply the exact checkpoint migration ${migration.path} to the ${environment} database before publishing.`);
    }
  }
  const binding: ZuriDatabaseBinding = { databaseId: database.databaseId, projectRef: database.projectRef, environment, migrations };
  if (input.requireBinding && !input.expectedBinding) return fail("The booking database was not recorded by this deployment's checks. Create and approve a new deployment.");
  if (input.expectedBinding && JSON.stringify(input.expectedBinding) !== JSON.stringify(binding)) {
    return fail("The booking database or migration files changed after deployment checks. Create and approve a new deployment.");
  }
  return { required: true, error: null, database, binding } as const;
}

/** Check the approval immediately before its atomic consumption, not only when the user clicks Approve. */
export function productionApprovalMatches(
  approval: { status: string; kind: string; userId: string; projectId: string | null; expiresAt: Date | string; payloadHash: string } | null | undefined,
  deployment: { userId: string; projectId: string },
  expectedPayloadHash: string,
  now = Date.now(),
) {
  return !!approval && approval.status === "approved" && approval.kind === "production_deploy"
    && approval.userId === deployment.userId && approval.projectId === deployment.projectId
    && Number.isFinite(new Date(approval.expiresAt).getTime()) && new Date(approval.expiresAt).getTime() > now
    && approval.payloadHash === expectedPayloadHash;
}
