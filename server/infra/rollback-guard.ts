import { createHash } from "node:crypto";
import { readTemplateBinding, type TemplateDatabaseBinding } from "./template-publishing.ts";

export type RollbackState = {
  target: { id: string; projectId: string; versionId: string | null; environment: string; status: string;
    provider: string; providerSiteId: string | null; providerDeployId: string | null; verifiedAt: Date | string | null; logs: unknown };
  version: { id: string; projectId: string; files: Record<string, string> } | null;
};
export class RollbackGuardError extends Error {}

function rollbackCheckpoint(state: RollbackState) {
  const { target, version } = state;
  if (!["superseded", "live"].includes(target.status) || target.environment !== "production" || !target.verifiedAt
    || !Number.isFinite(new Date(target.verifiedAt).getTime())) throw new RollbackGuardError("Only previously verified production deployments can be restored.");
  if (!version || version.id !== target.versionId || version.projectId !== target.projectId) throw new RollbackGuardError("The rollback checkpoint is unavailable or belongs to another project.");
  if (!["netlify", "kikoa"].includes(target.provider)) throw new RollbackGuardError("This provider does not support rollback through KIKOA.");
  if (target.provider === "netlify" && (!target.providerSiteId || !target.providerDeployId)) throw new RollbackGuardError("The verified rollback destination is incomplete.");
  return { files: version.files, binding: readTemplateBinding(target.logs), fingerprint: createHash("sha256").update(JSON.stringify(state)).digest("hex") };
}

/** Recheck the historical checkpoint, schema/runtime binding and current write role before provider promotion. */
export async function executeGuardedRollback(deps: {
  load: () => Promise<RollbackState>;
  authorize: (projectId: string) => Promise<unknown>;
  checkDatabase: (projectId: string, files: Record<string, string>, binding: TemplateDatabaseBinding | null) => Promise<{ error: string | null }>;
  promote: (target: RollbackState["target"]) => Promise<unknown>;
  record: (target: RollbackState["target"]) => Promise<unknown>;
}) {
  const state = await deps.load();
  await deps.authorize(state.target.projectId);
  const initial = rollbackCheckpoint(state);
  const checked = await deps.checkDatabase(state.target.projectId, initial.files, initial.binding);
  if (checked.error) throw new RollbackGuardError(checked.error);
  const current = await deps.load();
  await deps.authorize(current.target.projectId);
  if (rollbackCheckpoint(current).fingerprint !== initial.fingerprint) throw new RollbackGuardError("The rollback target changed. Review and confirm it again.");
  await deps.promote(current.target);
  await deps.authorize(current.target.projectId);
  await deps.record(current.target);
  return current.target;
}
