import { and, eq, sql, desc } from "drizzle-orm";
import { projectFiles, projectVersions, projects } from "../../db/schema.ts";
import type { Tx } from "../db.ts";
import { sha256 } from "../crypto.ts";
import { bad } from "../http.ts";
import { RESERVED_CONFIG, RESERVED_ROUTER } from "./registry.ts";
import { preserveTemplateBootstrap, templateExportFiles } from "./template-export.ts";

export type FileOp =
  | { op: "write"; path: string; content: string }
  | { op: "patch"; path: string; edits: { find: string; replace: string }[] }
  | { op: "delete"; path: string };

export function normalizePath(p: string) {
  const clean = p.trim().replace(/^\.?\/+/, "").replace(/\\/g, "/");
  if (!clean || clean.includes("..") || clean.startsWith("/") || /[\0<>:"|?*]/.test(clean) || clean.length > 200) {
    throw bad(`Invalid file path: ${p}`);
  }
  return clean;
}

export async function listFiles(tx: Tx, projectId: string) {
  return tx.select().from(projectFiles).where(eq(projectFiles.projectId, projectId)).orderBy(projectFiles.path);
}

export async function filesMap(tx: Tx, projectId: string): Promise<Record<string, string>> {
  const rows = await listFiles(tx, projectId);
  return Object.fromEntries(rows.map((r: any) => [r.path, r.content]));
}

export async function writeFile(tx: Tx, projectId: string, path: string, content: string) {
  const p = normalizePath(path);
  await tx.insert(projectFiles).values({ projectId, path: p, content, sizeBytes: Buffer.byteLength(content), sha: sha256(content) })
    .onConflictDoUpdate({ target: [projectFiles.projectId, projectFiles.path], set: { content, sizeBytes: Buffer.byteLength(content), sha: sha256(content), updatedAt: new Date() } });
}

/**
 * Applies AI file operations as targeted edits. Patches must match exactly once, so the
 * model cannot silently rewrite unrelated code. Returns per-file results.
 */
export async function applyOps(tx: Tx, projectId: string, ops: FileOp[], limits: { maxFiles: number; maxBytes: number }, opts: { allowReserved?: boolean; requireAll?: boolean } = {}) {
  const current: Record<string, string> = Object.assign(Object.create(null), await filesMap(tx, projectId));
  const results: { path: string; op: string; ok: boolean; error?: string }[] = [];
  for (const op of ops) {
    let path: string;
    try { path = normalizePath(op.path); } catch (e) { results.push({ path: op.path, op: op.op, ok: false, error: (e as Error).message }); continue; }
    if (path === RESERVED_ROUTER || (path === RESERVED_CONFIG && !opts.allowReserved)) { results.push({ path, op: op.op, ok: false, error: "reserved file managed by KIKOA" }); continue; }
    if (op.op === "delete") {
      delete current[path];
      results.push({ path, op: "delete", ok: true });
    } else if (op.op === "write") {
      try { current[path] = preserveTemplateBootstrap(path, current[path], op.content); }
      catch (error) { results.push({ path, op: "write", ok: false, error: (error as Error).message }); continue; }
      results.push({ path, op: "write", ok: true });
    } else {
      let content = current[path];
      if (content == null) { results.push({ path, op: "patch", ok: false, error: "file does not exist" }); continue; }
      let failed: string | undefined;
      for (const e of op.edits) {
        let idx = content.indexOf(e.find);
        // AI and non-admin editors see redacted bootstrap comments. Match that
        // source view when needed; restore the original private comment below.
        if (idx < 0) {
          const visible = templateExportFiles({ ...current, [path]: content })[path];
          if (visible.indexOf(e.find) >= 0) { content = visible; idx = content.indexOf(e.find); }
        }
        if (idx < 0) { failed = "search text not found"; break; }
        if (content.indexOf(e.find, idx + 1) >= 0) { failed = "search text matches more than once"; break; }
        content = content.slice(0, idx) + e.replace + content.slice(idx + e.find.length);
      }
      if (failed) { results.push({ path, op: "patch", ok: false, error: failed }); continue; }
      try { current[path] = preserveTemplateBootstrap(path, current[path], content); }
      catch (error) { results.push({ path, op: "patch", ok: false, error: (error as Error).message }); continue; }
      results.push({ path, op: "patch", ok: true });
    }
  }
  const failures = results.filter(r => !r.ok);
  if (opts.requireAll && failures.length) {
    throw bad(`No changes from this step were saved. Could not update: ${failures.slice(0, 3).map(r => r.path).join(", ")}.`);
  }
  const total = Object.values(current).reduce((s, c) => s + Buffer.byteLength(c), 0);
  if (Object.keys(current).length > limits.maxFiles) throw bad(`Project would exceed ${limits.maxFiles} files.`);
  if (total > limits.maxBytes) throw bad(`Project would exceed ${Math.round(limits.maxBytes / 1000)} KB.`);
  for (const path of new Set(results.filter(r => r.ok).map(r => r.path))) {
    if (Object.hasOwn(current, path)) await writeFile(tx, projectId, path, current[path]);
    else await tx.delete(projectFiles).where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)));
  }
  await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
  return results;
}

