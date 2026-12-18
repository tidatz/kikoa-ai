import { z } from "zod";
import { normalizePath } from "./files.ts";
import { schedule } from "../ai/policy.ts";

const text = z.string().refine(value => Boolean(value.trim()));
const textList = z.array(text);
const filePath = text.refine(path => {
  try { normalizePath(path); return true; } catch { return false; }
});
const named = z.looseObject({ name: text });
const choice = z.string().trim().min(1).max(600);
// Strip anything not in this shape, including a model-supplied "answer".
const clarification = z.object({
  question: z.string().trim().min(1).max(600),
  why: z.string().trim().min(1).max(600).optional(),
  defaultAssumption: choice,
  options: z.array(choice).min(2).max(4).optional(),
}).refine(c => !c.options || (c.options.includes(c.defaultAssumption)
  && new Set(c.options.map(o => o.toLowerCase())).size === c.options.length),
  { path: ["options"], message: "Use distinct options and include the planned assumption." });
const requirementsOutput = z.looseObject({
  summary: text,
  projectType: text.optional(),
  pages: z.array(z.looseObject({ name: text, path: filePath })).min(1),
  features: z.array(z.looseObject({ name: text, description: text, priority: z.enum(["must", "should", "could"]) })).optional(),
  auth: z.looseObject({ required: z.boolean() }),
  data: z.looseObject({ persistenceRequired: z.boolean(), entities: z.array(named).optional() }),
  // Older minimal outputs did not always include payments; validate the flag when supplied.
  payments: z.looseObject({ required: z.boolean() }).optional(),
  acceptanceCriteria: textList.min(1),
  clarifications: z.array(clarification).max(50).refine(values => new Set(values.map(c => c.question.toLowerCase())).size === values.length, "Use distinct questions.").optional(),
  roles: z.array(z.looseObject({ name: text, permissions: text })).optional(),
  integrations: z.array(z.looseObject({ name: text, required: z.boolean() })).optional(),
});
const workflowContract = z.object({
  action: text,
  page: filePath,
  operation: z.object({
    kind: z.enum(["rpc", "edge"]),
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
    source: filePath,
    input: text,
    success: text,
  }),
  table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  access: text,
  verification: text,
});
const migrationPath = /^supabase\/migrations\/\d+_[a-z0-9_-]+\.sql$/;
const architectureOutput = z.looseObject({
  techProfile: text,
  tasks: z.array(z.looseObject({
    seq: z.number().int().positive().optional(),
    role: z.enum(["frontend", "backend", "database", "integration"]).optional(),
    title: text,
    description: text.optional(),
    files: z.array(filePath).min(1),
  })).min(1),
  files: z.array(z.looseObject({ path: filePath, purpose: text.optional() })).optional(),
  database: z.looseObject({
    required: z.boolean(),
    tables: z.array(z.looseObject({ name: text, columns: textList.optional(), policies: textList.optional() })).optional(),
  }).optional(),
  backend: z.looseObject({
    api: z.array(z.looseObject({ name: text, kind: z.enum(["rest", "rpc", "none"]), description: text.optional() })).optional(),
  }).optional(),
  authStrategy: z.string().optional(),
  workflow: workflowContract.nullish(),
  testing: textList.optional(),
});

class InvalidPlannerOutput extends Error {}
function validated<T>(raw: string, schema: z.ZodType<T>): T {
  const fenced = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  let payload: unknown;
  try { payload = JSON.parse(fenced ? fenced[1] : raw); }
  catch { throw new InvalidPlannerOutput("response must be one valid JSON object"); }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map(issue => issue.path.join(".") || "object"))].slice(0, 6);
    throw new InvalidPlannerOutput("check required fields: " + paths.join(", "));
  }
  return parsed.data;
}
export const readRequirements = (raw: string) => validated(raw, requirementsOutput);
export const readArchitecture = (raw: string, maxTasks: number, needsSystem = false, needsAuth = false, checkManagedProfile = false) => {
  const plan = validated(raw, architectureOutput);
  if (needsSystem || (checkManagedProfile && plan.techProfile === "static-supabase")) {
    const paths = new Set(plan.tasks.flatMap(task=>task.files.map(normalizePath)));
    if (plan.techProfile !== "static-supabase" || !plan.database?.required ||
        !plan.database.tables?.length || ![...paths].some(p=>migrationPath.test(p)))
      throw new InvalidPlannerOutput("explicit backend needs static-supabase, named tables and SQL migration tasks under supabase/migrations; do not substitute static-web");
    const w = plan.workflow;
    if (!w)
      throw new InvalidPlannerOutput("include workflow with page, persisted table, SQL/RPC operation, implementation source, input, success, access and verification");
    const page=normalizePath(w.page), source=normalizePath(w.operation.source);
    const table=plan.database.tables.find(t=>t.name===w.table || t.name==="public."+w.table);
    if (w.operation.kind !== "rpc")
      throw new InvalidPlannerOutput("generic Edge Functions require a separately verified runtime; use a SQL/RPC operation for this managed workflow");
    const validSource = /^[a-z][a-z0-9_]*$/.test(w.operation.name) && migrationPath.test(source);
    if (plan.backend?.api && !plan.backend.api.some(api => api.kind === "rpc" && api.name === w.operation.name))
      throw new InvalidPlannerOutput("backend.api must list the same RPC name as the workflow operation");
    if (!paths.has(page) || !page.endsWith(".html") || !paths.has(source) || !validSource ||
        !table?.columns?.length || !table?.policies?.length)
      throw new InvalidPlannerOutput("workflow must reference a planned HTML page, a planned RPC migration, and a named table with columns and access policies");
    if (needsAuth && (!plan.authStrategy?.trim() || /^(none|n\/?a|not required|no auth|no login|hakuna)(\b|$)/i.test(plan.authStrategy.trim())))
      throw new InvalidPlannerOutput("provide a Supabase Auth strategy, and state which authenticated role may read or change the records");
  }
  return { ...plan, tasks: schedule(plan.tasks, maxTasks) };
};

/** Retry only bad model output once. Unexpected provider/infrastructure errors propagate intact. */
export async function structuredPlanStage<T>(
  stage: "requirements" | "architecture",
  request: (repair?: string) => Promise<{ text: string }>,
  validate: (raw: string) => T,
  onRetry: () => Promise<unknown>,
): Promise<T> {
  const repairReason = (error: unknown) => {
    if (error instanceof InvalidPlannerOutput) return error.message;
    if (error instanceof Error && /output hit the token limit/i.test(error.message)) return "response exceeded the output limit";
    return undefined;
  };
  try { return validate((await request()).text); }
  catch (first) {
    const reason = repairReason(first);
    if (!reason) throw first;
    await onRetry();
    try { return validate((await request(reason)).text); }
    catch (second) {
      if (!repairReason(second)) throw second;
      throw new Error(`Could not prepare a valid ${stage} plan. No build was started. Review the brief and try planning again.`);
    }
  }
}
