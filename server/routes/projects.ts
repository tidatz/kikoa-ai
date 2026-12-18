import { modes, workspaceAction } from "../../src/lib/message-mode.ts";
import { socialFeatures } from "../engine/social.ts";
import { createHash, randomUUID } from "node:crypto";
import { changedPlanAnswers, completePlanAnswers } from "../../src/lib/plan-answers.ts";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getStore } from "@netlify/blobs";
import {
  projects, projectSpecs, conversations, messages, jobRuns, tasks, projectFiles, projectVersions, testRuns, buildRuns,
  deployments, databases, domains, coinAccounts,
} from "../../db/schema.ts";
import { asSystem, asUser } from "../db.ts";
import { body, ok, bad, conflict, forbidden, notFound, payment } from "../http.ts";
import { userOf, type AuthUser } from "../auth.ts";
import { projectFor, projectVisibleTo, slugify } from "../access.ts";
import { enqueueJob, triggerWorker } from "../jobs.ts";
import { getSetting } from "../settings.ts";
import { entitlements, coinsUsedSince, hasFeature } from "../billing/entitlements.ts";
import { applyOps, filesMap, restoreCheckpoint, createCheckpoint, normalizePath } from "../engine/files.ts";
import { manualAcceptanceChecks, runStaticChecks, summarize } from "../engine/qa.ts";
import { templateExportFiles, templateFileContent } from "../engine/template-export.ts";
import { needsBrowserRouter, withBrowserRuntime } from "../infra/browser-router.ts";
import { browserDbModule } from "../infra/browser-db-config.ts";
import { RESERVED_CONFIG, RESERVED_ROUTER, profileById } from "../engine/registry.ts";
import { attachmentType, isImageType, isTextType, validAttachmentBytes } from "../attachment-format.ts";
import { resolveReferences } from "../attachments.ts";
import { attachmentPath, BUILDER_DOCUMENT_BYTE_LIMIT, BUILDER_IMAGE_BYTE_LIMIT, BUILDER_PROMPT_LIMIT, BUILDER_REFERENCE_LIMIT } from "../../src/lib/attachment-limits.ts";
import { sign, randomToken } from "../crypto.ts";
import { rateLimit } from "../ratelimit.ts";
import { syncToGitHub } from "../infra/github.ts";
import { sandboxStatus } from "../infra/sandbox.ts";
import { audit } from "../audit.ts";

type Env = { Variables: { user: AuthUser } };
export const projectRoutes = new Hono<Env>();
const origin = (c: any) => new URL(c.req.url).origin;
const idem = (c: any) => c.req.header("idempotency-key")?.slice(0, 80) ?? null;
const stableUuid = (hex: string) => hex.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-a$4-$5");
const publicJob = (job: typeof jobRuns.$inferSelect) => {
  const { attachmentKeys, ...visibleInput } = (job.input ?? {}) as Record<string, unknown>;
  return { ...job, input: visibleInput };
};

/* ---------------------------------------------------------------- me & dashboard */

projectRoutes.get("/me", async (c) => {
  const u = userOf(c);
  const data = await asUser(u.id, async (tx) => {
    const ent = await entitlements(tx, u.id);
    const [acct] = await tx.select().from(coinAccounts).where(eq(coinAccounts.userId, u.id));
    return {
      user: u, plan: ent.plan, planState: ent.state, subscription: ent.subscription, dailyCap: ent.dailyCap, monthlyCap: ent.monthlyCap,
      features: ent.features, balance: acct?.balance ?? 0,
      usedToday: await coinsUsedSince(tx, u.id, "day"),
      usedThisPeriod: ent.subscription?.currentPeriodStart ? await coinsUsedSince(tx, u.id, new Date(ent.subscription.currentPeriodStart)) : 0,
    };
  });
  return ok(c, data);
});

projectRoutes.get("/dashboard", async (c) => {
  const u = userOf(c);
  const data = await asUser(u.id, async (tx) => {
    const all = await tx.select({ id: projects.id, name: projects.name, status: projects.status, statusDetail: projects.statusDetail, techProfile: projects.techProfile, updatedAt: projects.updatedAt, slug: projects.slug })
      .from(projects).where(projectVisibleTo(tx, u.id)).orderBy(desc(projects.updatedAt));
    const ids = all.map((p: any) => p.id);
    const recentJobs = ids.length ? await tx.select({ id: jobRuns.id, projectId: jobRuns.projectId, kind: jobRuns.kind, status: jobRuns.status, stage: jobRuns.stage, createdAt: jobRuns.createdAt, finishedAt: jobRuns.finishedAt, error: jobRuns.error })
      .from(jobRuns).where(inArray(jobRuns.projectId, ids)).orderBy(desc(jobRuns.createdAt)).limit(8) : [];
    const deps = ids.length ? await tx.select({ id: deployments.id, projectId: deployments.projectId, provider: deployments.provider, environment: deployments.environment, status: deployments.status, url: deployments.url, createdAt: deployments.createdAt })
      .from(deployments).where(inArray(deployments.projectId, ids)).orderBy(desc(deployments.createdAt)).limit(8) : [];
    const doms = await tx.select({ id: domains.id, hostname: domains.hostname, status: domains.status, sslStatus: domains.sslStatus, projectId: domains.projectId }).from(domains).where(eq(domains.ownerId, u.id));
    const monthly: any = await tx.execute(sql`select to_char(date_trunc('day', created_at at time zone 'Africa/Dar_es_Salaam'), 'YYYY-MM-DD') as day, (-sum(amount))::int as coins
      from coin_transactions where user_id = ${u.id} and type in ('charge','refund') and created_at > now() - interval '30 days' group by 1 order by 1`);
    return {
      projects: all.slice(0, 6), totals: {
        projects: all.length,
        active: all.filter((p: any) => ["planning", "plan_ready", "building", "integrating", "testing", "fixing", "ready_for_review"].includes(p.status)).length,
        published: all.filter((p: any) => p.status === "published").length,
      },
      recentJobs, deployments: deps, domains: doms, usageByDay: monthly.rows ?? monthly,
    };
  });
  return ok(c, data);
});

