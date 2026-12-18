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
export const readArchitecture = (raw: string, maxTasks: number, needsSystem = false) => {
  const plan = validated(raw, architectureOutput);
  if (needsSystem && (plan.techProfile !== "static-supabase" || !plan.database?.required ||
      !plan.database.tables?.length || !plan.tasks.some(t=>t.files.some(p=>p.endsWith(".sql")))))
    throw new InvalidPlannerOutput("explicit backend needs static-supabase, named database tables and implementation tasks that create SQL migrations; do not substitute static-web");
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
