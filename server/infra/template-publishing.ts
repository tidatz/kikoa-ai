import { createHash } from "node:crypto";
import { projectTemplateContracts, templateContract, type FullStackTemplateId, type TemplateProject, type TemplateSpec } from "../engine/template-contracts.ts";
import { selectVerifiedBrowserDatabase, type VerifiedBrowserDbRow, type DbEnvironment } from "./browser-db-config.ts";
import { runtimeEvidenceMatches, type TemplateRuntimeBinding, type TemplateRuntimeEvidence } from "./template-runtime.ts";

export type MigrationRecord = { databaseId: string; name: string; checksum: string; status: string };
export type TemplateDatabaseBinding = {
  databaseId: string; projectRef: string; environment: DbEnvironment;
  migrations: { path: string; checksum: string }[];
  templateId?: FullStackTemplateId;
  runtime?: TemplateRuntimeBinding;
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const BINDING_PREFIX = "KIKOA_TEMPLATE_DATABASE_BINDING ";
const LEGACY_BINDING_PREFIX = "KIKOA_ZURI_DATABASE_BINDING ";

export function templateMigrationManifest(files: Record<string, string>) {
  return Object.keys(files).filter(path => path.startsWith("supabase/migrations/") && path.endsWith(".sql"))
    .sort().map(path => ({ path, checksum: digest(files[path]) }));
}

export function templateBindingLog(binding: TemplateDatabaseBinding) {
  return (binding.templateId ? BINDING_PREFIX : LEGACY_BINDING_PREFIX) + JSON.stringify(binding);
}

/** Existing Zuri receipts keep working when the general template guard is introduced. */
export function readTemplateBinding(logs: unknown): TemplateDatabaseBinding | null {
  if (!Array.isArray(logs)) return null;
  const line = [...logs].reverse().find(value => typeof value === "string"
    && (value.startsWith(BINDING_PREFIX) || value.startsWith(LEGACY_BINDING_PREFIX)));
  if (!line) return null;
  try {
    const value = JSON.parse(line.slice(line.startsWith(BINDING_PREFIX) ? BINDING_PREFIX.length : LEGACY_BINDING_PREFIX.length));
    if (typeof value.databaseId !== "string" || !/^[a-z0-9]{20}$/.test(value.projectRef)
      || !["development", "production"].includes(value.environment) || !Array.isArray(value.migrations)
      || !value.migrations.every((entry: any) => typeof entry.path === "string" && /^[a-f0-9]{64}$/.test(entry.checksum))
      || (value.templateId !== undefined && !templateContract(value.templateId))) return null;
    return value;
  } catch { return null; }
}

export type TemplateDatabaseInput = {
  project: TemplateProject; files: Record<string, string>; specs?: readonly TemplateSpec[];
  environment: DbEnvironment; databases: readonly VerifiedBrowserDbRow[]; migrations: readonly MigrationRecord[];
};

/** Database-only prerequisite for installing a backend; public deployment uses assessTemplatePublishing below. */
export function assessTemplateDatabase(input: TemplateDatabaseInput) {
  const { project, files, environment } = input;
  const contracts = projectTemplateContracts(project, files, input.specs);
  if (!contracts.length) return { required: false, error: null, code: null, database: null, binding: null, contract: null } as const;
  const contract = contracts[0];
  const fail = (error: string, code: string = "template_not_ready") => ({ required: true, error, code, database: null, binding: null, contract } as const);
  if (contracts.length !== 1) return fail("This checkpoint contains conflicting starter backend contracts. Keep one complete template contract before publishing.");
  if (contract.requiredFiles.some(path => !files[path]?.trim())) {
    return fail(`${contract.name} is missing required ${contract.id === "zuri" ? "booking" : "backend"} files or its database migration. Restore the full-stack starter before publishing.`);
  }
  const database = selectVerifiedBrowserDatabase(input.databases, environment, project.id, true);
  if (!database) return fail(`Connect and verify a separate ${environment} Supabase database. Development and production must not share a Supabase project.`);
  const migrations = templateMigrationManifest(files);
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
  const binding: TemplateDatabaseBinding = { databaseId: database.databaseId, projectRef: database.projectRef, environment, migrations,
    ...(contract.id !== "zuri" ? { templateId: contract.id } : {}),
  };
  return { required: true, error: null, code: null, database, binding, contract } as const;
}

export function assessTemplatePublishing(input: TemplateDatabaseInput & {
  expectedBinding?: TemplateDatabaseBinding | null; requireBinding?: boolean; runtimeEvidence?: TemplateRuntimeEvidence | null; now?: number;
}) {
  const base = assessTemplateDatabase(input);
  if (!base.required || base.error !== null || !base.database || !base.binding || !base.contract) return base;
  const { contract, database } = base;
  const fail = (error: string, code = "template_not_ready") => ({ required: true, error, code, database: null, binding: null, contract } as const);
  if (contract.runtime && !runtimeEvidenceMatches({
    templateId: contract.id, databaseId: database.databaseId, projectRef: database.projectRef, environment: input.environment, files: input.files,
  }, input.runtimeEvidence, input.now)) {
    return fail("Deploy and verify the exact Payline server function, payment-provider configuration and signed-webhook configuration before publishing.", "runtime_unverified");
  }
  const binding: TemplateDatabaseBinding = { ...base.binding,
    ...(contract.runtime ? { runtime: input.runtimeEvidence!.binding } : {}),
  };
  if (input.requireBinding && !input.expectedBinding) return fail("The template database was not recorded by this deployment's checks. Create and approve a new deployment.");
  if (input.expectedBinding && JSON.stringify(input.expectedBinding) !== JSON.stringify(binding)) {
    return fail("The template database, migration files or runtime changed after deployment checks. Create and approve a new deployment.");
  }
  return { required: true, error: null, code: null, database, binding, contract } as const;
}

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
