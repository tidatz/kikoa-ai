import { VERCEL_PRODUCTION_BLOCK } from "./infra/external-release.ts";
import { backendReasons } from "../src/lib/backend-permission.ts";
import { connectorCredential, confirmProviderResource, deploymentApprovalPayload } from "./infra/project-connectors.ts";
import { productionApprovalMatches, readZuriBinding, zuriBindingLog } from "./infra/zuri-publishing.ts";
import { withBrowserRuntime } from "./infra/browser-router.ts";
import { browserDbModule } from "./infra/browser-db-config.ts";
import { publicProjectFiles } from "./infra/public-project-files.ts";
import { configuredPublishBase, publishedHostForSlug, verifyPublishedSite } from "./infra/hosted-domains.ts";
import { checkedProjectDatabase, projectBookingContext, projectDatabaseRows } from "./infra/project-db-config.ts";
import { assertMigrationTarget, executeGuardedMigrations, migrationApprovalHash, type MigrationFile } from "./infra/migration-guard.ts";
import { runTemplateRuntimeDeployJob } from "./infra/template-runtime-service.ts";
import { projectFor } from "./access.ts";
import { and, eq, ne, desc, asc, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { approvals, buildRuns, databaseMigrations, databases, deployments, messages, conversations, projects, projectSpecs, projectVersions, testRuns } from "../db/schema.ts";
import { asSystem, asUser } from "./db.ts";
import { claimJob, finishJob, setStage, addEvent, enqueueJob, type JobRow } from "./jobs.ts";
import { runBuild, runModify, runPlan } from "./engine/orchestrator.ts";
import { deploymentChecks, summarize } from "./engine/qa.ts";
import { templateExportFiles } from "./engine/template-export.ts";
import { applyOps, filesMap } from "./engine/files.ts";
import { RESERVED_CONFIG, profileById } from "./engine/registry.ts";
import { sandbox } from "./infra/sandbox.ts";
import { deployToNetlify, deployToVercel, releaseNetlify, verifyUrl, type Artifact } from "./infra/deploy.ts";
import { supabase, managementToken, projectRequest } from "./infra/supabase.ts";
import { inspectDevelopmentTarget } from "./infra/guided-database.ts";
import { decryptSecret, encryptSecret, sha256 } from "./crypto.ts";
import { getSetting } from "./settings.ts";
import { entitlements } from "./billing/entitlements.ts";
import { audit } from "./audit.ts";
import { readManualReview, previewMarker, productionMarker, productionFingerprint, reviewForPreview, ReleaseReadinessError } from "./infra/application-release.ts";
import { getReleasePreview, releaseCandidate, releaseDatabase } from "./infra/application-release-service.ts";

export async function runJob(jobId: string) {
  const job = await claimJob(jobId);
  if (!job) return;
  try {
    const handler = ({ plan: runPlan, build: runBuild, modify: runModify, deploy: runDeploy, sandbox: runSandbox, db_provision: runDbProvision, db_migrate: runDbMigrate, template_runtime_deploy: runTemplateRuntimeDeployJob } as Record<string, (j: JobRow) => Promise<any>>)[job.kind];
    if (!handler) throw new Error(`Unknown job kind ${job.kind}`);
    const out = await handler(job);
    if (out && out.ok === false) await finishJob(job, { ok: false, output: out, error: out.error ?? "Checks failed" });
    else {
      await finishJob(job, { ok: true, output: out });
      if (job.kind === "plan" && out?.specId) {
        await advanceEntryBuild(job, out.specId).catch(e => console.error("entry build handoff", job.id, (e as Error).message));
      }
    }
  } catch (e) {
    const msg = (e as Error).message || "Unexpected error";
    console.error("job failed", job.id, job.kind, msg);
    if (job.projectId && ["plan", "build"].includes(job.kind)) {
      await asSystem((tx) => tx.update(projects).set({ status: "failed", statusDetail: msg.slice(0, 300) }).where(eq(projects.id, job.projectId!)));
    }
    await finishJob(job, { ok: false, error: msg });
  }
}

// Only onboarding submissions with a displayed spending ceiling can start both stages.
async function advanceEntryBuild(job: JobRow, specId: string) {
  const { entryOrigin, planPrice } = job.input as { entryOrigin?: string; planPrice?: number };
  if (!entryOrigin || planPrice === undefined || !job.projectId) return;
  const projectId = job.projectId;
  const [spec] = await asUser(job.userId, (tx) => tx.select().from(projectSpecs).where(and(eq(projectSpecs.id, specId), eq(projectSpecs.projectId, projectId))));
  const max = (spec?.brief as { entryMaxCoins?: number } | undefined)?.entryMaxCoins;
  if (typeof max !== "number") return;
  const questions = (spec?.requirements as {clarifications?:unknown[]} | undefined)?.clarifications;
  if (questions?.length) {
    await addEvent(job.id, "review", "Review open questions before starting the build.");
    return;
  }
  if (backendReasons(spec as Parameters<typeof backendReasons>[0]).length) {
    await addEvent(job.id, "review", "Review the backend connection request in the workspace before starting the first build.");
    return;
  }
  const pricing = await getSetting("ai.pricing");
  try {
    if (planPrice + pricing.build > max) throw new Error("AI Coin prices changed.");
    await asUser(job.userId, async (tx) => {
      const ent = await entitlements(tx, job.userId);
      const r = await tx.execute(sql`select count(*)::int n from job_runs where user_id = ${job.userId} and status in ('queued','running')`);
      if (Number((r.rows ?? r)[0].n) >= ent.plan.maxConcurrentRuns) throw new Error("Your package is at its concurrent build limit.");
      const [approved] = await tx.update(projectSpecs).set({ status: "approved", approvedAt: new Date() })
        .where(and(eq(projectSpecs.id, specId), eq(projectSpecs.projectId, projectId), eq(projectSpecs.status, "draft"))).returning();
      if (!approved) throw new Error("This plan is no longer the active draft.");
    });
    await enqueueJob({ userId: job.userId, projectId, kind: "build", input: { specId }, coins: pricing.build,
      idempotencyKey: `entry-build-${job.id}`, reason: "First project build", origin: entryOrigin });
  } catch (e) {
    const message = (e as Error).message;
    await addEvent(job.id, "warning", `Automatic build not started: ${message}`);
    await asSystem(async (tx) => {
      const [conv] = await tx.select().from(conversations).where(eq(conversations.projectId, projectId)).limit(1);
      if (conv) await tx.insert(messages).values({ conversationId: conv.id, projectId, role: "assistant", content: "Your plan is ready. Automatic building could not start. Review the plan in this chat and start the build when you're ready." });
    });
  }
}

/* ---------------------------------------------------------------- artifact */

export async function writeConfigFile(projectId: string) {
  const files = await asSystem(tx => filesMap(tx, projectId));
  const content = browserDbModule((await checkedProjectDatabase(projectId, files, "development")).config);
  const limits = await getSetting("ai.limits");
  await asSystem((tx) => applyOps(tx, projectId, [{ op: "write", path: RESERVED_CONFIG, content }], { maxFiles: limits.maxFilesPerProject + 1, maxBytes: limits.maxProjectBytes + 5000 }, { allowReserved: true }));
}

async function buildArtifact(job: JobRow, project: any, files: Record<string, string>, configModule: string): Promise<Artifact> {
  if (project.techProfile === "vite-react") {
    await setStage(job.id, "build", 30, "Installing, testing and building in the remote sandbox");
    const pkg = JSON.parse(files["package.json"] ?? "{}");
    const steps = [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }];
    if (pkg.scripts?.typecheck) steps.push({ cmd: "npm", args: ["run", "typecheck"] });
    if (pkg.scripts?.lint) steps.push({ cmd: "npm", args: ["run", "lint"] });
    if (pkg.scripts?.test) steps.push({ cmd: "npm", args: ["test"] });
    steps.push({ cmd: "npm", args: ["run", "build"] });
    const source = withBrowserRuntime(templateExportFiles(files), configModule);
    const { results, artifact } = await sandbox().collect({ files: source, build: steps, outDir: "dist", timeoutMs: 10 * 60_000 });
    await asSystem((tx) => tx.insert(buildRuns).values({ projectId: project.id, jobId: job.id, kind: "production_build", command: steps.map((s) => `${s.cmd} ${s.args.join(" ")}`).join(" && "),
      status: artifact ? "passed" : "failed", exitCode: results.at(-1)?.exitCode ?? null, logs: results.map((r) => `${r.stdout}\n${r.stderr}`).join("\n---\n"), durationMs: results.reduce((s, r) => s + r.durationMs, 0) }));
    if (!artifact) throw new Error("Production build failed in the sandbox. See Build logs.");
    return publicProjectFiles(Object.fromEntries(Object.entries(artifact).map(([p, b64]) => [p, Buffer.from(b64, "base64")])));
  }
  const out: Artifact = {};
  for (const [p, c] of Object.entries(publicProjectFiles(withBrowserRuntime(files, configModule)))) out[p] = Buffer.from(c);
  return out;
}

