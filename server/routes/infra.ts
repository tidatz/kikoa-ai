import { connectorCredential, confirmProviderResource, deploymentApprovalPayload } from "../infra/project-connectors.ts";
import { Hono } from "hono";
import { getCookie,setCookie,deleteCookie } from "hono/cookie";
import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  approvals, deployments, projects, projectVersions, projectSpecs, databases, databaseMigrations, domains, dnsRecords, integrations,
  organizations, organizationMembers, profiles,
} from "../../db/schema.ts";
import { asSystem, asUser, type Tx } from "../db.ts";
import { body, ok, bad, conflict, forbidden, notFound, payment } from "../http.ts";
import { userOf, type AuthUser } from "../auth.ts";
import { projectFor, createApproval, recordInstantApproval } from "../access.ts";
import { enqueueJob } from "../jobs.ts";
import { entitlements, hasFeature } from "../billing/entitlements.ts";
import { latestVersion, filesMap } from "../engine/files.ts";
import { checkedProjectDatabase, projectBookingContext, projectDatabaseRows } from "../infra/project-db-config.ts";
import { executeGuardedRollback, RollbackGuardError } from "../infra/rollback-guard.ts";
import { RuntimeDeploymentError, runtimeDeploymentConfirmation, type RuntimeDeployRequest } from "../infra/template-runtime-deploy.ts";
import { checkTemplateRuntimeDeployment, reviewTemplateRuntimeDeployment } from "../infra/template-runtime-service.ts";
import { prepareMigrationPlan } from "../infra/migration-guard.ts";
import { DEPLOY_PROVIDERS, availableProfiles, TECH_PROFILES } from "../engine/registry.ts";
import { rollbackNetlify, attachPlatformAlias, detachPlatformAlias } from "../infra/deploy.ts";
import { ZURI_SCHEMA_CHECK, zuriSchemaResult } from "../infra/zuri-readiness.ts";
import { supabase, INTROSPECT_SQL, managementToken, projectRequest } from "../infra/supabase.ts";
import { beginSupabaseConsent,exchangeSupabaseConsent,oauthConfig,oauthDevelopmentGrant,saveOAuthDevelopmentGrant,
  verifySupabaseConsent,OAUTH_COOKIE,OAUTH_TTL } from "../infra/supabase-oauth.ts";
import { verifyDatabase } from "../worker.ts";
import { sandboxStatus } from "../infra/sandbox.ts";
import { backendReasons } from "../../src/lib/backend-permission.ts";
import { decideDevelopmentSlot, inspectDevelopmentTarget } from "../infra/guided-database.ts";
import {
  apexOf, requiredRecords, routingTarget, verifyRecord, observe, cloudflareZone,
  planCloudflareChanges, applyCloudflareChanges,
} from "../infra/dns.ts";
import { configuredPublishBase, isHostOrChild, isProviderHostname, normalHostname } from "../infra/hosted-domains.ts";
import { isPublicHostingAddress, probeCustomProject } from "../infra/hosting-probe.ts";
import { domainHttpsReady,shouldAttachDomain } from "../infra/dns-verification.ts";
import { VERCEL_PRODUCTION_BLOCK } from "../infra/external-release.ts";
import { saveIntegration, publicIntegration, USER_PROVIDERS } from "../infra/integrations.ts";
import { randomToken, sha256 } from "../crypto.ts";
import { getSetting } from "../settings.ts";
import { rateLimit } from "../ratelimit.ts";
import { audit } from "../audit.ts";
import { reviewForPreview, reviewMarker, ReleaseReadinessError } from "../infra/application-release.ts";
import { getReleasePreview, releaseCandidate } from "../infra/application-release-service.ts";
import { REVIEW_CASES } from "../../src/lib/release-review.ts";

type Env = { Variables: { user: AuthUser } };
export const infraRoutes = new Hono<Env>();
const origin = (c: any) => new URL(c.req.url).origin;

/* ---------------------------------------------------------------- capabilities */

infraRoutes.get("/capabilities", async (c) => {
  const u = userOf(c);
  const rows = await asSystem((tx) => tx.select({ provider: integrations.provider, scope: integrations.scope, ownerId: integrations.ownerId, status: integrations.status }).from(integrations));
  const connected = rows.filter((r: any) => r.status === "connected" && (r.scope === "platform" || r.ownerId === u.id))
    .map((r: any) => r.provider).filter((provider:string)=>provider !== "vercel_sandbox");
  if ((await sandboxStatus()).configured) connected.push("vercel_sandbox");
  return ok(c, {
    profiles: availableProfiles(connected),
    deployProviders: DEPLOY_PROVIDERS.map((d) => ({ ...d, available: !(d as any).planned && d.requires.every((r) => connected.includes(r)) })),
    dnsProviders: [{ id: "manual", name: "Manual DNS", available: true }, { id: "cloudflare", name: "Cloudflare DNS", available: connected.includes("cloudflare") }],
    databaseProviders: [{ id: "supabase", name: "Supabase PostgreSQL", available: connected.includes("supabase") }],
    registrar: { available: false, note: "KIKOA is not a domain registrar. Buy a domain from any registrar, then connect it here." },
    kikoaHosting: { wildcardConfigured: !!configuredPublishBase(process.env.KIKOA_PUBLISH_BASE_DOMAIN, process.env.KIKOA_PUBLISH_WILDCARD_VERIFIED) },
    connected,
  });
});

/* ---------------------------------------------------------------- deployments */

infraRoutes.get("/deployments", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, (tx) => tx.select({ d: deployments, projectName: projects.name }).from(deployments)
    .innerJoin(projects, eq(projects.id, deployments.projectId)).orderBy(desc(deployments.createdAt)).limit(100));
  return ok(c, list.map((r: any) => ({ ...r.d, projectName: r.projectName })));
});

infraRoutes.get("/projects/:id/deployments", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, async (tx) => {
    await projectFor(tx, u.id, c.req.param("id"));
    return tx.select().from(deployments).where(eq(deployments.projectId, c.req.param("id"))).orderBy(desc(deployments.createdAt)).limit(50);
  });
  return ok(c, list);
});