export async function createCheckpoint(tx: Tx, projectId: string, label: string, jobId?: string) {
  const files = await filesMap(tx, projectId);
  const r: any = await tx.execute(sql`select coalesce(max(number),0)::int as n from project_versions where project_id = ${projectId}`);
  const number = Number((r.rows ?? r)[0].n) + 1;
  const [v] = await tx.insert(projectVersions).values({
    projectId, number, label: label.slice(0, 160), files, fileCount: Object.keys(files).length,
    sizeBytes: Object.values(files).reduce((s, c) => s + Buffer.byteLength(c), 0), jobId: jobId ?? null,
  }).returning();
  await tx.update(projects).set({ currentVersionId: v.id, updatedAt: new Date() }).where(eq(projects.id, projectId));
  return v;
}

export async function restoreCheckpoint(tx: Tx, projectId: string, versionId: string) {
  const [v] = await tx.select().from(projectVersions).where(and(eq(projectVersions.id, versionId), eq(projectVersions.projectId, projectId)));
  if (!v) throw bad("Checkpoint not found.");
  await tx.delete(projectFiles).where(eq(projectFiles.projectId, projectId));
  for (const [path, content] of Object.entries(v.files as Record<string, string>)) await writeFile(tx, projectId, path, content);
  return createCheckpoint(tx, projectId, `Restored checkpoint #${v.number}`);
}

export async function latestVersion(tx: Tx, projectId: string) {
  const [v] = await tx.select().from(projectVersions).where(eq(projectVersions.projectId, projectId)).orderBy(desc(projectVersions.number)).limit(1);
  return v ?? null;
}

/** Parses the delimiter-based file operation format the code agents emit. */
export function parseOps(text: string): { ops: FileOp[]; summary: string } {
  const ops: FileOp[] = [];
  const fileRe = /<<<FILE path="([^"]+)">>>\n?([\s\S]*?)\n?<<<END FILE>>>/g;
  let m: RegExpExecArray | null;
  while ((m = fileRe.exec(text))) ops.push({ op: "write", path: m[1], content: m[2].replace(/\n?$/, "\n") });
  const patchRe = /<<<PATCH path="([^"]+)">>>([\s\S]*?)<<<END PATCH>>>/g;
  while ((m = patchRe.exec(text))) {
    const edits: { find: string; replace: string }[] = [];
    const editRe = /<<<FIND>>>\n?([\s\S]*?)\n?<<<REPLACE>>>\n?([\s\S]*?)\n?<<<END EDIT>>>/g;
    let e: RegExpExecArray | null;
    while ((e = editRe.exec(m[2]))) edits.push({ find: e[1], replace: e[2] });
    if (edits.length) ops.push({ op: "patch", path: m[1], edits });
  }
  const delRe = /<<<DELETE path="([^"]+)">>>/g;
  while ((m = delRe.exec(text))) ops.push({ op: "delete", path: m[1] });
  const summary = text.match(/<<<SUMMARY>>>([\s\S]*?)<<<END SUMMARY>>>/)?.[1]?.trim() ?? "";
  return { ops, summary };
}
