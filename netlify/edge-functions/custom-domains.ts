import type { Config, Context } from "@netlify/edge-functions";
import { configuredPublishBase, HOST_KIND_HEADER, isHostOrChild, isProviderHostname, normalHostname, publishedSlugForHost } from "../../server/infra/hosted-domains.ts";

const env = (key: string) => Netlify.env.get(key) ?? undefined;
const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });

/** Never let unknown or unpublished children of the reserved wildcard fall through to the console. */
export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const host = normalHostname(url.hostname);
  const own = (env("KIKOA_APP_HOSTS") ?? "").split(",").map(normalHostname);
  const canonical = env("URL");
  if (canonical) own.push(normalHostname(new URL(canonical).hostname));
  if (!host || isProviderHostname(host) || own.includes(host)) return context.next();

  const rawBase = normalHostname(env("KIKOA_PUBLISH_BASE_DOMAIN"));
  const isWildcardNamespace = isHostOrChild(host, rawBase);
  const base = configuredPublishBase(env("KIKOA_PUBLISH_BASE_DOMAIN"), env("KIKOA_PUBLISH_WILDCARD_VERIFIED"));
  if (isWildcardNamespace && !publishedSlugForHost(host, base)) return text("This site is not published.", 404);
  if (url.pathname.startsWith("/_hosted/")) return context.next();

  // This is a new internal request. Do not forward any user cookies or authorization headers.
  const target = new URL(req.url);
  target.pathname = `/_hosted/${host}${url.pathname}`;
  const method = req.method === "GET" ? "GET" : "HEAD";
  const result = await fetch(target, { method, redirect: "manual", headers: { accept: req.headers.get("accept") ?? "*/*" } });
  if (!isWildcardNamespace && result.headers.get(HOST_KIND_HEADER) === "platform") return context.next();
  if (req.method !== "GET" && req.method !== "HEAD") return text("Method not allowed.", 405, { allow: "GET, HEAD" });
  return result;
};

export const config: Config = { path: "/*" };
