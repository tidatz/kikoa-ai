/** Shared, dependency-free hostname rules used by the API and Netlify Edge. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalHostname(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  return host.length <= 253 && labels.length >= 2 && labels.every((part) => LABEL.test(part)) &&
    /^[a-z]{2,63}$/.test(labels[labels.length - 1]) ? host : null;
}

export const isProviderHostname = (host: string) => ["netlify.app", "vercel.app"].some((domain) => host === domain || host.endsWith(`.${domain}`));
export const isHostOrChild = (host: string, base: string | null) => !!base && (host === base || host.endsWith(`.${base}`));

export function configuredPublishBase(value: string | undefined, verifiedFlag: string | undefined): string | null {
  if (verifiedFlag !== "true") return null;
  const host = normalHostname(value);
  // Use a project-host namespace (e.g. sites.example.com), not the console apex or a vendor suffix.
  return host && host.split(".").length >= 3 && !isProviderHostname(host) ? host : null;
}

export function publishedHostForSlug(slug: string, base: string | null): string | null {
  if (!base || !LABEL.test(slug)) return null;
  return normalHostname(`${slug}.${base}`);
}

export function publishedSlugForHost(host: string, base: string | null): string | null {
  if (!base || !host.endsWith(`.${base}`)) return null;
  const slug = host.slice(0, -(base.length + 1));
  return publishedHostForSlug(slug, base) === host ? slug : null;
}

export type HostedKind = "wildcard" | "custom";
export const HOST_KIND_HEADER = "x-kikoa-host";
export const HOST_PROJECT_HEADER = "x-kikoa-project";

type ExpectedSite = { projectId: string; kind: HostedKind };

export function matchesPublishedSite(kind: unknown, project: unknown, expected: ExpectedSite) {
  return kind === expected.kind && project === expected.projectId;
}

/** Probe exact host over HTTPS after publishing. Never follow redirects or send credentials. */
export async function verifyPublishedSite(input: string, expected: ExpectedSite, request = fetch): Promise<{ ok: boolean; status: number; error?: string }> {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || !normalHostname(url.hostname) || url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return { ok: false, status: 0, error: "Invalid published site URL." };
    }
    const result = await request(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    const ok = result.ok && matchesPublishedSite(result.headers.get(HOST_KIND_HEADER), result.headers.get(HOST_PROJECT_HEADER), expected);
    return ok ? { ok: true, status: result.status } : { ok: false, status: result.status, error: "The host did not serve the expected published KIKOA project." };
  } catch {
    return { ok: false, status: 0, error: "The published host did not respond over HTTPS." };
  }
}
