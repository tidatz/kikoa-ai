import { createHash } from "node:crypto";
import { PREVIEW_RELEASE_PREFIX, RELEASE_REVIEW_PREFIX, PRODUCTION_BINDING_PREFIX, REVIEW_CASES, type CaseId } from "../../src/lib/release-review.ts";
import { selectVerifiedBrowserDatabase, type VerifiedBrowserDbRow, type DbEnvironment } from "./browser-db-config.ts";
import { migrationFiles, type MigrationHistory } from "./migration-guard.ts";

const hash = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
    .map(([key,v])=>JSON.stringify(key)+":"+stableJson(v)).join(",") + "}";
  return JSON.stringify(value) ?? "null";
}
const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
export class ReleaseReadinessError extends Error {}

type Candidate = { projectId:string; versionId:string; profile:string | null; spec:unknown; files:Record<string,string> };
export type ManualReleaseReview = { previewId:string; actorId:string; content:string; development:string; cases:CaseId[] };
type Preview = { id:string; projectId:string; versionId:string | null; provider:string; environment:string; status:string; verifiedAt:Date | string | null; url:string | null; logs:unknown };

export const releaseContentFingerprint = (c: Candidate) => hash(c);
function readMarker(logs: unknown, prefix: string): unknown {
  if (!Array.isArray(logs)) return null;
  const line = [...logs].reverse().find(l => typeof l === "string" && l.startsWith(prefix));
  if (!line) return null;
  try { return JSON.parse(line.slice(prefix.length)); } catch { return null; }
}
export function previewMarker(content: string, development: string) {
  return PREVIEW_RELEASE_PREFIX + JSON.stringify({ content, development });
}
export function reviewMarker(review: ManualReleaseReview) {
  return RELEASE_REVIEW_PREFIX + JSON.stringify(review);
}
export function productionMarker(production: string) {
  return PRODUCTION_BINDING_PREFIX + JSON.stringify(production);
}
export function productionFingerprint(logs: unknown) {
  const value = readMarker(logs, PRODUCTION_BINDING_PREFIX);
  return isHash(value) ? value : null;
}
function validCases(cases: unknown): cases is CaseId[] {
  return Array.isArray(cases) && cases.length === REVIEW_CASES.length && REVIEW_CASES.every(c=>cases.includes(c.id));
}
export function readManualReview(logs: unknown): ManualReleaseReview | null {
  const v = readMarker(logs, RELEASE_REVIEW_PREFIX) as ManualReleaseReview | null;
  return v && isId(v.previewId) && typeof v.actorId === "string" && !!v.actorId && isHash(v.content)
    && isHash(v.development) && validCases(v.cases) ? v : null;
}
export function manualReviewFingerprint(logs: unknown) {
  const review = readManualReview(logs);
  return review ? hash(review) : null;
}

export function reviewForPreview(preview: Preview | null | undefined, expected: { projectId:string; versionId:string; content:string; actorId:string; provider:string },
  cases: unknown, development?: string) {
  const marker = preview && readMarker(preview.logs, PREVIEW_RELEASE_PREFIX) as { content?: unknown; development?: unknown } | null;
  if (!preview || !isId(preview.id) || preview.projectId !== expected.projectId || preview.versionId !== expected.versionId ||
    preview.environment !== "preview" || preview.provider !== expected.provider || preview.status !== "live" ||
    !preview.verifiedAt || !Number.isFinite(new Date(preview.verifiedAt).getTime()) || !preview.url ||
    !marker || marker.content !== expected.content || !isHash(marker.development) || (development !== undefined && marker.development !== development)) {
    throw new ReleaseReadinessError("Create and test a fresh backend preview for this exact checkpoint. The preview, hosting provider, approved plan or development database does not match.");
  }
  if (!validCases(cases)) throw new ReleaseReadinessError("Complete every manual backend workflow check before requesting production.");
  return { previewId:preview.id, actorId:expected.actorId, content:expected.content, development:marker.development,
    cases: REVIEW_CASES.map(c=>c.id) } satisfies ManualReleaseReview;
}

export function readyReleaseDatabase(rows: readonly VerifiedBrowserDbRow[], ledger: readonly MigrationHistory[], projectId:string,
  files:Record<string,string>, environment:DbEnvironment, templateRuntime?: unknown) {
  const connection = selectVerifiedBrowserDatabase(rows, environment, projectId, true);
  if (!connection) throw new ReleaseReadinessError(`Connect and verify a separate ${environment} database before deploying this backend.`);
  const ownRows = rows.filter(row => row.projectId === projectId);
  // An explicit isolated pair is required before any public release.
  if (environment === "production" && !selectVerifiedBrowserDatabase(ownRows, "development", projectId, true))
    throw new ReleaseReadinessError("Verify a separate development database first; production cannot use the preview database.");
  let migrations;
  try { migrations = migrationFiles(files); }
  catch (e) { throw new ReleaseReadinessError((e as Error).message); }
  if (!migrations.length) throw new ReleaseReadinessError("This backend checkpoint has no database migrations.");
  const applied = ledger.filter(row=>row.databaseId === connection.databaseId && row.status === "applied");
  if (applied.length !== migrations.length || !migrations.every(m => applied.some(r=>r.name === m.name && r.checksum === m.checksum))) {
    throw new ReleaseReadinessError(`Apply and verify the exact checkpoint migrations in the ${environment} database before deploying.`);
  }
  return { config:connection.config, fingerprint:hash({ environment, databaseId:connection.databaseId, projectRef:connection.projectRef,
    publicKeyHash:hash(connection.config.publicKey), migrations:migrations.map(m=>[m.path,m.checksum]), templateRuntime }) };
}
