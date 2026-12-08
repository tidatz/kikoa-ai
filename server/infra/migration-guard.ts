import { createHash } from "node:crypto";
import { selectVerifiedBrowserDatabase, type VerifiedBrowserDbRow, type DbEnvironment } from "./browser-db-config.ts";

export type MigrationFile = { path: string; name: string; checksum: string; sql: string; destructive: boolean };
export type MigrationHistory = { databaseId: string; name: string; checksum: string; status: string };
export type MigrationJob = { userId: string; projectId: string | null; databaseId: string; approvalId?: string };
export type MigrationApproval = {
  id: string; userId: string; projectId: string | null; kind: string; status: string;
  expiresAt: Date | string; payloadHash: string; payload: unknown;
};
export type MigrationState = {
  database: VerifiedBrowserDbRow | null | undefined; databases: readonly VerifiedBrowserDbRow[];
  files: Record<string, string>; applied: readonly MigrationHistory[]; approval?: MigrationApproval | null; dedicatedProject?: boolean;
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function isDestructive(sql: string) {
  return /\b(drop\s+(table|schema|column|database)|truncate\b|delete\s+from\b|alter\s+table[\s\S]*?\bdrop\b)/i.test(sql);
}

export function migrationFiles(files: Record<string, string>): MigrationFile[] {
  const migrations = Object.keys(files).filter(path => path.startsWith("supabase/migrations/") && path.endsWith(".sql"))
    .sort().map(path => ({ path, name: path.split("/").at(-1)!, checksum: digest(files[path]), sql: files[path], destructive: isDestructive(files[path]) }));
  if (new Set(migrations.map(migration => migration.name)).size !== migrations.length) throw new Error("Migration filenames must be unique.");
  return migrations;
}

/** Literal key order matches createApproval's JSON hash; matching also tolerates PostgreSQL JSONB key reordering. */
export function migrationApprovalPayload(userId: string, database: VerifiedBrowserDbRow, migrations: readonly MigrationFile[], dedicatedProject = false) {
  return {
    databaseId: database.id,
    databaseRef: database.externalRef!,
    dedicatedProject,
    environment: database.environment as DbEnvironment,
    migrations: migrations.map(({ path, name, checksum }) => ({ checksum, name, path })),
    projectId: database.projectId,
    userId,
  };
}
export type MigrationPayload = ReturnType<typeof migrationApprovalPayload>;
export const migrationApprovalHash = (payload: MigrationPayload) => digest(JSON.stringify(payload));

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function migrationApprovalMatches(approval: MigrationApproval | null | undefined, payload: MigrationPayload, now = Date.now()) {
  return !!approval && approval.kind === "destructive_migration" && approval.status === "approved"
    && approval.userId === payload.userId && approval.projectId === payload.projectId
    && Number.isFinite(new Date(approval.expiresAt).getTime()) && new Date(approval.expiresAt).getTime() > now
    && approval.payloadHash === migrationApprovalHash(payload) && canonicalJson(approval.payload) === canonicalJson(payload);
}

export function assertMigrationTarget(payload: MigrationPayload, databases: readonly VerifiedBrowserDbRow[]) {
  const selected = selectVerifiedBrowserDatabase(databases, payload.environment, payload.projectId, payload.dedicatedProject);
  if (!selected || selected.databaseId !== payload.databaseId || selected.projectRef !== payload.databaseRef) {
    throw new Error("The migration database changed or is shared with another project or environment. Review the database connection first.");
  }
}

export function prepareMigrationPlan(job: MigrationJob, state: MigrationState) {
  const database = state.database;
  if (!job.projectId || !database || database.id !== job.databaseId || database.projectId !== job.projectId) {
    throw new Error("The database does not belong to this migration job's project.");
  }
  if (!["development", "production"].includes(database.environment)) throw new Error("Invalid database environment.");
  const selected = selectVerifiedBrowserDatabase(state.databases, database.environment as DbEnvironment, job.projectId, state.dedicatedProject);
  if (!selected || selected.databaseId !== database.id || selected.projectRef !== database.externalRef) {
    throw new Error("Use a verified Supabase database dedicated to this project and environment before applying migrations.");
  }
  const migrations = migrationFiles(state.files);
  const applied = state.applied.filter(migration => migration.databaseId === database.id && migration.status === "applied");
  for (const previous of applied) {
    const current = migrations.find(migration => migration.name === previous.name);
    if (!current) throw new Error(`Applied migration ${previous.name} is missing. Restore the complete migration history before continuing.`);
    if (current.checksum !== previous.checksum) throw new Error(`Applied migration ${previous.name} changed. Restore its original SQL and create a new migration.`);
  }
  const pending = migrations.filter(migration => !applied.some(previous => previous.name === migration.name));
  return { database, payload: migrationApprovalPayload(job.userId, database, migrations, state.dedicatedProject), pending };
}

/** The worker supplies real adapters; tests exercise this same execution boundary without provider calls. */
export async function executeGuardedMigrations(job: MigrationJob, deps: {
  authorizeAdmin: () => Promise<unknown>;
  loadState: () => Promise<MigrationState>;
  validateTarget: (payload: MigrationPayload) => Promise<unknown>;
  consumeApproval: (approvalId: string, payload: MigrationPayload) => Promise<boolean>;
  pending: (migration: MigrationFile) => Promise<unknown>;
  stage: (migration: MigrationFile) => Promise<unknown>;
  execute: (migration: MigrationFile, payload: MigrationPayload) => Promise<unknown>;
  applied: (migration: MigrationFile) => Promise<unknown>;
  failed: (migration: MigrationFile, error: Error) => Promise<unknown>;
}) {
  if (!job.projectId) throw new Error("A project is required to apply migrations.");
  // A permission granted when queued can have been revoked before a worker starts.
  await deps.authorizeAdmin();
  const state = await deps.loadState();
  const plan = prepareMigrationPlan(job, state);
  if (!plan.pending.length) return { applied: [] as string[] };
  const destructive = plan.pending.filter(migration => migration.destructive);
  if (destructive.length && !job.approvalId) {
    // Preflight the whole batch: do not apply preceding additive files while an approval is still needed.
    for (const migration of destructive) await deps.pending(migration);
    return { ok: false, error: "The pending destructive migrations need your approval before any SQL is applied.", needsApproval: destructive.map(migration => migration.name).join(", ") };
  }
  if (job.approvalId) {
    if (state.approval?.id !== job.approvalId || !migrationApprovalMatches(state.approval, plan.payload)) {
      throw new Error("Migration approval is expired or no longer matches this user, project, database and exact SQL files. Review a new approval.");
    }
    await deps.authorizeAdmin();
    await deps.validateTarget(plan.payload);
    if (!await deps.consumeApproval(job.approvalId, plan.payload)) throw new Error("Migration approval expired or was already used.");
  }
  const done: string[] = [];
  for (const migration of plan.pending) {
    // Recheck access and destination before every provider write, including long multi-file batches.
    await deps.authorizeAdmin();
    await deps.validateTarget(plan.payload);
    await deps.stage(migration);
    try {
      await deps.execute(migration, plan.payload);
      await deps.applied(migration);
      done.push(migration.name);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      await deps.failed(migration, error);
      return { ok: false, error: `${migration.name} failed: ${error.message}` };
    }
  }
  return { applied: done };
}