/* ---------------------------------------------------------------- deploy */

async function deployLog(id: string, line: string) {
  const [d] = await asSystem((tx) => tx.select().from(deployments).where(eq(deployments.id, id)));
  await asSystem((tx) => tx.update(deployments).set({ logs: [...(d.logs as string[]), `${new Date().toISOString()} ${line}`] }).where(eq(deployments.id, id)));
}

async function deployLogPreviewReceipt(id: string, marker: string) {
  // Machine-readable receipts have no timestamp prefix; only workers write them.
  const [row] = await asSystem(tx => tx.select({ logs:deployments.logs }).from(deployments).where(eq(deployments.id,id)));
  await asSystem(tx => tx.update(deployments).set({ logs:[...(row.logs as string[]),marker] }).where(eq(deployments.id,id)));
}

async function runDeploy(job: JobRow) {
  const { deploymentId, origin } = job.input as any;
  const [dep] = await asSystem((tx) => tx.select().from(deployments).where(eq(deployments.id, deploymentId)));
  if (!dep || dep.userId !== job.userId || dep.projectId !== job.projectId) throw new Error("Deployment does not belong to this job.");
  if (!["checking", "awaiting_approval", "approved"].includes(dep.status)) return { skipped: true };
  await asUser(job.userId, (tx) => projectFor(tx, job.userId, dep.projectId, "write"));
  const [project] = await asSystem((tx) => tx.select().from(projects).where(eq(projects.id, dep.projectId)));
  const [version] = await asSystem((tx) => tx.select().from(projectVersions).where(eq(projectVersions.id, dep.versionId)));
  if (!project || !version || version.projectId !== project.id) throw new Error("Deployment checkpoint does not belong to this project.");
  const files = version.files as Record<string, string>;
  const production = dep.environment === "production";
  const fail = async (msg: string) => {
    await asSystem((tx) => tx.update(deployments).set({ status: "failed", error: msg }).where(eq(deployments.id, dep.id)));
    await deployLog(dep.id, `FAILED: ${msg}`);
    return { ok: false, error: msg };
  };

  if (production && dep.provider === "vercel") return fail(VERCEL_PRODUCTION_BLOCK);
  if (production && dep.provider === "netlify" && !dep.providerSiteId)
    return fail("Choose an existing Netlify production site explicitly before requesting approval.");

  const authorizeRelease = async (admin: boolean) => asUser(job.userId, tx => projectFor(tx, job.userId, dep.projectId, admin ? "admin" : "write"));
  const validateRelease = async (expectedProduction?: string | null) => {
    const { project: current } = await authorizeRelease(false);
    const candidate = await asSystem(tx => releaseCandidate(tx, current, version, production));
    const environment = production ? "production" : "development";
    const observed = await checkedProjectDatabase(current.id, files, environment, {
      expectedBinding: readZuriBinding(dep.logs), requireBinding: production && dep.status !== "checking", freshRuntimeCheck: true,
    });
    if (production && observed.error) throw new ReleaseReadinessError(observed.error);
    if (!candidate.required) {
      if (production && readManualReview(dep.logs)) throw new ReleaseReadinessError("Backend requirements changed. Create a fresh preview and deployment.");
      return { candidate, observed, database:null, config:observed.config };
    }
    const database = await releaseDatabase(current.id, files, environment, observed);
    if (production) {
      await authorizeRelease(true);
      const review = readManualReview(dep.logs);
      if (!review || review.actorId !== job.userId)
        throw new ReleaseReadinessError("Record the manual workflow checks on a matching backend preview before production.");
      const development = await releaseDatabase(current.id, files, "development");
      const preview = await asUser(job.userId, tx => getReleasePreview(tx,current.id,review.previewId));
      const matched = reviewForPreview(preview, {actorId:job.userId,projectId:current.id,versionId:version.id,
        content:candidate.fingerprint,provider:dep.provider}, review.cases, development.fingerprint);
      if (matched.content !== review.content || matched.development !== review.development)
        throw new ReleaseReadinessError("The plan or preview database has changed since review.");
      if (expectedProduction !== undefined && expectedProduction !== database.fingerprint)
        throw new ReleaseReadinessError("The production database or migration history changed after checks. Start a new deployment.");
    }
    return { candidate, observed, database, config:database.config };
  };
  let release: Awaited<ReturnType<typeof validateRelease>>;
  try {
    release = await validateRelease(production && dep.status !== "checking" ? productionFingerprint(dep.logs) : undefined);
  } catch (e) {
    if (e instanceof ReleaseReadinessError) return fail(e.message);
    throw e;
  }
  const configModule = browserDbModule(release.config);
  if (dep.status === "checking") {
    await setStage(job.id, "validate", 10, "Validating project files and running checks");
    await deployLog(dep.id, `Validating checkpoint #${version.number} (${version.fileCount} files)`);
    {
      const checks = deploymentChecks(files, project.techProfile ?? "static-web", release.candidate.spec?.requirements as Parameters<typeof deploymentChecks>[2],
        release.candidate.spec?.status === "approved" ? (release.candidate.spec.architecture as {workflow?:unknown} | null)?.workflow : undefined);
      const s = summarize(checks);
      await asSystem((tx) => tx.insert(testRuns).values({ projectId: project.id, jobId: job.id, versionId: version.id, status: s.status, checks, summary: `Pre-deploy: ${s.summary}` }));
      await deployLog(dep.id, `Checks: ${s.summary}`);
      if (s.failedCritical.length) return fail(`Pre-deploy checks failed: ${s.failedCritical.map((c) => c.name).join(", ")}`);
    }
    if (production) {
      const [current] = await asSystem(tx => tx.select({ logs: deployments.logs }).from(deployments).where(eq(deployments.id, dep.id)));
      await asSystem((tx) => tx.update(deployments).set({ status: "awaiting_approval",
        logs: [...(current.logs as string[]), ...(release.observed.binding ? [zuriBindingLog(release.observed.binding)] : []),
          ...(release.database ? [productionMarker(release.database.fingerprint)] : [])],
      }).where(eq(deployments.id, dep.id)));
      await deployLog(dep.id, release.candidate.required
        ? "Production checks passed. Project admin recorded manual workflow checks on the matching preview. Waiting for production approval."
        : "Waiting for production approval. Browser workflows have not been automatically verified.");
      return { awaitingApproval: true };
    }
  } else if (dep.status === "awaiting_approval" || dep.status === "approved") {
    await asUser(job.userId, (tx) => projectFor(tx, job.userId, dep.projectId, "write"));
    const [ap] = await asSystem((tx) => tx.select().from(approvals).where(eq(approvals.id, dep.approvalId)));
    if (!productionApprovalMatches(ap, dep, sha256(JSON.stringify(deploymentApprovalPayload(dep))))) {
      return fail("Production approval is missing or does not match this deployment.");
    }
    const [consumed] = await asSystem((tx) => tx.update(approvals).set({ status: "consumed" }).where(and(
      eq(approvals.id, ap.id), eq(approvals.status, "approved"), sql`${approvals.expiresAt} > now()`,
    )).returning({ id: approvals.id }));
    if (!consumed) return fail("Production approval expired or was already used.");
  } else return { skipped: true };

  await asSystem((tx) => tx.update(deployments).set({ status: "deploying" }).where(eq(deployments.id, dep.id)));
  await setStage(job.id, "deploy", 50, `Deploying to ${dep.provider}`);
  let url: string; let siteId: string | undefined; let deployId: string | undefined; let exactProductionVerified = false;
  const recheckPublication = async () => {
    const recheck = await validateRelease(production ? release.database?.fingerprint : undefined);
    if (recheck.candidate.fingerprint !== release.candidate.fingerprint || recheck.database?.fingerprint !== release.database?.fingerprint)
      throw new ReleaseReadinessError("The project plan or database changed during deployment. Create a new deployment.");
  };
  try {
    if (dep.provider === "kikoa") {
      await recheckPublication();
      url = production ? `${origin}/s/${project.slug}/` : `${origin}/s/d-${dep.id}/`;
      await deployLog(dep.id, "Published to KIKOA Hosting");
    } else {
      const artifact = await buildArtifact(job, project, files, configModule);
      await deployLog(dep.id, `Artifact ready: ${Object.keys(artifact).length} files`);
      const settings: any = project.settings ?? {};
      const target = dep.providerSiteId && (dep.provider === "vercel" || dep.provider === "netlify")
        ? await confirmProviderResource(await connectorCredential(dep.userId, dep.provider), dep.provider, dep.providerSiteId) : null;
      await recheckPublication();
      const r = dep.provider === "netlify"
        ? production
          ? await releaseNetlify(dep.userId,{siteId:target!.id,siteName:target!.name,artifact,marker:dep.id,
              reauthorize:recheckPublication,
              recordStage:stage => asSystem(tx => tx.update(deployments).set({
                url:stage.url,providerSiteId:stage.siteId,providerDeployId:stage.id,
              }).where(eq(deployments.id,dep.id))),
            })
          : await deployToNetlify(dep.userId, { siteId: target?.id ?? settings.netlifySiteId, siteName: `kikoa-${project.slug}`, artifact, production:false })
        : await deployToVercel(dep.userId, { projectName: target?.name ?? `kikoa-${project.slug}`.slice(0, 90), projectId: target?.id, artifact, production });
      exactProductionVerified = production && dep.provider === "netlify";
      for (const l of r.logs) await deployLog(dep.id, l);
      url = r.url; siteId = r.providerSiteId; deployId = r.providerDeployId;
      if (dep.provider === "netlify" && !target && siteId && settings.netlifySiteId !== siteId) {
        await asSystem((tx) => tx.update(projects).set({ settings: { ...settings, netlifySiteId: siteId } }).where(eq(projects.id, project.id)));
      }
    }
  } catch (e) { return fail((e as Error).message); }

  await asSystem((tx) => tx.update(deployments).set({ status: "verifying", url, providerSiteId: siteId, providerDeployId: deployId }).where(eq(deployments.id, dep.id)));
  await setStage(job.id, "verify", 85, "Verifying the deployed URL");
  // Verify this exact unpublished revision, not a cached public URL or the previous live revision.
  // Leave the previous production deployment live if the new revision fails.
  const candidateUrl = dep.provider === "kikoa" ? `${origin}/s/d-${dep.id}/` : url;
  const v = exactProductionVerified ? { ok:true, status:200 } : await verifyUrl(candidateUrl);
  await deployLog(dep.id, exactProductionVerified ? "Verified the promoted artifact. This does not verify application workflows."
    : `URL reachability: HTTP ${v.status}. This does not verify application workflows.`);
  if (!v.ok) {
    if (dep.provider === "kikoa") await asSystem((tx) => tx.update(deployments).set({ status: "failed" }).where(eq(deployments.id, dep.id)));
    return fail(`Deployed URL did not respond successfully (HTTP ${v.status}).`);
  }
  if (!production && release.database) {
    try { await recheckPublication(); }
    catch (e) { return fail((e as Error).message); }
    await deployLogPreviewReceipt(dep.id, previewMarker(release.candidate.fingerprint, release.database.fingerprint));
  }
  await markLive(dep, production);
  if (dep.provider === "kikoa" && production) {
    const hostname = publishedHostForSlug(project.slug, configuredPublishBase(process.env.KIKOA_PUBLISH_BASE_DOMAIN, process.env.KIKOA_PUBLISH_WILDCARD_VERIFIED));
    if (hostname) {
      const candidate = `https://${hostname}/`;
      const hosted = await verifyPublishedSite(candidate, { projectId: project.id, kind: "wildcard" });
      if (hosted.ok) {
        url = candidate;
        await deployLog(dep.id, "KIKOA subdomain verified over HTTPS.");
      } else {
        await deployLog(dep.id, "Subdomain is not ready. Your verified KIKOA link remains live.");
      }
    }
  }
  await asSystem((tx) => tx.update(deployments).set({ verifiedAt: new Date(), url }).where(eq(deployments.id, dep.id)));
  if (production) await asSystem((tx) => tx.update(projects).set({ status: "published", statusDetail: null }).where(eq(projects.id, project.id)));
  await audit({ actorId: dep.userId, action: "deployment.live", targetType: "deployment", targetId: dep.id, metadata: { provider: dep.provider, environment: dep.environment, url } });
  return { url };
}