infraRoutes.post("/projects/:id/deployments", rateLimit("deploy", 10, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ provider: z.enum(["kikoa", "netlify", "vercel"]), environment: z.enum(["preview", "production"]),
    versionId: z.string().uuid().optional(), targetId: z.string().max(160).optional(),
    review: z.object({ previewId: z.string().uuid(), cases: z.array(z.enum(REVIEW_CASES.map(check=>check.id))).length(REVIEW_CASES.length) }).strict().optional(),
  }));
  if(input.environment==="production" && input.provider==="vercel")throw bad(VERCEL_PRODUCTION_BLOCK);
  if(input.environment==="production" && input.provider==="netlify" && !input.targetId)
    throw bad("Choose an existing Netlify production site explicitly before requesting approval.");
  const targetProvider = input.provider;
  if (input.targetId) {
    if (targetProvider === "kikoa") throw bad("KIKOA Hosting does not accept an external destination.");
    await asUser(u.id, async (tx) => {
      await projectFor(tx, u.id, c.req.param("id"), "write");
      if (!hasFeature(await entitlements(tx, u.id), "deployments")) throw payment("External deployment providers are included from the Starter package.");
    });
  }
  const target = input.targetId && targetProvider !== "kikoa"
    ? await confirmProviderResource(await connectorCredential(u.id, targetProvider), targetProvider, input.targetId) : null;
  const dep = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "write");
    const ent = await entitlements(tx, u.id);
    if (input.provider !== "kikoa" && !hasFeature(ent, "deployments")) throw payment("External deployment providers are included from the Starter package.");
    if (input.provider !== "kikoa") {
      const [i] = await tx.select().from(integrations).where(and(eq(integrations.ownerId, u.id), eq(integrations.provider, input.provider), eq(integrations.status, "connected")));
      if (!i) throw bad(`Connect ${input.provider} in Settings → Integrations first.`);
    }
    if (project.techProfile === "vite-react" && input.provider === "kikoa") throw bad("React + Vite projects deploy through Netlify or Vercel (they need a build step).");
    const version = input.versionId
      ? (await tx.select().from(projectVersions).where(and(eq(projectVersions.id, input.versionId), eq(projectVersions.projectId, project.id))))[0]
      : await latestVersion(tx, project.id);
    if (!version) throw bad("Build the project first; there is no checkpoint to deploy.");
    const logs = [`${new Date().toISOString()} Deployment requested for checkpoint #${version.number}`];
    try {
      const candidate = await releaseCandidate(tx, project, version, input.environment === "production");
      if (input.environment === "production" && candidate.required) {
        await projectFor(tx, u.id, project.id, "admin");
        if (!input.review) throw new ReleaseReadinessError("A project owner or admin must record the workflow checks on a matching backend preview before production.");
        const p = await getReleasePreview(tx, project.id, input.review.previewId);
        logs.push(reviewMarker(reviewForPreview(p, { actorId:u.id, projectId:project.id, versionId:version.id,
          content:candidate.fingerprint, provider:input.provider }, input.review.cases)));
      }
    } catch (e) { if (e instanceof ReleaseReadinessError) throw conflict(e.message); throw e; }
    const [d] = await tx.insert(deployments).values({ projectId: project.id, userId: u.id, versionId: version.id, provider: input.provider, environment: input.environment, status: "checking", providerSiteId: target?.id,
      logs }).returning();
    if (input.environment === "production") {
      const ap = await createApproval(tx, { userId: u.id, projectId: project.id, kind: "production_deploy",
        summary: `Publish "${project.name}" checkpoint #${version.number} to production on ${input.provider}${target ? ` → ${target.name} (${target.id})` : ""}`, payload: deploymentApprovalPayload(d) });
      await tx.update(deployments).set({ approvalId: ap.id }).where(eq(deployments.id, d.id));
    }
    return d;
  });
  const { job } = await enqueueJob({ userId: u.id, projectId: dep.projectId, kind: "deploy", input: { deploymentId: dep.id, origin: origin(c) }, coins: 0, reason: "Deploy", origin: origin(c) });
  return ok(c, { deployment: dep, jobId: job.id }, 202);
});

infraRoutes.post("/deployments/:id/rollback", async (c) => {
  const u = userOf(c);
  await body(c, z.object({ confirm: z.literal(true) }).strict());
  let target;
  try {
    target = await executeGuardedRollback({
      load: () => asUser(u.id, async tx => {
        const [target] = await tx.select().from(deployments).where(eq(deployments.id, c.req.param("id")));
        if (!target) throw notFound("Deployment");
        const [version] = target.versionId ? await tx.select({ id: projectVersions.id, projectId: projectVersions.projectId, files: projectVersions.files })
          .from(projectVersions).where(and(eq(projectVersions.id, target.versionId), eq(projectVersions.projectId, target.projectId))) : [];
        return { target, version: version ?? null };
      }),
      authorize: projectId => asUser(u.id, tx => projectFor(tx, u.id, projectId, "write")),
      checkDatabase: (projectId, files, binding) => checkedProjectDatabase(projectId, files, "production",
        { expectedBinding: binding, requireBinding: true, freshRuntimeCheck: true }),
      promote: async destination => { if (destination.provider === "netlify") await rollbackNetlify(u.id, destination.providerSiteId!, destination.providerDeployId!); },
      record: destination => asSystem(async tx => {
        await projectFor(tx, u.id, destination.projectId, "write");
        await recordInstantApproval(tx, { userId: u.id, projectId: destination.projectId, kind: "production_deploy",
          summary: `Rollback to deployment ${destination.id}`, payload: { rollback: destination.id, versionId: destination.versionId } });
        await tx.update(deployments).set({ status: "superseded" }).where(and(eq(deployments.projectId, destination.projectId), eq(deployments.provider, destination.provider), eq(deployments.environment, "production"), eq(deployments.status, "live")));
        await tx.update(deployments).set({ status: "live", logs: [...(destination.logs as string[]), `${new Date().toISOString()} Restored as live (rollback)`] }).where(eq(deployments.id, destination.id));
      }),
    });
  } catch (error) {
    if (error instanceof RollbackGuardError) throw bad(error.message);
    throw error;
  }
  await audit({ actorId: u.id, action: "deployment.rollback", targetType: "deployment", targetId: target.id });
  return ok(c, { rolledBackTo: target.id });
});

/* ---------------------------------------------------------------- approvals */

infraRoutes.get("/approvals", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, (tx) => tx.select().from(approvals).where(eq(approvals.userId, u.id)).orderBy(desc(approvals.createdAt)).limit(50));
  return ok(c, list.map((a: any) => ({ ...a, status: a.status === "pending" && new Date(a.expiresAt) < new Date() ? "expired" : a.status })));
});

