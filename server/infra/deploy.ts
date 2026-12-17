import { sha1 } from "../crypto.ts";
import { providerError, unavailable } from "../http.ts";
import { netlifyCandidateUrl, releaseStagedNetlify, VERCEL_PRODUCTION_BLOCK, verifyExternalArtifact, type VerifiedExternalCandidate } from "./external-release.ts";
import { userSecret, platformSecret } from "./integrations.ts";
import { normalHostname } from "./hosted-domains.ts";

/**
 * Deployment adapters. Each takes a file artifact and returns the provider's deployment
 * id and URL; callers verify the URL responds before marking the deployment live.
 */
export type Artifact = Record<string, Buffer>;
export interface DeployResult { providerSiteId?: string; providerDeployId?: string; url: string; logs: string[] }

const NETLIFY = "https://api.netlify.com/api/v1";

async function nf(token: string, path: string, init: RequestInit = {}) {
  const res = await fetch(`${NETLIFY}${path}`, { ...init, redirect:"error", headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30000) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw providerError("Netlify", res.status, json?.message);
  return json;
}

export async function deployToNetlify(userId: string, opts: { siteId?: string | null; siteName: string; artifact: Artifact; production: boolean; exactDraft?: boolean }): Promise<DeployResult> {
  if (opts.production) throw unavailable("Netlify production must be staged and verified before promotion.");
  const s = await userSecret(userId, "netlify");
  if (!s) throw unavailable("Connect your Netlify account in Settings → Integrations to deploy to Netlify.");
  const logs: string[] = [];
  let siteId = opts.siteId;
  if (!siteId) {
    const site = await nf(s.secret.token, "/sites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: opts.siteName }) })
      .catch(() => nf(s.secret.token, "/sites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) }));
    siteId = site.id; logs.push(`Created Netlify site ${site.name}`);
  }
  const digest: Record<string, string> = {};
  const bySha: Record<string, string> = {};
  for (const [p, buf] of Object.entries(opts.artifact)) { const h = sha1(buf); digest[`/${p}`] = h; bySha[h] = p; }
  const deploy = await nf(s.secret.token, `/sites/${siteId}/deploys`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: digest, draft: true }),
  });
  logs.push(`Deploy ${deploy.id} created; uploading ${deploy.required?.length ?? 0} files`);
  for (const h of deploy.required ?? []) {
    const p = bySha[h];
    await nf(s.secret.token, `/deploys/${deploy.id}/files/${p.split("/").map(encodeURIComponent).join("/")}`, {
      method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(opts.artifact[p]),
    });
  }
  let state = deploy.state; let d = deploy;
  for (let i = 0; i < 40 && !["ready", "error"].includes(state); i++) {
    await new Promise((r) => setTimeout(r, 3000));
    d = await nf(s.secret.token, `/deploys/${deploy.id}`); state = d.state;
  }
  if (state !== "ready") throw new Error(`Netlify deploy did not become ready (state: ${state}). ${d.error_message ?? ""}`);
  logs.push("Netlify reports the deploy is ready");
  return { providerSiteId: siteId!, providerDeployId: deploy.id, url: opts.exactDraft ? netlifyCandidateUrl(deploy.id, d.links?.permalink ?? d.deploy_ssl_url) : d.deploy_ssl_url ?? d.deploy_url, logs };
}

/** Stages the exact static artifact and changes production only after verification. */
export async function releaseNetlify(userId:string, opts:{ siteId:string; siteName:string; artifact:Artifact; marker:string;
  recordStage:(candidate:VerifiedExternalCandidate)=>Promise<unknown>; reauthorize:()=>Promise<unknown> }):Promise<DeployResult> {
  const s = await userSecret(userId, "netlify");
  if (!s) throw unavailable("Netlify is not connected.");
  const sitePath = `/sites/${encodeURIComponent(opts.siteId)}`;
  const readCurrent = async () => {
    const site = await nf(s.secret.token,sitePath);
    if (site.id !== opts.siteId) throw new Error("Netlify site does not match the approved destination.");
    const id = site.published_deploy?.id;
    if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) return null;
    if (typeof site.name!=="string" || !/^[a-z0-9-]+$/.test(site.name)) throw new Error("Netlify did not confirm the production site name.");
    const verificationUrl=netlifyCandidateUrl(id,`https://${id}--${site.name}.netlify.app`);
    const url = new URL(site.ssl_url || site.published_deploy.ssl_url || verificationUrl);
    if (url.protocol !== "https:" || !normalHostname(url.hostname) || url.username || url.password || url.port)
      throw new Error("Netlify did not return a valid HTTPS production URL.");
    // A custom vanity domain can point elsewhere or redirect. Use the confirmed production pointer and provider permalink, not that hostname, for server-side verification.
    return { id, url:url.origin, verificationUrl };
  };
  const result = await releaseStagedNetlify({
    siteId:opts.siteId, readCurrent,
    stage:async () => {
      const staged = await deployToNetlify(userId,{siteId:opts.siteId,siteName:opts.siteName,production:false,exactDraft:true,
        artifact:{...opts.artifact,[`kikoa-release-${opts.marker}.txt`]:Buffer.from(opts.marker)}});
      return { id:staged.providerDeployId!,siteId:staged.providerSiteId!,url:staged.url,logs:staged.logs };
    },
    recordStage:opts.recordStage, reauthorize:opts.reauthorize,
    verify:url => verifyExternalArtifact(url,opts.marker),
    promote:id => nf(s.secret.token, `${sitePath}/deploys/${encodeURIComponent(id)}/restore`, { method:"POST" }),
    waitFor:async id => {
      for (let attempt=0;attempt<6;attempt++) {
        const current = await readCurrent();
        if (current?.id === id) return current;
        if (attempt<5) await new Promise(resolve=>setTimeout(resolve,1000));
      }
      throw new Error("Netlify did not confirm the published deployment ID.");
    },
  });
  return {url:result.url,providerSiteId:result.siteId,providerDeployId:result.id,
    logs:[...result.logs,"Verified immutable draft and confirmed the exact production artifact after promotion."]};
}

