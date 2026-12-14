import { createHash } from "node:crypto";
import { isPublicSupabaseKey } from "./browser-db-config.ts";
import { runtimeReceiptMatches, templateRuntimeSource, verifyTemplateRuntime, type RuntimeInput, type TemplateRuntimeEvidence } from "./template-runtime.ts";

const cache = new Map<string, { evidence: TemplateRuntimeEvidence; at: number }>();
const maxCacheMs = 15_000;
const readCredential = async (actorId: string) => (await (await import("./integrations.ts")).userSecret(actorId, "supabase"))?.secret.token ?? null;

export function runtimeDeploymentForm(files: Record<string, string>) {
  const source = templateRuntimeSource(files);
  const form = new FormData();
  form.append("metadata", JSON.stringify({ name: "payline", entrypoint_path: source.entrypoint, verify_jwt: false }));
  for (const [path, content] of Object.entries(source.sourceFiles)) form.append("file", new Blob([content], { type: "text/plain" }), path);
  return form;
}

/** Called only after an explicit admin deployment request. No project or secret is created here. */
export async function deployProjectTemplateRuntime(input: { actorId: string; projectRef: string; files: Record<string, string> }, options: {
  fetcher?: typeof fetch; credential?: (actorId: string) => Promise<string | null>;
} = {}) {
  if (!/^[a-z0-9]{20}$/.test(input.projectRef)) throw new Error("Choose a verified Supabase project for this backend.");
  const form = runtimeDeploymentForm(input.files);
  const token = await (options.credential ?? readCredential)(input.actorId);
  if (!token) throw new Error("Connect your Supabase personal access token before deploying the payment backend.");
  const fetcher = options.fetcher ?? fetch;
  const endpoint = `https://api.supabase.com/v1/projects/${input.projectRef}/functions`;
  const read = async (response: Response) => {
    if (!response.ok) throw new Error("Supabase did not confirm the payment backend deployment. Check your function and connection.");
    const text = await response.text();
    if (text.length > 64_000) throw new Error("Supabase returned an unexpected function response.");
    try { return JSON.parse(text); } catch { throw new Error("Supabase returned an unexpected function response."); }
  };
  try {
    const deployed = await read(await fetcher(`${endpoint}/deploy?slug=payline`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json" }, body: form,
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(60_000),
    }));
    // Do not attest an unrelated function version if a concurrent provider-side deployment replaced this upload.
    if (typeof deployed?.id !== "string" || !Number.isSafeInteger(deployed?.version) || deployed.version < 1) {
      throw new Error("Supabase did not identify the uploaded function version. No trusted receipt was recorded.");
    }
    const metadata = await read(await fetcher(`${endpoint}/payline`, {
      method: "GET", headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
    }));
    if (metadata?.id !== deployed.id || metadata?.version !== deployed.version
      || (deployed.ezbr_sha256 && deployed.ezbr_sha256 !== metadata.ezbr_sha256)) {
      throw new Error("Supabase changed the function during deployment. No trusted receipt was recorded.");
    }
    return metadata;
  } catch {
    // No provider body, submitted source, token or downstream exception is returned to the browser.
    throw new Error("The payment backend upload could not be verified. Check Supabase and deploy the selected checkpoint again.");
  }
}

/** Read-only provider checks. This never deploys a function, provisions a database, or initiates a payment. */
export async function verifyProjectTemplateRuntime(input: RuntimeInput, options: {
  fresh?: boolean; fetcher?: typeof fetch; credential?: (actorId: string) => Promise<string | null>; now?: () => number; signal?: AbortSignal;
} = {}) {
  const checked = runtimeReceiptMatches(input);
  if (!checked.receipt) return { evidence: null, error: checked.error };
  if (!isPublicSupabaseKey(input.publicKey)) return { evidence: null, error: "Payline requires a verified public database key." };
  if (options.signal?.aborted) return { evidence: null, error: "Payline backend verification timed out. Verify the backend again." };
  const now = options.now ?? Date.now;
  const key = createHash("sha256").update(JSON.stringify([checked.receipt, input.publicKey])).digest("hex");
  const hit = cache.get(key);
  if (!options.fresh && hit && now() >= hit.at && now() - hit.at < maxCacheMs) return { evidence: hit.evidence, error: null };
  const fetcher = options.fetcher ?? fetch;
  // A single HTTP budget covers all three reads; consecutive slow providers cannot add three separate timeouts.
  const signal = options.signal ?? AbortSignal.timeout(15_000);
  const withinDeadline = <T>(work: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  };
  let credential: string | null | undefined;
  const readJson = async (response: Response) => {
    if (!response.ok || response.status < 200 || response.status >= 300) throw new Error("Runtime provider check failed");
    const text = await response.text();
    if (text.length > 64_000) throw new Error("Unexpected runtime provider response");
    return JSON.parse(text);
  };
  const result = await verifyTemplateRuntime(input, {
    now,
    metadata: receipt => withinDeadline(async () => {
      if (credential === undefined) credential = options.credential
        ? await options.credential(receipt.actorId)
        : await readCredential(receipt.actorId);
      if (!credential) throw new Error("Supabase connection unavailable");
      signal.throwIfAborted();
      return readJson(await fetcher(`https://api.supabase.com/v1/projects/${receipt.projectRef}/functions/payline`, {
        method: "GET", headers: { authorization: `Bearer ${credential}`, accept: "application/json" },
        redirect: "error", cache: "no-store", signal,
      }));
    }),
    health: (receipt, probe) => withinDeadline(async () => {
      const url = new URL(`https://${receipt.projectRef}.supabase.co/functions/v1/payline/health`);
      url.searchParams.set("probe", probe);
      return readJson(await fetcher(url, {
        method: "GET", headers: { apikey: input.publicKey, accept: "application/json" },
        redirect: "error", cache: "no-store", signal,
      }));
    }),
  });
  if (result.evidence) {
    if (cache.size > 100) cache.clear();
    cache.set(key, { evidence: result.evidence, at: now() });
  } else cache.delete(key);
  return result;
}