infraRoutes.post("/approvals/:id/decide", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ decision: z.enum(["approve", "reject"]) }));
  const ap = await asUser(u.id, async (tx) => {
    const [a] = await tx.select().from(approvals).where(eq(approvals.id, c.req.param("id")));
    if (!a || a.userId !== u.id) throw notFound("Approval");
    if (a.status !== "pending") throw conflict(`This approval is already ${a.status}.`);
    if (new Date(a.expiresAt) < new Date()) throw conflict("This approval expired. Start the action again.");
    return a;
  });
  if (ap.kind === "production_deploy" && input.decision === "approve") {
    const [d] = await asUser(u.id, (tx) => tx.select({ status: deployments.status }).from(deployments)
      .where(and(eq(deployments.id, (ap.payload as any).deploymentId), eq(deployments.userId, u.id))));
    if (d?.status !== "awaiting_approval") throw conflict("Wait for the deployment checks to complete before approving.");
  }
  const [decided] = await asSystem((tx) => tx.update(approvals).set({ status: input.decision === "approve" ? "approved" : "rejected", decidedAt: new Date() })
    .where(and(eq(approvals.id, ap.id), eq(approvals.status, "pending"))).returning({ id: approvals.id }));
  if (!decided) throw conflict("This approval was already decided.");
  await audit({ actorId: u.id, action: `approval.${input.decision}`, targetType: "approval", targetId: ap.id, metadata: { kind: ap.kind } });
  const p: any = ap.payload;
  if (input.decision === "reject") {
    if (ap.kind === "production_deploy" && p.deploymentId) await asSystem((tx) => tx.update(deployments).set({ status: "failed", error: "Production approval rejected" }).where(eq(deployments.id, p.deploymentId)));
    if (ap.kind === "paid_service" && p.databaseId) await asSystem((tx) => tx.delete(databases).where(and(eq(databases.id, p.databaseId), eq(databases.status, "requested"))));
    return ok(c, { status: "rejected" });
  }
  let jobId: string | null = null;
  if (ap.kind === "production_deploy" && p.deploymentId) {
    jobId = (await enqueueJob({ userId: u.id, projectId: ap.projectId, kind: "deploy", input: { deploymentId: p.deploymentId, origin: origin(c) }, coins: 0, reason: "Deploy", origin: origin(c) })).job.id;
  } else if (ap.kind === "paid_service" && p.databaseId) {
    jobId = (await enqueueJob({ userId: u.id, projectId: ap.projectId, kind: "db_provision", input: { databaseId: p.databaseId, organizationId: p.organizationId, region: p.region }, coins: 0, reason: "Provision database", origin: origin(c) })).job.id;
  } else if (ap.kind === "destructive_migration" && p.databaseId) {
    jobId = (await enqueueJob({ userId: u.id, projectId: ap.projectId, kind: "db_migrate", input: { databaseId: p.databaseId, approvalId: ap.id }, coins: 0, reason: "Migrate database", origin: origin(c) })).job.id;
  }
  return ok(c, { status: "approved", jobId });
});

/* ---------------------------------------------------------------- databases */

infraRoutes.get("/databases", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, (tx) => tx.select({
    id: databases.id, projectId: databases.projectId, projectName: projects.name, provider: databases.provider, environment: databases.environment, name: databases.name,
    status: databases.status, externalRef: databases.externalRef, region: databases.region, apiUrl: databases.apiUrl, verifiedAt: databases.verifiedAt, lastError: databases.lastError, createdAt: databases.createdAt,
  }).from(databases).innerJoin(projects, eq(projects.id, databases.projectId)).orderBy(desc(databases.createdAt)));
  return ok(c, list);
});

// An explicit check, not part of page loads. Only queries the assigned development database.
infraRoutes.get("/projects/:id/zuri-development-readiness", rateLimit("zuri-dev-readiness", 10, 60_000), async c => {
  const u = userOf(c);
  const { project, files } = await asUser(u.id, async tx => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "admin");
    return { project, files: await filesMap(tx, project.id) };
  });
  const ctx = await projectBookingContext(project.id, files);
  if (ctx.contracts.length !== 1 || ctx.contracts[0].id !== "zuri")
    throw bad("This verification is only for the Zuri booking system.");
  const ready = await checkedProjectDatabase(project.id, files, "development");
  if (!ready.binding || !ready.config || ready.error) {
    return ok(c, { ...zuriSchemaResult(null), stage: "configuration", detail: ready.error ?? "Connect a dedicated development database first." });
  }
  const rows = await supabase.queryReadOnly(u.id, ready.binding.projectRef, ZURI_SCHEMA_CHECK,{projectId:project.id,environment:"development"});
  return ok(c, { ...zuriSchemaResult(rows), stage: "schema" });
});

infraRoutes.get("/supabase/organizations", async (c) => {
  const u = userOf(c);
  const orgs = await supabase.organizations(u.id);
  return ok(c, (orgs ?? []).map((o: any) => ({ id: o.id, name: o.name })));
});

// Explicit, plan-bound permission. Only an existing development resource is supported here.
const guidedBody = z.object({ specId: z.string().uuid(), projectRef: z.string().regex(/^[a-z0-9]{20}$/),
  grant: z.literal("attach-existing-development") }).strict();

async function guidedPlan(tx: Tx, userId: string, projectId: string, specId: string) {
  const { project } = await projectFor(tx, userId, projectId, "admin");
  if (!hasFeature(await entitlements(tx, userId), "database")) throw payment("Database integration is included from the Starter package.");
  const [spec] = await tx.select().from(projectSpecs).where(eq(projectSpecs.projectId, project.id)).orderBy(desc(projectSpecs.version)).limit(1);
  if (spec?.id !== specId || !backendReasons(spec as Parameters<typeof backendReasons>[0]).length)
    throw conflict("This backend request no longer matches the current plan. Reload the project and review the request again.");
  return project;
}

const OAuthCookieOptions = {httpOnly:true,secure:true,sameSite:"Lax" as const,path:"/"};

infraRoutes.get("/projects/:id/supabase-oauth/status", rateLimit("supabase-oauth-status", 25, 60_000), async c=>{
  const u=userOf(c), projectId=c.req.param("id");
  await asUser(u.id,tx=>projectFor(tx,u.id,projectId,"admin"));
  const cfg=oauthConfig();
  if(!cfg || origin(c)!==cfg.origin)return ok(c,{enabled:false});
  const grant=await oauthDevelopmentGrant(u.id,projectId);
  return ok(c,{enabled:true,...(grant ? {grant:{projectRef:grant.projectRef,name:grant.name}} : {})});
});

infraRoutes.post("/projects/:id/supabase-oauth/start",rateLimit("supabase-oauth-start",8,60_000),async c=>{
  const u=userOf(c),projectId=c.req.param("id"),cfg=oauthConfig();
  if(!cfg || cfg.origin!==origin(c))throw conflict("Supabase OAuth is not enabled on this site.");
  const {specId}=await body(c,z.object({specId:z.string().uuid()}).strict());
  await asUser(u.id,tx=>guidedPlan(tx,u.id,projectId,specId));
  const attempt=await beginSupabaseConsent(cfg,{userId:u.id,projectId,specId});
  setCookie(c,OAUTH_COOKIE,attempt.cookie,{...OAuthCookieOptions,maxAge:OAUTH_TTL});
  return ok(c,{authorizationUrl:attempt.authorizationUrl});
});

infraRoutes.get("/supabase-oauth/callback",rateLimit("supabase-oauth-callback",12,60_000),async c=>{
  const u=userOf(c),cfg=oauthConfig(), here=origin(c);
  const cookie=getCookie(c,OAUTH_COOKIE);
  deleteCookie(c,OAUTH_COOKIE,OAuthCookieOptions);
  c.header("Referrer-Policy","no-referrer");
  if(!cfg || cfg.origin!==here)return c.redirect("/build?supabaseOAuth=error",303);
  const attempt=await verifySupabaseConsent(cookie,c.req.query("state"),u.id,here);
  if(!attempt)return c.redirect("/build?supabaseOAuth=error",303);
  const workspace=`/app/projects/${attempt.projectId}?supabaseOAuth=`;
  if(c.req.query("error"))return c.redirect(workspace+"denied",303);
  try {
    await asUser(u.id,tx=>guidedPlan(tx,u.id,attempt.projectId,attempt.specId));
    const grant=await exchangeSupabaseConsent(cfg,c.req.query("code")??"",attempt.verifier);
    const project=await confirmProviderResource({secret:{token:grant.accessToken},config:{}},"supabase",grant.projectRef);
    await asUser(u.id,tx=>guidedPlan(tx,u.id,attempt.projectId,attempt.specId));
    await saveOAuthDevelopmentGrant(u.id,attempt.projectId,grant,{projectRef:project.id,name:project.name,specId:attempt.specId,oauthClientId:cfg.clientId});
    return c.redirect(workspace+"granted",303);
  } catch { return c.redirect(workspace+"error",303); }
});