export async function rollbackNetlify(userId: string, siteId: string, deployId: string) {
  const s = await userSecret(userId, "netlify");
  if (!s) throw unavailable("Netlify is not connected.");
  await nf(s.secret.token, `/sites/${siteId}/deploys/${deployId}/restore`, { method: "POST" });
}

export async function deployToVercel(userId: string, opts: { projectName: string; projectId?: string; artifact: Artifact; production: boolean }): Promise<DeployResult> {
  if (opts.production) throw unavailable(VERCEL_PRODUCTION_BLOCK);
  const s = await userSecret(userId, "vercel");
  if (!s) throw unavailable("Connect your Vercel account in Settings → Integrations to deploy to Vercel.");
  const team = s.config.teamId ? `?teamId=${encodeURIComponent(s.config.teamId)}` : "";
  const api = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`https://api.vercel.com${path}${path.includes("?") ? team.replace("?", "&") : team}`, {
      ...init, redirect:"error", headers: { authorization: `Bearer ${s.secret.token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw providerError("Vercel", res.status, json?.error?.message);
    return json;
  };
  const d = await api("/v13/deployments", {
    method: "POST",
    body: JSON.stringify({
      name: opts.projectName, project: opts.projectId, target: opts.production ? "production" : undefined, projectSettings: opts.projectId ? undefined : { framework: null },
      files: Object.entries(opts.artifact).map(([file, buf]) => ({ file, data: buf.toString("base64"), encoding: "base64" })),
    }),
  });
  let state = d.readyState; let cur = d;
  for (let i = 0; i < 40 && !["READY", "ERROR", "CANCELED"].includes(state); i++) {
    await new Promise((r) => setTimeout(r, 3000));
    cur = await api(`/v13/deployments/${d.id}`); state = cur.readyState;
  }
  if (state !== "READY") throw new Error(`Vercel deployment ended in state ${state}.`);
  const url = opts.production && cur.alias?.[0] ? `https://${cur.alias[0]}` : `https://${cur.url}`;
  return { providerSiteId: cur.projectId, providerDeployId: d.id, url, logs: [`Vercel deployment ${d.id} is READY`] };
}

/** Confirms a deployed URL actually serves the site. */
export async function verifyUrl(url: string) {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000) });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message };
  }
}

/** Adds a verified customer domain as an alias of the KIKOA Netlify site (platform token). */
export async function attachPlatformAlias(hostname: string, siteId: string | null) {
  const s = await platformSecret("netlify_platform");
  if (!s || !siteId) throw unavailable("KIKOA Hosting custom domains need the platform Netlify token (Admin → Integrations).");
  const site = await nf(s.secret.token, `/sites/${siteId}`);
  const aliases: string[] = site.domain_aliases ?? [];
  if (!aliases.includes(hostname)) {
    await nf(s.secret.token, `/sites/${siteId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain_aliases: [...aliases, hostname] }) });
  }
}

export async function detachPlatformAlias(hostname: string, siteId: string | null) {
  const s = await platformSecret("netlify_platform");
  if (!s || !siteId) return;
  const site = await nf(s.secret.token, `/sites/${siteId}`);
  const aliases: string[] = (site.domain_aliases ?? []).filter((a: string) => a !== hostname);
  await nf(s.secret.token, `/sites/${siteId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain_aliases: aliases }) });
}