async function markLive(dep: any, production: boolean) {
  await asSystem(async (tx) => {
    if (production) {
      await tx.update(deployments).set({ status: "superseded" }).where(and(eq(deployments.projectId, dep.projectId), eq(deployments.provider, dep.provider),
        eq(deployments.environment, "production"), eq(deployments.status, "live"), ne(deployments.id, dep.id)));
    }
    await tx.update(deployments).set({ status: "live" }).where(eq(deployments.id, dep.id));
  });
}

/* ---------------------------------------------------------------- sandbox */

const SANDBOX_COMMANDS: Record<string, { cmd: string; args: string[] }[]> = {
  install: [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }],
  typecheck: [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }, { cmd: "npx", args: ["tsc", "--noEmit"] }],
  lint: [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }, { cmd: "npm", args: ["run", "lint"] }],
  test: [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }, { cmd: "npm", args: ["test"] }],
  build: [{ cmd: "npm", args: ["install", "--no-audit", "--no-fund"] }, { cmd: "npm", args: ["run", "build"] }],
};

async function runSandbox(job: JobRow) {
  const { action, cmd, args } = job.input as any;
  await asUser(job.userId, tx => projectFor(tx, job.userId, job.projectId!, "write"));
  // Build/custom commands can read every workspace file; never send owner setup credentials into that workspace.
  const files = templateExportFiles(await asSystem((tx) => filesMap(tx, job.projectId!)));
  const [project] = await asSystem((tx) => tx.select().from(projects).where(eq(projects.id, job.projectId!)));
  if (action === "preview") {
    await setStage(job.id, "preview", 20, "Starting the dev server in the remote sandbox");
    const p = await sandbox().startPreview({ files, install: true, port: 5173, timeoutMs: 30 * 60_000 });
    await asSystem((tx) => tx.update(projects).set({ settings: { ...(project.settings as any), sandboxPreview: { url: p.url, startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() } } }).where(eq(projects.id, project.id)));
    return p;
  }
  const commands = action === "custom" ? [{ cmd: String(cmd), args: (args ?? []).map(String) }] : SANDBOX_COMMANDS[action];
  if (!commands) throw new Error("Unknown sandbox action");
  await setStage(job.id, "running", 20, `Running ${commands.map((c) => `${c.cmd} ${c.args.join(" ")}`).join(" && ")}`);
  const started = Date.now();
  const results = await sandbox().run({ files, commands, timeoutMs: 10 * 60_000 });
  const ok = results.length === commands.length && results.every((r) => r.exitCode === 0);
  const logs = results.map((r, i) => `$ ${commands[i].cmd} ${commands[i].args.join(" ")}\n${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}\n[exit ${r.exitCode}]`).join("\n\n");
  await asSystem((tx) => tx.insert(buildRuns).values({ projectId: project.id, jobId: job.id, kind: "sandbox_command",
    command: commands.map((c) => `${c.cmd} ${c.args.join(" ")}`).join(" && "), status: ok ? "passed" : "failed", exitCode: results.at(-1)?.exitCode ?? null, logs, durationMs: Date.now() - started }));
  await addEvent(job.id, ok ? "info" : "warning", ok ? "Command succeeded" : "Command failed — see terminal output");
  return { ok, error: ok ? undefined : "Command exited with an error" };
}