infraRoutes.post("/projects/:id/backend-permission", rateLimit("backend-permission", 8, 60_000), async c => {
  const u = userOf(c);
  const { specId, projectRef, grant } = await body(c, guidedBody);
  const id = c.req.param("id");
  await asUser(u.id, tx => guidedPlan(tx, u.id, id, specId));

  // No failed slot is reserved, and no privileged provider key is written to KIKOA.
  const {token}=await managementToken(u.id,projectRef,{projectId:id,environment:"development"});
  const cred={secret:{token},config:{}};
  let verified: Awaited<ReturnType<typeof inspectDevelopmentTarget>>;
  try {
    verified = await inspectDevelopmentTarget(projectRef, {
      confirmTarget: ref => confirmProviderResource(cred, "supabase", ref),
      readKeys: ref => projectRequest(ref,"keys",token),
      probe: ref => projectRequest(ref,"query",token,{query:"select 1 as ok",read_only:true}),
    });
  } catch {
    throw bad("Could not verify that Supabase project. Check access or choose another development project. Nothing was connected.");
  }

  const receipt = await asSystem(async tx => {
    // System scope is needed to reject cross-project reuse without disclosing other owners' rows.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"dev-binding:" + projectRef}, 0))`);
    await tx.execute(sql`select id from projects where id = ${id} for update`);
    const project = await guidedPlan(tx, u.id, id, specId);
    const rows = await tx.select({ id: databases.id, projectId: databases.projectId, environment: databases.environment,
      externalRef: databases.externalRef, status: databases.status, verifiedAt: databases.verifiedAt,
      hasSecrets: sql<boolean>`case when ${databases.projectId} = ${id} then ${databases.secretsEnc} is not null else false end`,
    }).from(databases).where(sql`${databases.projectId} = ${id} or ${databases.externalRef} = ${projectRef}`).for("update");
    const slot = decideDevelopmentSlot(rows, id, projectRef);
    if (slot.action === "conflict") throw conflict("This database is already in use or this workspace already has a development database. No binding was changed.");
    if (slot.action === "reuse") return { databaseId: slot.id, environment: "development", connectionVerified: true as const };

    let databaseId: string;
    if (slot.action === "recover") {
      const [migration] = await tx.select({ id: databaseMigrations.id }).from(databaseMigrations)
        .where(eq(databaseMigrations.databaseId, slot.id)).limit(1);
      if (migration) throw conflict("The existing connection has migration history. No binding was changed.");
      await tx.update(databases).set({ ...verified, externalRef: projectRef, status: "active", region: null, lastError: null, updatedAt: new Date() }).where(eq(databases.id, slot.id));
      databaseId = slot.id;
    } else {
      const [db] = await tx.insert(databases).values({ ...verified, projectId: id, name: `kikoa-${project.slug}-dev`.slice(0, 60),
        environment: "development", status: "active", externalRef: projectRef }).returning({ id: databases.id });
      databaseId = db.id;
    }
    await recordInstantApproval(tx, { userId: u.id, projectId: id, kind: "backend_connection",
      summary: "Connect the explicitly selected existing Supabase project for development only.",
      payload: { specId, projectRef, databaseId, grant } });
    return { databaseId, environment: "development", connectionVerified: true as const };
  });
  return ok(c, receipt);
});

infraRoutes.post("/projects/:id/databases", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({
    environment: z.enum(["development", "production"]), mode: z.enum(["create", "existing"]),
    organizationId: z.string().max(100).optional(), region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/).optional(), projectRef: z.string().regex(/^[a-z0-9]{20}$/).optional(),
  }));
  if (input.mode === "existing" && input.projectRef) {
    await asUser(u.id, async (tx) => {
      await projectFor(tx, u.id, c.req.param("id"), "admin");
      if (!hasFeature(await entitlements(tx, u.id), "database")) throw payment("Database integration is included from the Starter package.");
    });
    await confirmProviderResource(await connectorCredential(u.id, "supabase"), "supabase", input.projectRef);
  }
  const res = await asUser(u.id, async (tx) => {
    const { project } = await projectFor(tx, u.id, c.req.param("id"), "admin");
    const ent = await entitlements(tx, u.id);
    if (!hasFeature(ent, "database")) throw payment("Database integration is included from the Starter package.");
    if (input.mode === "existing" && !input.projectRef) throw bad("Choose the Supabase project.");
    const [exists] = await tx.select().from(databases).where(and(eq(databases.projectId, project.id), eq(databases.environment, input.environment)));
    if (exists) throw conflict(`A ${input.environment} database already exists for this project.`);
    const [db] = await tx.insert(databases).values({ projectId: project.id, environment: input.environment, name: `kikoa-${project.slug}-${input.environment === "production" ? "prod" : "dev"}`.slice(0, 60),
      status: input.mode === "existing" ? "provisioning" : "requested", externalRef: input.projectRef ?? null }).returning();
    if (input.mode === "create") {
      if (!input.organizationId) throw bad("Choose the Supabase organization.");
      const ap = await asSystem((stx) => createApproval(stx, { userId: u.id, projectId: project.id, kind: "paid_service",
        summary: `Create Supabase project "${db.name}" (${input.region ?? "eu-central-1"}) in your Supabase organization. Supabase may bill your account depending on your Supabase plan.`,
        payload: { databaseId: db.id, organizationId: input.organizationId, region: input.region ?? "eu-central-1" } }));
      return { database: db, approvalId: ap.id };
    }
    return { database: db, approvalId: null };
  });
  if (input.mode === "existing") {
    try { await verifyDatabase(u.id, res.database.id); }
    catch (e) {
      await asSystem((tx) => tx.update(databases).set({ status: "failed", lastError: (e as Error).message.slice(0, 300) }).where(eq(databases.id, res.database.id)));
      throw e;
    }
  }
  if (input.mode === "existing") {
    const [active] = await asUser(u.id, (tx) => tx.select({ id: databases.id, status: databases.status, projectId: databases.projectId, environment: databases.environment })
      .from(databases).where(eq(databases.id, res.database.id)));
    return ok(c, { database: active, approvalId: null }, 201);
  }
  return ok(c, { database: { id: res.database.id, status: res.database.status }, approvalId: res.approvalId }, 201);
});

async function dbFor(userId: string, id: string, need: "read" | "write" | "admin" = "read") {
  return asUser(userId, async (tx) => {
    const [d] = await tx.select().from(databases).where(eq(databases.id, id));
    if (!d) throw notFound("Database");
    await projectFor(tx, userId, d.projectId, need);
    return d;
  });
}