projectRoutes.get("/estimate", async (c) => {
  const pricing = await getSetting("ai.pricing");
  return ok(c, pricing);
});

/* ---------------------------------------------------------------- uploads */

const ReferenceInput = z.array(z.object({ key: z.string().max(200).optional(), url: z.string().url().max(500).optional() })
  .refine(r => Boolean(r.key) !== Boolean(r.url), "Choose one file or URL for each reference."))
  .max(BUILDER_REFERENCE_LIMIT).default([]);

projectRoutes.post("/uploads", rateLimit("upload", 20, 60_000), bodyLimit({
  maxSize: BUILDER_IMAGE_BYTE_LIMIT + 32_768,
  onError: c => c.json({ ok: false, error: { code: "upload_too_large", message: "Images must be 3 MB or less and other files 1 MB or less." } }, 413),
}), async (c) => {
  const u = userOf(c);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || form?.getAll("file").length !== 1) throw bad("Attach one file per upload.");
  const suppliedPath = form.get("relativePath");
  if (suppliedPath != null && typeof suppliedPath !== "string") throw bad("The attachment path is invalid.");
  const name = attachmentPath(suppliedPath || file.name);
  if (!name || name.split("/").at(-1) !== file.name) throw bad("The attachment name or folder path is invalid or excluded.");

  const type = attachmentType(name, file.type);
  const image = isImageType(type);
  const text = isTextType(type);
  if (!text && !image && type !== "application/pdf") throw bad("Attach a PNG, JPEG, WebP, GIF, PDF, or supported UTF-8 text or source file. ZIP and Office files are not supported.");
  if (file.size > (image ? BUILDER_IMAGE_BYTE_LIMIT : BUILDER_DOCUMENT_BYTE_LIMIT)) throw bad(image ? "Images must be 3 MB or less." : "Documents must be 1 MB or less.");
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!validAttachmentBytes(bytes, type)) throw bad("The uploaded file is empty, not UTF-8, or does not match its declared format.");
  const key = `${u.id}/${randomToken(12)}`;
  await getStore("kikoa-uploads").set(key, new Blob([new Uint8Array(bytes)]), { metadata: { name, type, size: file.size } });
  return ok(c, { key, name, type, size: file.size, kind: image ? "image" : text ? "text" : "pdf" }, 201);
});

/* ---------------------------------------------------------------- projects */

projectRoutes.get("/projects", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, (tx) => tx.select({
    id: projects.id, name: projects.name, slug: projects.slug, description: projects.description, status: projects.status, statusDetail: projects.statusDetail,
    projectType: projects.projectType, techProfile: projects.techProfile, orgId: projects.orgId, ownerId: projects.ownerId, updatedAt: projects.updatedAt, createdAt: projects.createdAt,
  }).from(projects).where(projectVisibleTo(tx, u.id)).orderBy(desc(projects.updatedAt)));
  return ok(c, list);
});

const NewProject = z.object({
  name: z.string().trim().min(2).max(80),
  idea: z.string().trim().min(20, "Describe the idea in at least 20 characters.").max(BUILDER_PROMPT_LIMIT),
  projectType: z.string().max(60).optional(),
  orgId: z.string().uuid().optional(),
  entryId: z.string().uuid().optional(),
  entryTemplate: z.enum(["soko","flowdesk","zuri","stockroom","relay","payline","baraza"]).optional(),
  entryMaxCoins: z.number().int().nonnegative().max(100000).optional(),
  references: ReferenceInput,
});

