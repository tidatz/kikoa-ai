export const VERCEL_PRODUCTION_BLOCK = "Publishing to Vercel is paused until KIKOA can verify a staged production build before assigning domains. Vercel previews and existing live sites are unaffected.";

export type VerifiedExternalCandidate = { id:string; siteId:string; url:string; logs:string[] };
type Publication = { id:string; url:string; verificationUrl?:string };

export function netlifyCandidateUrl(deployId:string, permalink:unknown):string {
  if (!/^[a-f0-9]{24}$/.test(deployId) || typeof permalink !== "string") throw new Error("Netlify did not return an immutable deployment permalink.");
  const url = new URL(permalink);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
    !new RegExp("^" + deployId + "--[a-z0-9-]+\\.netlify\\.app$").test(url.hostname))
    throw new Error("Netlify did not return an immutable deployment permalink.");
  return url.origin;
}

export async function verifyExternalArtifact(url:string, marker:string, request=fetch) {
  const init:RequestInit = { redirect:"error", cache:"no-store", signal:AbortSignal.timeout(15000) };
  const root = await request(new URL("/",url),init);
  if (!root.ok) throw new Error(`Release URL returned HTTP ${root.status}.`);
  const receipt = await request(new URL(`/kikoa-release-${marker}.txt`,url),init);
  if (!receipt.ok || (await receipt.text()).trim() !== marker) throw new Error("Release URL is not serving the exact staged artifact.");
}

export async function releaseStagedNetlify(deps:{
  siteId:string;
  readCurrent:()=>Promise<Publication|null>;
  stage:()=>Promise<VerifiedExternalCandidate>;
  recordStage:(candidate:VerifiedExternalCandidate)=>Promise<unknown>;
  verify:(url:string)=>Promise<unknown>;
  reauthorize:()=>Promise<unknown>;
  promote:(id:string)=>Promise<unknown>;
  waitFor:(id:string)=>Promise<Publication>;
}) {
  const previous = await deps.readCurrent();
  if (!previous) throw new Error("Select an existing Netlify site with a published revision so the release can be restored if needed.");
  const candidate = await deps.stage();
  if (candidate.siteId !== deps.siteId || candidate.id === previous.id) throw new Error("Staged deployment does not match the approved Netlify site.");
  await deps.recordStage(candidate);
  await deps.verify(candidate.url);
  await deps.reauthorize();
  if ((await deps.readCurrent())?.id !== previous.id) throw new Error("Netlify production changed during review. Start a new release.");
  try {
    await deps.promote(candidate.id);
    const current = await deps.waitFor(candidate.id);
    await deps.verify(current.verificationUrl ?? current.url);
    return { ...candidate, url:current.url };
  } catch {
    const current = await deps.readCurrent().catch(() => undefined);
    if (current?.id === candidate.id) {
      try {
        await deps.promote(previous.id);
        await deps.waitFor(previous.id);
      } catch {
        throw new Error("Netlify promotion could not be verified or restored. Check the published revision in Netlify before retrying.");
      }
      throw new Error("Netlify production verification failed; the previous revision was restored.");
    }
    // A timeout can be ambiguous, or a separate publisher may have moved production. Don't overwrite it.
    throw new Error("Netlify promotion could not be verified. Check the published revision in Netlify before retrying.");
  }
}