infraRoutes.post("/databases/:id/template-runtime/deploy", rateLimit("template-runtime-deploy", 4, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ versionId: z.string().uuid(), environment: z.enum(["development", "production"]),
    confirm: z.literal(true), confirmation: z.string().max(100) }).strict());
  const d = await dbFor(u.id, c.req.param("id"), "admin");
  try {
    const request = await reviewTemplateRuntimeDeployment({ ...input, actorId: u.id, projectId: d.projectId, databaseId: d.id });
    const { job } = await enqueueJob({ userId: u.id, projectId: d.projectId, kind: "template_runtime_deploy",
      input: { ...request }, coins: 0, reason: "Deploy payment backend", origin: origin(c) });
    return ok(c, { jobId: job.id, status: "queued", versionId: input.versionId, environment: input.environment }, 202);
  } catch (error) {
    if (error instanceof RuntimeDeploymentError) throw bad(error.message);
    throw error;
  }
});

infraRoutes.post("/databases/:id/template-runtime/verify", rateLimit("template-runtime-verify", 10, 60_000), async (c) => {
  const signal = AbortSignal.timeout(15_000);
  const u = userOf(c);
  const input = await body(c, z.object({ versionId: z.string().uuid(), environment: z.enum(["development", "production"]) }).strict());
  const d = await dbFor(u.id, c.req.param("id"), "admin");
  const request: RuntimeDeployRequest = { ...input, actorId: u.id, projectId: d.projectId, databaseId: d.id,
    confirm: true, confirmation: runtimeDeploymentConfirmation(input.environment) };
  try {
    const result = await checkTemplateRuntimeDeployment(request, signal);
    return ok(c, { ready: !!result.evidence, error: result.error, versionId: input.versionId,
      environment: input.environment, checkedAt: result.evidence?.checkedAt ?? null });
  } catch (error) {
    if (error instanceof RuntimeDeploymentError) throw bad(error.message);
    throw error;
  }
});

infraRoutes.post("/databases/:id/verify", async (c) => {
  const u = userOf(c);
  const d = await dbFor(u.id, c.req.param("id"), "write");
  if (!d.externalRef) throw bad("This database has not been created yet.");
  try { await verifyDatabase(u.id, d.id); }
  catch (e) {
    await asSystem((tx) => tx.update(databases).set({ status: "failed", lastError: (e as Error).message.slice(0, 300) }).where(eq(databases.id, d.id)));
    throw e;
  }
  return ok(c, { verified: true });
});

infraRoutes.get("/databases/:id", async (c) => {
  const u = userOf(c);
  const d = await dbFor(u.id, c.req.param("id"));
  const migrations = await asUser(u.id, (tx) => tx.select().from(databaseMigrations).where(eq(databaseMigrations.databaseId, d.id)).orderBy(desc(databaseMigrations.createdAt)));
  let schema: any = null, health: any = null, backups: any = null, error: string | null = null;
  if (d.status === "active") {
    try {
      const [r] = await supabase.queryReadOnly(u.id,d.externalRef!,INTROSPECT_SQL,d);
      schema = r?.schema ?? null;
      health = await supabase.health(u.id, d.externalRef!,d).catch(() => null);
      backups = await supabase.backups(u.id, d.externalRef!,d).catch((e: Error) => ({ error: e.message }));
    } catch (e) { error = (e as Error).message; }
  }
  const { secretsEnc, ...safe } = d;
  void secretsEnc;
  return ok(c, { database: safe, migrations, schema, health, backups, error, connection: d.status === "active" ? { restUrl: `${d.apiUrl}/rest/v1`, authUrl: `${d.apiUrl}/auth/v1`, anonKey: d.anonKey, note: "The service-role key and database password are stored encrypted on the server and are never shown." } : null });
});

infraRoutes.post("/databases/:id/migrate", async (c) => {
  const u = userOf(c);
  const d = await dbFor(u.id, c.req.param("id"), "admin");
  if (d.status !== "active") throw bad("The database must be active and verified first.");
  const { job } = await enqueueJob({ userId: u.id, projectId: d.projectId, kind: "db_migrate", input: { databaseId: d.id }, coins: 0, reason: "Migrate", origin: origin(c) });
  return ok(c, { jobId: job.id }, 202);
});

infraRoutes.post("/databases/:id/destructive-approval", async (c) => {
  const u = userOf(c);
  const d = await dbFor(u.id, c.req.param("id"), "admin");
  const files = await asUser(u.id, (tx) => filesMap(tx, d.projectId));
  const applied = await asUser(u.id, (tx) => tx.select().from(databaseMigrations).where(eq(databaseMigrations.databaseId, d.id)));
  let plan: ReturnType<typeof prepareMigrationPlan>;
  try {
    const dedicatedProject = (await projectBookingContext(d.projectId, files)).required;
    plan = prepareMigrationPlan({ userId: u.id, projectId: d.projectId, databaseId: d.id }, {
      database: d, databases: await projectDatabaseRows(d.projectId, dedicatedProject), files, applied, dedicatedProject,
    });
  } catch (error) { throw bad((error as Error).message); }
  const pending = plan.pending.filter(migration => migration.destructive);
  if (!pending.length) throw bad("No destructive migration is waiting.");
  const ap = await asSystem((tx) => createApproval(tx, { userId: u.id, projectId: d.projectId, kind: "destructive_migration",
    summary: `Apply destructive migration(s) ${pending.map(m => m.name).join(", ")} to the ${d.environment} database. Data may be permanently removed.`,
    payload: plan.payload }));
  return ok(c, { approvalId: ap.id });
});

/* ---------------------------------------------------------------- domains & DNS */

async function hostingConfig(c: any) {
  const hosting = await getSetting("platform.hosting");
  const canonical = process.env.URL;
  const urlHost = canonical ? new URL(canonical).hostname : null;
  const envHosts = (process.env.KIKOA_APP_HOSTS ?? "").split(",").map(normalHostname).filter(Boolean);
  const appHosts = (hosting.appHosts ?? []).map(normalHostname).filter(Boolean);
  const siteHost = appHosts[0] ?? normalHostname(urlHost) ?? normalHostname(new URL(c.req.url).hostname);
  if (!siteHost) throw bad("KIKOA's platform DNS target is not configured yet.");
  return {
    target: { provider: "kikoa", ...routingTarget("kikoa", siteHost) },
    siteId: hosting.netlifySiteId ?? process.env.SITE_ID ?? null,
    protectedHosts: [siteHost, ...appHosts, ...envHosts],
    publishBase: normalHostname(process.env.KIKOA_PUBLISH_BASE_DOMAIN),
  };
}

async function requireCustomDomainPlan(tx: Tx, userId: string) {
  const ent = await entitlements(tx, userId);
  if (ent.plan.priceTzs <= 0 || !hasFeature(ent, "custom_domains")) throw payment("Connecting a custom domain requires an eligible paid package.");
}

async function requireKikoaPublish(tx: Tx, projectId: string) {
  const [live] = await tx.select({ id: deployments.id }).from(deployments).where(and(eq(deployments.projectId, projectId),
    eq(deployments.provider, "kikoa"), eq(deployments.environment, "production"), eq(deployments.status, "live"),
    sql`${deployments.verifiedAt} is not null`)).limit(1);
  if (!live) throw bad("Publish this project to KIKOA Hosting before connecting a custom domain. Domains for Netlify or Vercel deployments are managed in that provider's dashboard.");
}