projectRoutes.post("/projects", rateLimit("create-project", 10, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, NewProject);
  // Stable, tenant-scoped ID: retries cannot create a second project or use a different account's draft.
  const entryHash = input.entryId ? createHash("sha256").update(JSON.stringify([u.id, input.entryId])).digest("hex") : null;
  const entryProjectId = entryHash ? stableUuid(entryHash) : null;
  const key = entryProjectId ? `entry-${entryProjectId}` : idem(c);
  // Once a first send has already saved the same draft, retrying shouldn't depend
  // on an old client's attachment list or on a network reference still being available.
  if (entryProjectId) {
    const prior = await asUser(u.id, async (tx) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, entryProjectId), eq(projects.ownerId, u.id)));
      if (!project) return null;
      const [job] = await tx.select({ id: jobRuns.id }).from(jobRuns).where(and(eq(jobRuns.projectId, project.id), eq(jobRuns.idempotencyKey, key!)));
      return job ? { project, jobId: job.id } : null;
    });
    if (prior) return ok(c, prior);
  }
  const pricing = await getSetting("ai.pricing");
  const attachments = await resolveReferences(u.id, input.references);
  const { project, spec } = await asUser(u.id, async (tx) => {
    if (entryProjectId) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${u.id}, 0))`);
      const [existing] = await tx.select().from(projects).where(and(eq(projects.id, entryProjectId), eq(projects.ownerId, u.id)));
      if (existing) {
        const [saved] = await tx.select().from(projectSpecs).where(and(eq(projectSpecs.projectId, existing.id), eq(projectSpecs.version, 1)));
        if (!saved) throw conflict("The initial project specification is unavailable.");
        const approved = (saved.brief as any)?.entryMaxCoins;
        if (typeof approved === "number" && approved < pricing.plan + pricing.build) throw conflict("AI Coin prices changed. Review the current price before starting a new draft.");
        return { project: existing, spec: saved };
      }
    }
    const ent = await entitlements(tx, u.id);
    const r: any = await tx.execute(sql`select count(*)::int as n from projects where owner_id = ${u.id}`);
    const count = Number((r.rows ?? r)[0].n);
    if (ent.plan.maxProjects != null && count >= ent.plan.maxProjects) throw payment(`Your ${ent.plan.name} package allows ${ent.plan.maxProjects} projects. Upgrade or remove a project.`);
    if (input.orgId && !hasFeature(ent, "teams")) throw forbidden("Team workspaces are part of the Business package.");
    if (entryProjectId && input.entryMaxCoins !== undefined && input.entryMaxCoins < pricing.plan + pricing.build) throw conflict("AI Coin prices changed. Reload this page to see the current price.");
    // A first prompt can include both planning and building. Check affordability
    // before allocating a project slot. The reservation still locks the balance.
    if (entryProjectId) {
      const needed = pricing.plan + (input.entryMaxCoins === undefined ? 0 : pricing.build);
      const [wallet] = await tx.select({balance:coinAccounts.balance}).from(coinAccounts).where(eq(coinAccounts.userId,u.id));
      const balance = wallet?.balance ?? 0;
      if (balance < needed) throw payment(`This project needs ${needed} AI Coins. Your balance is ${balance}.`, {reason:"balance",needed,balance});
    }
    const [project] = await tx.insert(projects).values({
      ...(entryProjectId ? { id: entryProjectId } : {}),
      ownerId: u.id, orgId: input.orgId ?? null, name: input.name, slug: `${slugify(input.name)}-${randomToken(3)}`,
      description: input.idea.slice(0, 280), status: "draft",
    }).returning();
    const [conv] = await tx.insert(conversations).values({ projectId: project.id }).returning();
    await tx.insert(messages).values({ conversationId: conv.id, projectId: project.id, role: "user", content: input.idea });
    const [spec] = await tx.insert(projectSpecs).values({ projectId: project.id, version: 1, brief: { idea: input.idea, projectType: input.projectType ?? null, entryTemplate: input.entryTemplate ?? null, entryMaxCoins: input.entryMaxCoins ?? null, references: attachments.references, attachmentKeys: attachments.mediaKeys, imageCount: attachments.images.length, documentCount: attachments.documents.length } }).returning();
    return { project, spec };
  });
  if (entryProjectId) {
    const [existingJob] = await asUser(u.id, (tx) => tx.select().from(jobRuns).where(and(eq(jobRuns.projectId, entryProjectId), eq(jobRuns.idempotencyKey, key!))));
    if (existingJob) return ok(c, { project, jobId: existingJob.id }, 200);
  }
  const { job } = await enqueueJob({ userId: u.id, projectId: project.id, kind: "plan", input: { specId: spec.id, ...(entryProjectId ? { entryOrigin: origin(c), planPrice: pricing.plan } : {}) }, idempotencyKey: key, coins: pricing.plan, reason: `Plan: ${project.name}`, origin: origin(c) })
    .catch(async (e) => {
      if (entryProjectId) {
        const [prior] = await asUser(u.id, (tx) => tx.select().from(jobRuns).where(and(eq(jobRuns.projectId, entryProjectId), eq(jobRuns.idempotencyKey, key!))));
        if (prior && prior.status !== "cancelled") return { job: prior };
      }
      await asSystem((tx) => tx.update(projects).set({ status: "blocked", statusDetail: (e as Error).message }).where(eq(projects.id, project.id)));
      if (entryProjectId) {
        const [prior] = await asUser(u.id, (tx) => tx.select().from(jobRuns).where(and(eq(jobRuns.projectId, entryProjectId), eq(jobRuns.idempotencyKey, key!))));
        if (prior) return { job: prior };
      }
      throw e;
    });
  return ok(c, { project, jobId: job.id }, 201);
});

projectRoutes.get("/projects/:id", async (c) => {
  const u = userOf(c);
  const data = await asUser(u.id, async (tx) => {
    const { project, level } = await projectFor(tx, u.id, c.req.param("id"));
    const [spec] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId, project.id)).orderBy(desc(projectSpecs.version)).limit(1);
    const jobs = await tx.select().from(jobRuns).where(eq(jobRuns.projectId, project.id)).orderBy(desc(jobRuns.createdAt)).limit(15);
    const files = await tx.select({ path: projectFiles.path, sizeBytes: projectFiles.sizeBytes, updatedAt: projectFiles.updatedAt }).from(projectFiles).where(eq(projectFiles.projectId, project.id)).orderBy(asc(projectFiles.path));
    const versions = await tx.select({ id: projectVersions.id, number: projectVersions.number, label: projectVersions.label, fileCount: projectVersions.fileCount, sizeBytes: projectVersions.sizeBytes, createdAt: projectVersions.createdAt })
      .from(projectVersions).where(eq(projectVersions.projectId, project.id)).orderBy(desc(projectVersions.number)).limit(30);
    const [latestTest] = await tx.select().from(testRuns).where(eq(testRuns.projectId, project.id)).orderBy(desc(testRuns.createdAt)).limit(1);
    const dbs = await tx.select({ id: databases.id, environment: databases.environment, status: databases.status, provider: databases.provider }).from(databases).where(eq(databases.projectId, project.id));
    const activeJob = jobs.find((j: any) => ["queued", "running"].includes(j.status)) ?? null;
    const jobTasks = activeJob ?? jobs.find((j: any) => j.kind === "build")
      ? await tx.select().from(tasks).where(eq(tasks.jobId, (activeJob ?? jobs.find((j: any) => j.kind === "build")).id)).orderBy(asc(tasks.seq)) : [];
    const spec2 = spec ? { ...spec, brief: { ...(spec.brief as any), images: undefined, documents: undefined, attachmentKeys: undefined,
      imageCount: (spec.brief as any).imageCount ?? ((spec.brief as any).images ?? []).length } } : null;
    return { project, access: level, spec: spec2, jobs: jobs.map(publicJob), activeJob: activeJob ? publicJob(activeJob) : null, tasks: jobTasks, files, versions, latestTest: latestTest ?? null, databases: dbs, profile: profileById(project.techProfile) };
  });
  return ok(c, data);
});

projectRoutes.patch("/projects/:id/instructions", async c=>{
  const u=userOf(c);
  const input=await body(c,z.object({previous:z.string().max(2400),text:z.string().trim().max(2400)}));
  await asUser(u.id,async tx=>{
    const {project}=await projectFor(tx,u.id,c.req.param("id"),"admin");
    const [written]=await tx.update(projects).set({
      settings:sql`jsonb_set(coalesce(${projects.settings},'{}'::jsonb),'{instructions}',to_jsonb(${input.text}::text),true)`,
      updatedAt:new Date()
    }).where(and(eq(projects.id,project.id),sql`coalesce(${projects.settings}->>'instructions','')=${input.previous}`)).returning({id:projects.id});
    if(!written)throw conflict("Instructions have changed. Reload the project before saving.");
  });
  return ok(c,{saved:true});
});

projectRoutes.patch("/projects/:id", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(80).optional(), description: z.string().max(500).optional(), orgId: z.string().uuid().nullable().optional() }));
  const p = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "admin");
    if (input.orgId !== undefined && project.ownerId !== u.id) throw forbidden("Only the owner can move a project between workspaces.");
    const [p] = await tx.update(projects).set({ ...input, updatedAt: new Date() }).where(eq(projects.id, project.id)).returning();
    return p;
  });
  return ok(c, p);
});

projectRoutes.delete("/projects/:id", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ confirmName: z.string() }));
  await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "admin");
    if (project.ownerId !== u.id) throw forbidden("Only the owner can delete a project.");
    if (input.confirmName !== project.name) throw bad("Type the project name exactly to confirm deletion.");
    const live: any = await tx.execute(sql`select count(*)::int n from deployments where project_id = ${project.id} and status = 'live'`);
    if (Number((live.rows ?? live)[0].n) > 0 && !c.req.query("force")) throw conflict("This project has live deployments. Unpublish them first.");
    await tx.delete(projects).where(eq(projects.id, project.id));
  });
  await audit({ actorId: u.id, action: "project.deleted", targetType: "project", targetId: c.req.param("id") });
  return ok(c, { deleted: true });
});

/* ---------------------------------------------------------------- planning & building */

projectRoutes.post("/projects/:id/plan", rateLimit("ai", 20, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ idea: z.string().trim().min(20).max(BUILDER_PROMPT_LIMIT), projectType: z.string().max(60).optional(), references: ReferenceInput }));
  const pricing = await getSetting("ai.pricing");
  await asUser(u.id, tx => projectFor(tx, u.id, c.req.param("id"), "write"));
  const attachments = await resolveReferences(u.id, input.references);
  const spec = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const r: any = await tx.execute(sql`select coalesce(max(version),0)::int v from project_specs where project_id = ${project.id}`);
    await tx.update(projectSpecs).set({ status: "superseded" }).where(and(eq(projectSpecs.projectId, project.id), eq(projectSpecs.status, "draft")));
    const [s] = await tx.insert(projectSpecs).values({ projectId: project.id, version: Number((r.rows ?? r)[0].v) + 1, brief: { idea: input.idea, projectType: input.projectType ?? null, references: attachments.references, attachmentKeys: attachments.mediaKeys, imageCount: attachments.images.length, documentCount: attachments.documents.length } }).returning();
    return s;
  });
  const { job } = await enqueueJob({ userId: u.id, projectId: spec.projectId, kind: "plan", input: { specId: spec.id }, idempotencyKey: idem(c), coins: pricing.plan, reason: "Re-plan project", origin: origin(c) });
  return ok(c, { jobId: job.id, specId: spec.id }, 202);
});

const planAnswersInput = z.array(z.string().trim().max(600)).max(50);
projectRoutes.post("/projects/:id/specs/:specId/replan", rateLimit("ai", 20, 60_000), async c => {
  const u = userOf(c), projectId = c.req.param("id"), currentSpecId = c.req.param("specId");
  const input = await body(c, z.object({ answers:planAnswersInput, maxCoins:z.number().int().min(0) }).strict());
  const pricing = await getSetting("ai.pricing");
  if (input.maxCoins < pricing.plan) throw conflict("The re-planning price changed. Review the price before confirming.");
  if (input.answers.join("").length > 6000) throw bad("Shorten your answers before re-planning.");
  await asUser(u.id, tx=>projectFor(tx,u.id,projectId,"write"));
  const specId = randomUUID();
  const key = idem(c);
  const {job,duplicate} = await enqueueJob({
    userId:u.id,projectId,kind:"plan",input:{specId},coins:pricing.plan,reason:"Re-plan with confirmed answers",origin:origin(c),
    idempotencyKey:key ? createHash("sha256").update(JSON.stringify(["clarification-replan",projectId,currentSpecId,input.answers,key])).digest("hex") : null,
    beforeTrigger:async (_jobId,tx)=>{
      await tx.execute(sql`select id from projects where id = ${projectId} for update`);
      await projectFor(tx,u.id,projectId,"write");
      const [current] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId,projectId))
        .orderBy(desc(projectSpecs.version)).limit(1).for("update");
      if (!current || current.id!==currentSpecId || current.status!=="draft" || !current.architecture)
        throw conflict("Reload the current draft before re-planning.");
      const questions = current.requirements?.clarifications ?? [];
      if (!completePlanAnswers(questions,input.answers)) throw bad("Choose or write an answer for every decision before re-planning.");
      const revised = changedPlanAnswers(questions,input.answers);
      if (!revised.length) throw bad("No answers changed. You can approve the current plan.");
      const brief = {...(current.brief as Record<string,unknown>)};
      const prior = Array.isArray(brief.confirmedClarifications) ? brief.confirmedClarifications as {question:string;answer:string}[] : [];
      const confirmed = questions.map((q:{question:string},i:number)=>({question:q.question,answer:input.answers[i]}));
      brief.confirmedClarifications = [...new Map([...prior,...confirmed].map(a=>[a.question,a])).values()];
      if (JSON.stringify(brief.confirmedClarifications).length > 12_000) throw bad("The accumulated clarification answers are too long. Start a clean plan in Settings.");
      delete brief.entryMaxCoins;
      await tx.update(projectSpecs).set({status:"superseded"}).where(eq(projectSpecs.id,current.id));
      await tx.insert(projectSpecs).values({ id:specId, projectId, version:current.version+1, brief });
    },
  });
  return ok(c,{jobId:job.id,specId:(job.input as {specId:string}).specId,duplicate}, duplicate ? 200 : 202);
});

projectRoutes.post("/projects/:id/specs/:specId/approve", async (c) => {
  const u = userOf(c);
  const input = c.req.header("content-type")?.includes("application/json")
    ? await body(c,z.object({answers:planAnswersInput.optional()})) : {};
  const spec = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    await tx.execute(sql`select id from projects where id=${project.id} for update`);
    const [s] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId,project.id)).orderBy(desc(projectSpecs.version)).limit(1).for("update");
    if (!s || !s.architecture || s.id!==c.req.param("specId") || s.status==="superseded") throw conflict("Reload the latest plan before building.");
    const questions=s.requirements?.clarifications??[];
    if(input.answers && (input.answers.length!==questions.length || input.answers.join("").length>6000)) throw bad("Review the questions or shorten your answers.");
    if(s.status==="approved"){
      if(input.answers?.some((a,i)=>a && a!==questions[i].answer))throw conflict("Already approved. Refresh to see the saved answers.");
      return s;
    }
    if (!completePlanAnswers(questions,input.answers ?? []))
      throw bad("Choose or write an answer for every decision before approving the plan.");
    if (changedPlanAnswers(questions,input.answers ?? []).length)
      throw conflict("Your answers change this plan. Re-plan with these answers before building.");
    await tx.update(projectSpecs).set({ status: "superseded" }).where(and(eq(projectSpecs.projectId, project.id), eq(projectSpecs.status, "approved")));
    const requirements=input.answers?.length
      ? {...s.requirements,clarifications:questions.map((q:any,i:number)=>({...q,answer:input.answers![i]}))}
      :s.requirements;
    const [a] = await tx.update(projectSpecs).set({ status: "approved", approvedAt: new Date(), requirements }).where(eq(projectSpecs.id, s.id)).returning();
    return a;
  });
  return ok(c, spec);
});

projectRoutes.post("/projects/:id/build", rateLimit("ai", 20, 60_000), async (c) => {
  const u = userOf(c);
  const pricing = await getSetting("ai.pricing");
  const { project, spec } = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const [spec] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId, project.id)).orderBy(desc(projectSpecs.version)).limit(1);
    if (!spec || spec.status !== "approved") throw bad("Approve the latest plan before building.");
    const ent = await entitlements(tx, u.id);
    const r: any = await tx.execute(sql`select count(*)::int n from job_runs where user_id = ${u.id} and status in ('queued','running')`);
    if (Number((r.rows ?? r)[0].n) >= ent.plan.maxConcurrentRuns) throw payment(`Your package allows ${ent.plan.maxConcurrentRuns} concurrent run(s). Wait for the current one to finish.`);
    return { project, spec };
  });
  const { job, duplicate } = await enqueueJob({ userId: u.id, projectId: project.id, kind: "build", input: { specId: spec.id }, idempotencyKey: idem(c), coins: pricing.build, reason: `Build: ${project.name}`, origin: origin(c) });
  return ok(c, { jobId: job.id, duplicate }, 202);
});

projectRoutes.get("/projects/:id/messages", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, async (tx) => {
    await projectFor(tx, u.id, c.req.param("id"));
    // Fetch the newest messages, then restore chronological order for the chat transcript.
    const recent = await tx.select().from(messages).where(eq(messages.projectId, c.req.param("id")))
      .orderBy(desc(messages.createdAt), desc(messages.id)).limit(200);
    return recent.reverse();
  });
  return ok(c, list);
});

projectRoutes.post("/projects/:id/messages", rateLimit("ai", 20, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ content: z.string().trim().min(3).max(BUILDER_PROMPT_LIMIT), mode: z.enum(modes).optional(), maxCoins: z.number().int().nonnegative().optional(), expectedAction:z.enum(["ask","plan","edit","system-plan"]).optional(), references: ReferenceInput }));
  const pricing = await getSetting("ai.pricing");
  const projectId = c.req.param("id");
  const requestKey = idem(c);
  const digest = requestKey ? createHash("sha256").update(JSON.stringify([u.id, projectId, requestKey])).digest("hex") : null;
  const jobKey = digest ? `message-${digest.slice(0, 48)}` : null;
  const previous = await asUser(u.id, async tx => {
    await projectFor(tx, u.id, projectId, "write");
    if (!jobKey) return null;
    const [job] = await tx.select({ id: jobRuns.id }).from(jobRuns)
      .where(and(eq(jobRuns.userId, u.id), eq(jobRuns.projectId, projectId), eq(jobRuns.idempotencyKey, jobKey)));
    return job;
  });
  if (previous) return ok(c, { jobId: previous.id }, 202);
  const { project: current } = await asUser(u.id, tx => projectFor(tx, u.id, projectId, "write"));
  const mode = workspaceAction(input.content, input.mode, current.techProfile);
  if (input.expectedAction && input.expectedAction !== mode) throw conflict("Project action changed. Reload and review what will happen before sending.");
  const structural = mode === "system-plan";
  const cost = structural ? pricing.plan : pricing.modify;
  if ((structural && input.maxCoins === undefined) || (input.maxCoins !== undefined && input.maxCoins < cost))
    throw conflict("Review the current AI Coin cost before sending. No job started.");
  const attachments = await resolveReferences(u.id, input.references);
  const specId = randomUUID();
  const { job } = await enqueueJob({
    userId:u.id, projectId, kind:structural ? "plan" : "modify",
    input:structural ? { specId } : { mode, message:input.content, references:attachments.references, attachmentKeys:attachments.mediaKeys },
    idempotencyKey:jobKey, coins:cost, reason:structural ? "Plan full-stack upgrade" : `${mode}: ${input.content.slice(0,60)}`, origin:origin(c),
    beforeTrigger:async (_jobId,tx)=>{
      await tx.execute(sql`select id from projects where id = ${projectId} for update`);
      const { project } = await projectFor(tx,u.id,projectId,"write");
      if (workspaceAction(input.content,input.mode,project.techProfile)!==mode) throw conflict("Project stack changed. Reload the workspace and review the action.");
      const r: any = await tx.execute(sql`select count(*)::int n from project_files where project_id = ${project.id}`);
      if (Number((r.rows ?? r)[0].n) === 0) throw bad("Build the project first; then describe changes here.");
      if (structural || mode === "edit") {
        const [latest] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId,projectId)).orderBy(desc(projectSpecs.version)).limit(1).for("update");
        if (mode === "edit" && latest?.status === "draft" && latest.brief?.systemUpgradeRequest)
          throw conflict("Review the pending full-stack upgrade first. No files changed.");
        if (structural) {
          const prior = (latest?.brief ?? {}) as {idea?:string;references?:typeof attachments.references;attachmentKeys?:string[]};
          const idea = prior.idea ? `${input.content}\n\nPrevious project brief (keep compatible requirements; the new request supersedes conflicting static-only constraints):\n${prior.idea}` : input.content;
          if (idea.length > BUILDER_PROMPT_LIMIT) throw bad("This request and the existing brief exceed the planning limit. Use Settings to prepare a combined brief.");
          const references = [...(prior.references ?? []), ...attachments.references];
          const attachmentKeys = [...new Set([...(prior.attachmentKeys ?? []), ...attachments.mediaKeys])];
          if (references.length + attachmentKeys.length > BUILDER_REFERENCE_LIMIT) throw bad("Too many combined references. Use Settings to prepare a clean plan.");
          await tx.update(projectSpecs).set({status:"superseded"}).where(and(eq(projectSpecs.projectId,projectId),eq(projectSpecs.status,"draft")));
          await tx.insert(projectSpecs).values({
            id:specId,projectId,version:(latest?.version ?? 0)+1,
            brief:{idea,systemUpgradeRequest:input.content, references,attachmentKeys,
              imageCount:attachments.images.length,documentCount:attachments.documents.length},
          });
        }
      }
      let [conv] = await tx.select().from(conversations).where(eq(conversations.projectId, projectId)).orderBy(asc(conversations.createdAt)).limit(1);
      if (!conv) [conv] = await tx.insert(conversations).values({ projectId }).returning();
      await tx.insert(messages).values({ ...(digest ? { id: stableUuid(digest) } : {}), conversationId: conv.id, projectId, role:"user", content:input.content }).onConflictDoNothing();
    },
  });
  return ok(c, { jobId: job.id }, 202);
});

projectRoutes.get("/jobs/:jobId", async (c) => {
  const u = userOf(c);
  const job = await asUser(u.id, async (tx) => {
    const [j] = await tx.select().from(jobRuns).where(eq(jobRuns.id, c.req.param("jobId")));
    if (!j) throw notFound("Job");
    const t = await tx.select().from(tasks).where(eq(tasks.jobId, j.id)).orderBy(asc(tasks.seq));
    return { ...publicJob(j), tasks: t };
  });
  return ok(c, job);
});

/** Server-sent progress stream (EventSource reconnects automatically). */
projectRoutes.get("/jobs/:jobId/stream", async (c) => {
  const u = userOf(c);
  const jobId = c.req.param("jobId");
  return streamSSE(c, async (stream) => {
    let last = "";
    for (let i = 0; i < 150; i++) {
      const j = await asUser(u.id, async (tx) => {
        const [j] = await tx.select().from(jobRuns).where(eq(jobRuns.id, jobId));
        if (!j) return null;
        const t = await tx.select({ id: tasks.id, seq: tasks.seq, title: tasks.title, agentRole: tasks.agentRole, status: tasks.status }).from(tasks).where(eq(tasks.jobId, j.id)).orderBy(asc(tasks.seq));
        return { id: j.id, kind: j.kind, status: j.status, stage: j.stage, progress: j.progress, error: j.error, events: (j.events as any[]).slice(-40), tasks: t };
      });
      if (!j) { await stream.writeSSE({ event: "error", data: "not found" }); return; }
      const payload = JSON.stringify(j);
      if (payload !== last) { await stream.writeSSE({ event: "job", data: payload }); last = payload; }
      if (!["queued", "running"].includes(j.status)) { await stream.writeSSE({ event: "done", data: j.status }); return; }
      await stream.sleep(2000);
    }
  });
});

projectRoutes.post("/jobs/:jobId/resume", async (c) => {
  const u = userOf(c);
  const pricing = await getSetting("ai.pricing");
  const job = await asUser(u.id, async (tx) => {
    const [j] = await tx.select().from(jobRuns).where(eq(jobRuns.id, c.req.param("jobId")));
    if (!j || j.userId !== u.id) throw notFound("Job");
    if (j.kind !== "build" || j.status !== "failed") throw bad("Only failed builds can be resumed.");
    return j;
  });
  // A resumed build is a new job that continues pending tasks; finished tasks are copied, not regenerated.
  const { job: next } = await enqueueJob({
    userId: u.id, projectId: job.projectId, kind: "build", input: job.input as any, idempotencyKey: `resume:${job.id}`, coins: pricing.build, reason: "Resume build", origin: origin(c),
    beforeTrigger: async (nextId, tx) => {
      const done = await tx.select().from(tasks).where(eq(tasks.jobId, job.id));
      if (done.length) {
        await tx.insert(tasks).values(done.map((t: any) => ({ projectId: t.projectId, jobId: nextId, seq: t.seq, agentRole: t.agentRole, title: t.title, description: t.description, files: t.files,
          status: t.status === "done" ? "done" : "pending", result: t.status === "done" ? t.result : null })));
      }
    },
  });
  return ok(c, { jobId: next.id }, 202);
});

/* ---------------------------------------------------------------- files, checkpoints, preview */

projectRoutes.get("/projects/:id/files/content", async (c) => {
  const u = userOf(c);
  const path = normalizePath(c.req.query("path") ?? "");
  const f = await asUser(u.id, async (tx) => {
    const { project, level } = await projectFor(tx, u.id, c.req.param("id"));
    const [f] = await tx.select().from(projectFiles).where(and(eq(projectFiles.projectId, c.req.param("id")), eq(projectFiles.path, path)));
    if (!f) throw notFound("File");
    if (level === "admin") return f;
    let content: string | undefined;
    try { content = templateFileContent(await filesMap(tx, project.id), path, level); }
    catch { throw forbidden("Ask a project administrator to review this file's private setup material."); }
    if (content === undefined) throw notFound("File");
    return { ...f, content, sizeBytes: Buffer.byteLength(content), sha: createHash("sha256").update(content).digest("hex") };
  });
  return ok(c, f);
});

projectRoutes.put("/projects/:id/files", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ path: z.string().min(1).max(200), content: z.string().max(400_000), expectedSha:z.string().regex(/^[a-f0-9]{64}$/).optional() }));
  const limits = await getSetting("ai.limits");
  const res = await asUser(u.id, async (tx) => {
    const { project,level } = await projectFor(tx, u.id, c.req.param("id"), "write");
    if ([RESERVED_CONFIG, RESERVED_ROUTER].includes(normalizePath(input.path))) throw bad("This backend file is managed by KIKOA.");
    const path=normalizePath(input.path);
    await tx.execute(sql`select id from projects where id=${project.id} for update`);
    const active=await tx.select({id:jobRuns.id}).from(jobRuns).where(and(eq(jobRuns.projectId,project.id),inArray(jobRuns.status,["queued","running"]))).limit(1);
    if(active.length)throw conflict("Wait for the current job before saving.");
    const [file]=await tx.select().from(projectFiles).where(and(eq(projectFiles.projectId,project.id),eq(projectFiles.path,path))).for("update");
    if(input.expectedSha){
      const visible=level==="admin"?file?.content:templateFileContent(await filesMap(tx,project.id),path,level);
      if(!file || visible===undefined || createHash("sha256").update(visible).digest("hex")!==input.expectedSha)
        throw conflict("This file has changed. Reload it before editing.");
      await createCheckpoint(tx,project.id,"Before editing "+path);
    }
    const r = await applyOps(tx, project.id, [{ op: "write", path, content: input.content }], { maxFiles: limits.maxFilesPerProject, maxBytes: limits.maxProjectBytes },{requireAll:true});
    if(input.expectedSha){
      await createCheckpoint(tx,project.id,"Edited "+path);
      await tx.update(projects).set({status:"ready_for_review",statusDetail:null}).where(eq(projects.id,project.id));
    }
    return r;
  });
  return ok(c, res);
});

projectRoutes.delete("/projects/:id/files", async (c) => {
  const u = userOf(c);
  const path = normalizePath(c.req.query("path") ?? "");
  if ([RESERVED_CONFIG, RESERVED_ROUTER].includes(normalizePath(path))) throw bad("This backend file is managed by KIKOA.");
  const limits = await getSetting("ai.limits");
  await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    await applyOps(tx, project.id, [{ op: "delete", path }], { maxFiles: limits.maxFilesPerProject, maxBytes: limits.maxProjectBytes });
  });
  return ok(c, { deleted: path });
});

projectRoutes.post("/projects/:id/checkpoints", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ label: z.string().trim().min(1).max(120) }));
  const v = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    return createCheckpoint(tx, project.id, input.label);
  });
  return ok(c, { id: v.id, number: v.number }, 201);
});

projectRoutes.post("/projects/:id/versions/:versionId/restore", async (c) => {
  const u = userOf(c);
  const v = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const active: any = await tx.execute(sql`select count(*)::int n from job_runs where project_id = ${project.id} and status in ('queued','running') and kind in ('plan','build','modify')`);
    if (Number((active.rows ?? active)[0].n)) throw conflict("Wait for the running AI task to finish before restoring.");
    return restoreCheckpoint(tx, project.id, c.req.param("versionId"));
  });
  return ok(c, { id: v.id, number: v.number });
});

projectRoutes.post("/projects/:id/preview-url", async (c) => {
  const u = userOf(c);
  const project = await asUser(u.id, async (tx) => (await projectFor(tx, u.id, c.req.param("id"))).project);
  const exp = Math.floor(Date.now() / 1000) + 2 * 3600;
  const sig = await sign("preview", `${project.id}.${exp}`);
  return ok(c, { url: `${origin(c)}/preview/${project.id}/${exp}.${sig}/`, expiresAt: new Date(exp * 1000).toISOString(), sandboxPreview: (project.settings as any)?.sandboxPreview ?? null });
});

/* ---------------------------------------------------------------- testing, logs, sandbox */

projectRoutes.post("/projects/:id/tests/run", rateLimit("tests", 20, 60_000), async (c) => {
  const u = userOf(c);
  // Deterministic checks — no AI and no coins.
  const run = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"));
    const [spec] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId, project.id)).orderBy(desc(projectSpecs.version)).limit(1);
    const files = await filesMap(tx, project.id);
    const checks = runStaticChecks(files, { profile: project.techProfile ?? "static-web", social: socialFeatures((spec?.brief as any)?.idea), requiredPages: ((spec?.requirements as any)?.pages ?? []), requirements: spec?.status === "approved" ? spec.requirements : undefined, workflow: spec?.status === "approved" ? (spec.architecture as {workflow?:unknown} | null)?.workflow : undefined });
    checks.push(...manualAcceptanceChecks(spec));
    const s = summarize(checks);
    const [row] = await tx.insert(testRuns).values({ projectId: project.id, status: s.status, checks, summary: s.summary }).returning();
    return row;
  });
  return ok(c, run, 201);
});

projectRoutes.get("/projects/:id/tests", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, async (tx) => {
    await projectFor(tx, u.id, c.req.param("id"));
    return tx.select().from(testRuns).where(eq(testRuns.projectId, c.req.param("id"))).orderBy(desc(testRuns.createdAt)).limit(20);
  });
  return ok(c, list);
});

projectRoutes.get("/projects/:id/builds", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, async (tx) => {
    await projectFor(tx, u.id, c.req.param("id"));
    return tx.select().from(buildRuns).where(eq(buildRuns.projectId, c.req.param("id"))).orderBy(desc(buildRuns.createdAt)).limit(30);
  });
  return ok(c, list);
});

projectRoutes.get("/sandbox/status", async (c) => ok(c, await sandboxStatus()));

projectRoutes.post("/projects/:id/sandbox", rateLimit("sandbox", 10, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({
    action: z.enum(["install", "typecheck", "lint", "test", "build", "preview", "custom"]),
    cmd: z.string().regex(/^[a-zA-Z0-9._/-]{1,40}$/).optional(), args: z.array(z.string().max(200)).max(20).optional(),
  }));
  if (input.action === "custom" && !input.cmd) throw bad("Provide a command.");
  const status = await sandboxStatus();
  if (!status.configured) throw bad("The remote sandbox is not configured on this KIKOA installation yet.");
  const project = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const ent = await entitlements(tx, u.id);
    if (!hasFeature(ent, "sandbox") || ent.plan.maxSandboxMinutes <= 0) throw payment("Remote sandbox execution is included from the Pro package.");
    return project;
  });
  const { job } = await enqueueJob({ userId: u.id, projectId: project.id, kind: "sandbox", input, coins: 0, reason: "Sandbox", origin: origin(c) });
  return ok(c, { jobId: job.id }, 202);
});

projectRoutes.post("/projects/:id/github", rateLimit("github", 6, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ repo: z.string().regex(/^([A-Za-z0-9-]+\/)?[A-Za-z0-9._-]{1,100}$/), private: z.boolean().default(true) }));
  const { project, files } = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const ent = await entitlements(tx, u.id);
    if (!hasFeature(ent, "github_sync")) throw payment("GitHub synchronisation is included from the Pro package.");
    return { project, files: await filesMap(tx, project.id) };
  });
  if (!Object.keys(files).length) throw bad("The project has no files yet.");
  let exportedFiles: Record<string, string>;
  try {
    exportedFiles = templateExportFiles(files);
    if (needsBrowserRouter(files)) exportedFiles = withBrowserRuntime(exportedFiles, browserDbModule(null));
  }
  catch { throw bad("A private owner setup code appears in an export filename. Rename that file before syncing."); }
  const r = await syncToGitHub(u.id, { repo: input.repo, files: exportedFiles, message: `KIKOA sync: ${project.name}`, createPrivate: input.private });
  await asSystem((tx) => tx.update(projects).set({ settings: { ...(project.settings as any), github: { repo: r.repo, lastSha: r.sha, syncedAt: new Date().toISOString() } } }).where(eq(projects.id, project.id)));
  await audit({ actorId: u.id, action: "github.sync", targetType: "project", targetId: project.id, metadata: { repo: r.repo } });
  return ok(c, r);
});

export { triggerWorker };