/* ---------------------------------------------------------------- databases */

async function runDbProvision(job: JobRow) {
  const { databaseId, organizationId, region } = job.input as any;
  const [db] = await asSystem((tx) => tx.select().from(databases).where(eq(databases.id, databaseId)));
  const setDb = (v: any) => asSystem((tx) => tx.update(databases).set({ ...v, updatedAt: new Date() }).where(eq(databases.id, databaseId)));
  try {
    let ref = db.externalRef;
    if (!ref) {
      await setStage(job.id, "create", 10, "Creating the Supabase project");
      const pass = randomBytes(18).toString("base64url");
      const created = await supabase.createProject(job.userId, { name: db.name, organization_id: organizationId, region: region ?? "eu-central-1", db_pass: pass });
      ref = created.id ?? created.ref;
      await setDb({ externalRef: ref, region: region ?? "eu-central-1", status: "provisioning", secretsEnc: await encryptSecret(JSON.stringify({ dbPassword: pass })) });
    }
    await setStage(job.id, "wait", 30, "Waiting for the database to become healthy");
    let status = "";
    for (let i = 0; i < 70; i++) {
      const p = await supabase.getProject(job.userId, ref!);
      status = p.status;
      if (status === "ACTIVE_HEALTHY") break;
      if (/FAILED|REMOVED|PAUSED/.test(status)) throw new Error(`Supabase project status: ${status}`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
    if (status !== "ACTIVE_HEALTHY") throw new Error("Database did not become healthy in time; press Verify later.");
    return await verifyDatabase(job.userId, databaseId);
  } catch (e) {
    await setDb({ status: "failed", lastError: (e as Error).message.slice(0, 300) });
    throw e;
  }
}

/** Fetches keys and runs a live query. Only then is the database marked active. */
export async function verifyDatabase(userId: string, databaseId: string) {
  const [db] = await asSystem((tx) => tx.select().from(databases).where(eq(databases.id, databaseId)));
  if (db.environment==="development") {
    const credential=await managementToken(userId,db.externalRef!,db);
    if (credential.scoped) {
      const verified=await inspectDevelopmentTarget(db.externalRef!,{
        confirmTarget:ref=>confirmProviderResource({secret:{token:credential.token},config:{}},"supabase",ref),
        readKeys:ref=>projectRequest(ref,"keys",credential.token),
        probe:ref=>projectRequest(ref,"query",credential.token,{query:"select 1 as ok",read_only:true}),
      });
      await asSystem(tx=>tx.update(databases).set({...verified,status:"active",lastError:null,updatedAt:new Date()})
        .where(and(eq(databases.id,db.id),eq(databases.externalRef,db.externalRef!))));
      await writeConfigFile(db.projectId);
      return {verified:true};
    }
  }
  const keys: any[] = await supabase.apiKeys(userId, db.externalRef!);
  const anon = keys.find((k) => k.name === "anon")?.api_key;
  const service = keys.find((k) => k.name === "service_role")?.api_key;
  const probe = await supabase.query(userId, db.externalRef!, "select 1 as ok");
  if (!anon || !Array.isArray(probe)) throw new Error("Could not verify the database connection.");
  const prev = db.secretsEnc ? JSON.parse(await decryptSecret(db.secretsEnc)) : {};
  const secretsEnc = await encryptSecret(JSON.stringify({ ...prev, serviceKey: service }));
  await asSystem((tx) => tx.update(databases).set({
    status: "active", apiUrl: `https://${db.externalRef}.supabase.co`, anonKey: anon,
    secretsEnc, verifiedAt: new Date(), lastError: null, updatedAt: new Date(),
  }).where(eq(databases.id, databaseId)));
  await writeConfigFile(db.projectId);
  return { verified: true };
}

async function runDbMigrate(job: JobRow) {
  const { databaseId, approvalId } = job.input as { databaseId: string; approvalId?: string };
  const save = (migration: MigrationFile, status: "pending" | "applied" | "failed", error?: string) => asSystem((tx) => {
    const values = { databaseId, name: migration.name, checksum: migration.checksum, sql: migration.sql,
      destructive: migration.destructive, status, appliedAt: status === "applied" ? new Date() : null, error: error ?? null };
    return tx.insert(databaseMigrations).values(values).onConflictDoUpdate({
      target: [databaseMigrations.databaseId, databaseMigrations.name], set: values,
      // Concurrent retries must not rewrite an immutable applied migration record.
      setWhere: ne(databaseMigrations.status, "applied"),
    });
  });
  return executeGuardedMigrations({ databaseId, approvalId, userId: job.userId, projectId: job.projectId }, {
    authorizeAdmin: () => asUser(job.userId, (tx) => projectFor(tx, job.userId, job.projectId!, "admin")),
    loadState: async () => {
      const [database] = await asSystem((tx) => tx.select().from(databases).where(eq(databases.id, databaseId)));
      if (!database || database.projectId !== job.projectId) return { database, databases: [], files: {}, applied: [] };
      const files = await asSystem((tx) => filesMap(tx, database.projectId));
      const dedicatedProject = (await projectBookingContext(database.projectId, files)).required;
      const databaseRows = await projectDatabaseRows(database.projectId, dedicatedProject);
      const applied = await asSystem((tx) => tx.select({ databaseId: databaseMigrations.databaseId, name: databaseMigrations.name,
        checksum: databaseMigrations.checksum, status: databaseMigrations.status,
      }).from(databaseMigrations).where(eq(databaseMigrations.databaseId, databaseId)));
      const [approval] = approvalId ? await asSystem((tx) => tx.select().from(approvals).where(and(
        eq(approvals.id, approvalId), eq(approvals.userId, job.userId), eq(approvals.projectId, job.projectId!),
      ))) : [];
      return { database, databases: databaseRows, files, applied, approval, dedicatedProject };
    },
    validateTarget: async (payload) => assertMigrationTarget(payload, await projectDatabaseRows(payload.projectId, payload.dedicatedProject)),
    consumeApproval: async (id, payload) => {
      const [consumed] = await asSystem((tx) => tx.update(approvals).set({ status: "consumed" }).where(and(
        eq(approvals.id, id), eq(approvals.status, "approved"), eq(approvals.kind, "destructive_migration"),
        eq(approvals.userId, job.userId), eq(approvals.projectId, job.projectId!),
        eq(approvals.payloadHash, migrationApprovalHash(payload)), sql`${approvals.expiresAt} > now()`,
      )).returning({ id: approvals.id }));
      return !!consumed;
    },
    pending: (migration) => save(migration, "pending"),
    stage: (migration) => setStage(job.id, "migrate", 50, `Applying ${migration.name}`),
    execute: (migration, payload) => supabase.query(job.userId,payload.databaseRef,migration.sql,{projectId:payload.projectId,environment:payload.environment}),
    applied: (migration) => save(migration, "applied"),
    failed: (migration, error) => save(migration, "failed", error.message),
  });
}