infraRoutes.get("/domains", async (c) => {
  const u = userOf(c);
  const list = await asUser(u.id, async (tx) => {
    const ds = await tx.select().from(domains).where(eq(domains.ownerId, u.id)).orderBy(desc(domains.createdAt));
    const recs = ds.length ? await tx.select().from(dnsRecords).where(inArray(dnsRecords.domainId, ds.map((d: any) => d.id))) : [];
    return ds.map((d: any) => ({ ...d, records: recs.filter((r: any) => r.domainId === d.id) }));
  });
  return ok(c, list);
});

infraRoutes.post("/domains", rateLimit("domains", 10, 60_000), async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ hostname: z.string().trim().toLowerCase().max(253), projectId: z.string().uuid() }));
  const host = normalHostname(input.hostname);
  if (!host) throw bad("Enter a hostname like example.co.tz or www.example.com, without https:// or a path.");
  const cfg = await hostingConfig(c);
  if (isProviderHostname(host) || cfg.protectedHosts.includes(host) || isHostOrChild(host, cfg.publishBase)) {
    throw bad("KIKOA and hosting-provider hostnames cannot be connected as customer domains.");
  }
  const result = await asUser(u.id, async (tx) => {
    await projectFor(tx, u.id, input.projectId, "admin");
    await requireCustomDomainPlan(tx, u.id);
    await requireKikoaPublish(tx, input.projectId);
    const [taken] = await asSystem((stx) => stx.select({ id: domains.id }).from(domains).where(eq(domains.hostname, host)));
    if (taken) throw conflict("This domain is already connected to a KIKOA account.");
    const [d] = await tx.insert(domains).values({ ownerId: u.id, projectId: input.projectId, hostname: host, verificationToken: randomToken(16), status: "pending_dns" }).returning();
    const records = requiredRecords(host, d.verificationToken, cfg.target);
    await tx.insert(dnsRecords).values(records.map((r) => ({ domainId: d.id, ...r })));
    return { ...d, records, target: cfg.target };
  });
  return ok(c, result, 201);
});

async function domainFor(userId: string, id: string, manage = false) {
  return asUser(userId, async (tx) => {
    const [d] = await tx.select().from(domains).where(and(eq(domains.id, id), eq(domains.ownerId, userId)));
    if (!d) throw notFound("Domain");
    if (manage) {
      if (!d.projectId) throw bad("This domain is no longer linked to a project.");
      await projectFor(tx, userId, d.projectId, "admin");
      await requireCustomDomainPlan(tx, userId);
    }
    return d;
  });
}

/** Verify DNS, attach the alias, then check HTTPS serves this exact project rather than a generic certificate. */
infraRoutes.post("/domains/:id/check", rateLimit("dns-check", 20, 60_000), async (c) => {
  const u = userOf(c);
  const d = await domainFor(u.id, c.req.param("id"), true);
  const input = c.req.header("content-type")?.includes("application/json")
    ? await body(c,z.object({ attach:z.literal(true).optional(),hostname:z.string().max(253).optional() }).strict()) : {};
  if (input.attach && input.hostname !== d.hostname) throw conflict("Review the exact domain before authorizing the hosting connection.");
  await asUser(u.id, (tx) => requireKikoaPublish(tx, d.projectId!));
  const cfg = await hostingConfig(c);
  const wanted = requiredRecords(d.hostname, d.verificationToken, cfg.target);
  const results = await Promise.all(wanted.map(async (record) => ({ ...record, ...await verifyRecord(record) })));
  // Do not invalidate a formerly verified route if the resolver itself timed out.
  if (results.some(r=>r.indeterminate)) throw conflict("DNS checks did not complete. The previous domain status was kept; retry in a moment.");
  const ownership = results.find((r) => r.purpose === "ownership")?.ok ?? false;
  const routingRecord = results.find((r) => r.purpose === "routing");
  const routing = routingRecord?.ok ?? false;
  const now = new Date();
  // Store current DNS evidence before the HTTPS probe: the public route checks these fields.
  await asUser(u.id, async (tx) => {
    const existing = await tx.select().from(dnsRecords).where(eq(dnsRecords.domainId, d.id));
    for (const { ok: verified, seen, detail: _detail, indeterminate: _indeterminate, ...record } of results) {
      const row = existing.find((r: typeof dnsRecords.$inferSelect) => r.purpose === record.purpose);
      const values = { ...record, status: verified ? "verified" : seen.length ? "mismatch" : "required", observedValues: seen };
      if (row) await tx.update(dnsRecords).set(values).where(eq(dnsRecords.id, row.id));
      else await tx.insert(dnsRecords).values({ domainId: d.id, ...values });
    }
    await tx.update(domains).set({ ownershipVerifiedAt: ownership ? d.ownershipVerifiedAt ?? now : null,
      dnsVerifiedAt: routing ? d.dnsVerifiedAt ?? now : null }).where(eq(domains.id, d.id));
  });
  let hosting = { ok: false, message: "Waiting for DNS verification." };
  let ssl: Awaited<ReturnType<typeof probeCustomProject>> = { status: "pending" };
  if (ownership && routing && routingRecord) {
    let attached = !!d.hostingAttachedAt;
    if (!attached) hosting = { ok:false,message:"DNS verified. Approve attaching this exact domain to KIKOA Hosting." };
    try {
      if (shouldAttachDomain({confirmed:input.attach===true,matchedHostname:input.hostname===d.hostname,ownership,routing,alreadyAttached:attached})) {
        // Recheck current administrative authority immediately before the provider action.
        await domainFor(u.id,d.id,true);
        await attachPlatformAlias(d.hostname,cfg.siteId);
        await asSystem(async tx=>{
          await recordInstantApproval(tx,{userId:u.id,projectId:d.projectId,kind:"domain_alias",
            summary:`Attach verified domain ${d.hostname} to KIKOA Hosting`,payload:{domainId:d.id,hostname:d.hostname,siteId:cfg.siteId}});
          await tx.update(domains).set({hostingAttachedAt:now}).where(eq(domains.id,d.id));
        });
        attached=true;
      }
      if (attached) {
        hosting = {ok:true,message:"Attached to KIKOA Hosting. HTTPS is checked against this exact project."};
        // Pin only verified platform IPv4 addresses. Do not probe arbitrary customer DNS destinations.
        const addresses = routingRecord.type === "A" ? [cfg.target.a] : await observe("A",cfg.target.cname);
        const publicTargets = [...new Set(addresses)];
        if(!publicTargets.length || publicTargets.length>8 || publicTargets.some(ip=>!isPublicHostingAddress(ip)))
          ssl={status:"pending",error:"KIKOA’s public hosting addresses could not be fully verified."};
        else ssl=domainHttpsReady(await Promise.all(publicTargets.map(address=>probeCustomProject(d.hostname,address,d.projectId!))));
      }
    } catch (e) { hosting = { ok:false,message:(e as Error).message }; }
  }
  const connected = ownership && routing && hosting.ok && ssl.status === "active";
  const status = connected ? "connected" : ownership && routing ? "verified" : results.some((r) => r.seen.length) ? "verifying" : "pending_dns";
  const lastCheck = { at: now.toISOString(), records: results, hosting, ssl };
  const [updated] = await asUser(u.id, (tx) => tx.update(domains).set({
    status, lastCheck, lastCheckedAt: now, sslStatus: ssl.status, sslExpiresAt: ssl.validTo ? new Date(ssl.validTo) : null,
  }).where(eq(domains.id, d.id)).returning());
  return ok(c, { domain: updated, check: lastCheck });
});

infraRoutes.post("/domains/:id/cloudflare-plan", async (c) => {
  const u = userOf(c);
  const d = await domainFor(u.id, c.req.param("id"), true);
  const zone = await cloudflareZone(u.id, d.hostname);
  if (!zone) throw bad(`No Cloudflare zone named ${apexOf(d.hostname)} is accessible with your token.`);
  const cfg=await hostingConfig(c);
  const required=requiredRecords(d.hostname,d.verificationToken,cfg.target).map(({type,name,value,ttl})=>({type,name,value,ttl}));
  const changes=await planCloudflareChanges(u.id,zone.id,required);
  const actionable = changes.filter((ch: any) => ["create", "update"].includes(ch.action));
  const ap = actionable.length && !changes.some((ch:any)=>ch.action==="conflict") ? await asSystem((tx) => createApproval(tx, { userId: u.id, projectId: d.projectId, kind: "dns_change",
    summary: `Apply ${actionable.length} DNS change(s) in Cloudflare zone ${zone.name} for ${d.hostname}`, payload: { domainId: d.id, zoneId: zone.id, changes: actionable } })) : null;
  await asUser(u.id, (tx) => tx.update(domains).set({ dnsProvider: "cloudflare", cloudflareZoneId: zone.id }).where(eq(domains.id, d.id)));
  return ok(c, { zone, changes, approvalId: ap?.id ?? null });
});

infraRoutes.post("/domains/:id/cloudflare-apply", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ approvalId: z.string().uuid() }));
  const d = await domainFor(u.id, c.req.param("id"), true);
  const [ap] = await asUser(u.id, (tx) => tx.select().from(approvals).where(eq(approvals.id, input.approvalId)));
  if (!ap || ap.userId!==u.id || ap.projectId!==d.projectId || ap.kind !== "dns_change" || (ap.payload as any)?.domainId !== d.id) throw notFound("Approval");
  if (ap.status !== "pending" || new Date(ap.expiresAt) < new Date()) throw conflict("This DNS approval is no longer valid. Review the changes again.");
  // Re-plan and require the exact same change set the user reviewed.
  const p:any = ap.payload;
  const zone=await cloudflareZone(u.id,d.hostname);
  if(!zone || zone.id!==p.zoneId)throw conflict("Cloudflare’s zone changed. Review the DNS changes again.");
  const recs=await asUser(u.id,tx=>tx.select().from(dnsRecords).where(eq(dnsRecords.domainId,d.id)));
  const cfg=await hostingConfig(c);
  const required=requiredRecords(d.hostname,d.verificationToken,cfg.target).map(({type,name,value,ttl})=>({type,name,value,ttl}));
  const reviewed=await planCloudflareChanges(u.id,p.zoneId,required);
  if(reviewed.some((ch:any)=>ch.action==="conflict"))throw conflict("A conflicting DNS record prevents this plan. No records were changed.");
  const fresh=reviewed.filter((ch:any)=>["create","update"].includes(ch.action));
  if(sha256(JSON.stringify({domainId:d.id,zoneId:p.zoneId,changes:fresh}))!==ap.payloadHash)throw conflict("DNS records changed since you reviewed them. Review the new plan.");
  await domainFor(u.id,d.id,true);
  const [claimed]=await asSystem(tx=>tx.update(approvals).set({status:"approved",decidedAt:new Date()}).where(and(
    eq(approvals.id,ap.id),eq(approvals.userId,u.id),eq(approvals.status,"pending"),eq(approvals.payloadHash,ap.payloadHash),
    sql`${approvals.expiresAt} > now()`)).returning({id:approvals.id}));
  if(!claimed)throw conflict("This DNS plan already ran or expired. Verify DNS before retrying.");
  const applied = await applyCloudflareChanges(u.id, p.zoneId, fresh);
  await asSystem((tx) => tx.update(approvals).set({ status: "consumed" }).where(eq(approvals.id, ap.id)));
  for (const a of applied) {
    const row = recs.find((r: any) => r.name === a.record.name && r.type === a.record.type);
    if (row) await asUser(u.id, (tx) => tx.update(dnsRecords).set({ status: "applied", providerRecordId: a.result?.id ?? null }).where(eq(dnsRecords.id, row.id)));
  }
  await audit({ actorId: u.id, action: "dns.apply", targetType: "domain", targetId: d.id, metadata: { count: applied.length } });
  return ok(c, { applied: applied.length });
});

infraRoutes.post("/domains/:id/primary", async (c) => {
  const u = userOf(c);
  const d = await domainFor(u.id, c.req.param("id"), true);
  if (d.status !== "connected") throw bad("Verify this domain before making it primary.");
  await asUser(u.id, async (tx) => {
    await tx.update(domains).set({ isPrimary: false }).where(and(eq(domains.ownerId, u.id), eq(domains.projectId, d.projectId)));
    await tx.update(domains).set({ isPrimary: true }).where(eq(domains.id, d.id));
  });
  return ok(c, { primary: d.hostname });
});

infraRoutes.delete("/domains/:id", async (c) => {
  const u = userOf(c);
  const d = await domainFor(u.id, c.req.param("id"));
  if (d.projectId) await asUser(u.id,tx=>projectFor(tx,u.id,d.projectId!,"admin"));
  if (d.hostingAttachedAt) {
    const hostingCfg = await getSetting("platform.hosting");
    // Keep the mapping if the provider has not confirmed removal; retry instead of stranding an alias.
    await detachPlatformAlias(d.hostname,hostingCfg.netlifySiteId ?? process.env.SITE_ID ?? null);
  }
  await asUser(u.id, (tx) => tx.delete(domains).where(eq(domains.id, d.id)));
  await audit({ actorId: u.id, action: "domain.removed", targetType: "domain", targetId: d.id, metadata: { hostname: d.hostname } });
  return ok(c, { removed: d.hostname, note: "DNS records at your provider were not changed. Remove them there if no longer needed." });
});

/* ---------------------------------------------------------------- user integrations */

infraRoutes.get("/integrations", async (c) => {
  const u = userOf(c);
  const rows = await asUser(u.id, (tx) => tx.select().from(integrations).where(eq(integrations.ownerId, u.id)));
  return ok(c, rows.filter((row:typeof integrations.$inferSelect)=>!row.provider.startsWith("supabase-oauth-dev:")).map(publicIntegration));
});

const CredSchemas: Record<string, z.ZodTypeAny> = {
  cloudflare: z.object({ token: z.string().min(20).max(200) }),
  netlify: z.object({ token: z.string().min(20).max(200) }),
  vercel: z.object({ token: z.string().min(10).max(200), teamId: z.string().max(100).optional() }),
  supabase: z.object({ token: z.string().regex(/^sbp_[A-Za-z0-9]+$/, "Supabase personal access tokens start with sbp_") }),
  github: z.object({ token: z.string().min(20).max(255) }),
};

/** Verifies credentials against the provider before storing them (encrypted). */
async function verifyCredential(provider: string, s: any) {
  const req = async (url: string, headers: Record<string, string>) => {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  };
  if (provider === "cloudflare") { const r = await req("https://api.cloudflare.com/client/v4/user/tokens/verify", { authorization: `Bearer ${s.token}` }); return { ok: r.ok && r.json?.result?.status === "active", label: "Cloudflare API token" }; }
  if (provider === "netlify") { const r = await req("https://api.netlify.com/api/v1/user", { authorization: `Bearer ${s.token}` }); return { ok: r.ok, label: r.json?.email ? "Netlify account" : "Netlify" }; }
  if (provider === "vercel") { const r = await req("https://api.vercel.com/v2/user", { authorization: `Bearer ${s.token}` }); return { ok: r.ok, label: r.json?.user?.username ?? "Vercel" }; }
  if (provider === "supabase") { const r = await req("https://api.supabase.com/v1/organizations", { authorization: `Bearer ${s.token}` }); return { ok: r.ok, label: `${Array.isArray(r.json) ? r.json.length : 0} Supabase organization(s)` }; }
  if (provider === "github") { const r = await req("https://api.github.com/user", { authorization: `Bearer ${s.token}`, "user-agent": "KIKOA" }); return { ok: r.ok, label: r.json?.login ? `GitHub @${r.json.login}` : "GitHub" }; }
  return { ok: false, label: provider };
}

infraRoutes.post("/integrations/:provider", rateLimit("integrations", 10, 60_000), async (c) => {
  const u = userOf(c);
  const provider = c.req.param("provider");
  if (!CredSchemas[provider] || !(USER_PROVIDERS as readonly string[]).includes(provider)) throw bad("Unsupported integration.");
  const s = await body(c, CredSchemas[provider]);
  const v = await verifyCredential(provider, s);
  if (!v.ok) throw bad(`${provider} rejected these credentials. Check the token and its permissions.`);
  const { teamId, ...secret } = s as any;
  const row = await saveIntegration({ scope: "user", ownerId: u.id, provider, secret, config: teamId ? { teamId } : {}, label: v.label });
  await audit({ actorId: u.id, action: "integration.connected", targetType: "integration", targetId: row.id, metadata: { provider } });
  return ok(c, publicIntegration(row), 201);
});

infraRoutes.delete("/integrations/:provider", async (c) => {
  const u = userOf(c);
  await asUser(u.id, (tx) => tx.delete(integrations).where(and(eq(integrations.ownerId, u.id), eq(integrations.provider, c.req.param("provider")), eq(integrations.scope, "user"))));
  await audit({ actorId: u.id, action: "integration.disconnected", metadata: { provider: c.req.param("provider") } });
  return ok(c, { disconnected: true });
});

/* ---------------------------------------------------------------- teams (Business) */

infraRoutes.get("/orgs", async (c) => {
  const u = userOf(c);
  // RLS shows the caller only their own membership rows; member lists are loaded server-side
  // for organizations the caller verifiably belongs to.
  const orgs = await asUser(u.id, (tx) => tx.select().from(organizations));
  const ids = orgs.map((o: any) => o.id);
  const members = ids.length ? await asSystem((tx) => tx.select({ m: organizationMembers, email: profiles.email, name: profiles.fullName }).from(organizationMembers)
    .leftJoin(profiles, eq(profiles.id, organizationMembers.userId)).where(inArray(organizationMembers.orgId, ids))) : [];
  return ok(c, orgs.map((o: any) => ({ ...o, members: members.filter((m: any) => m.m.orgId === o.id).map((m: any) => ({ ...m.m, email: m.email, name: m.name })) })));
});

infraRoutes.post("/orgs", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(80) }));
  const org = await asUser(u.id, async (tx) => {
    const ent = await entitlements(tx, u.id);
    if (!hasFeature(ent, "teams")) throw payment("Team workspaces are part of the Business and Unlimited packages.");
    const [o] = await tx.insert(organizations).values({ name: input.name, ownerId: u.id }).returning();
    await asSystem((stx) => stx.insert(organizationMembers).values({ orgId: o.id, userId: u.id, role: "owner" }));
    return o;
  });
  return ok(c, org, 201);
});

async function orgAdmin(userId: string, orgId: string) {
  const [m] = await asSystem((tx) => tx.select().from(organizationMembers).where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId))));
  if (!m || !["owner", "admin"].includes(m.role)) throw forbidden("Only workspace owners and admins can manage members.");
  return m;
}

infraRoutes.post("/orgs/:id/members", async (c) => {
  const u = userOf(c);
  const input = await body(c, z.object({ email: z.string().email().toLowerCase(), role: z.enum(["admin", "developer", "viewer"]) }));
  const orgId = c.req.param("id");
  await orgAdmin(u.id, orgId);
  const [org] = await asSystem((tx) => tx.select().from(organizations).where(eq(organizations.id, orgId)));
  const ent = await asSystem((tx) => entitlements(tx, org.ownerId));
  const count: any = await asSystem((tx) => tx.execute(sql`select count(*)::int n from organization_members where org_id = ${orgId}`));
  if (Number((count.rows ?? count)[0].n) >= ent.plan.maxTeamMembers) throw payment(`This workspace's package allows ${ent.plan.maxTeamMembers} members.`);
  const [target] = await asSystem((tx) => tx.select().from(profiles).where(eq(profiles.email, input.email)));
  if (!target) throw bad("That person needs a KIKOA account first. Ask them to register, then add them.");
  await asSystem((tx) => tx.insert(organizationMembers).values({ orgId, userId: target.id, role: input.role }).onConflictDoUpdate({ target: [organizationMembers.orgId, organizationMembers.userId], set: { role: input.role } }));
  await audit({ actorId: u.id, action: "org.member_added", targetType: "organization", targetId: orgId, metadata: { member: target.id, role: input.role } });
  return ok(c, { added: input.email });
});

infraRoutes.delete("/orgs/:id/members/:userId", async (c) => {
  const u = userOf(c);
  const orgId = c.req.param("id");
  await orgAdmin(u.id, orgId);
  const [org] = await asSystem((tx) => tx.select().from(organizations).where(eq(organizations.id, orgId)));
  if (org.ownerId === c.req.param("userId")) throw bad("The workspace owner cannot be removed.");
  await asSystem((tx) => tx.delete(organizationMembers).where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, c.req.param("userId")))));
  await audit({ actorId: u.id, action: "org.member_removed", targetType: "organization", targetId: orgId, metadata: { member: c.req.param("userId") } });
  return ok(c, { removed: true });
});

export const _profiles = TECH_PROFILES;
