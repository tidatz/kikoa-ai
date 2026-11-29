import type { Config, Context } from "@netlify/edge-functions";

/**
 * Requests that arrive on a customer's connected domain are rewritten to the hosting route.
 * KIKOA's own hosts (Netlify subdomains, deploy previews, localhost, KIKOA_APP_HOSTS) pass through,
 * as does any host that is not registered as a customer domain.
 */
export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const host = url.hostname.toLowerCase();
  const own = (Netlify.env.get("KIKOA_APP_HOSTS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (host.endsWith(".netlify.app") || host === "localhost" || host === "127.0.0.1" || own.includes(host)) return context.next();
  if (url.pathname.startsWith("/.netlify/") || url.pathname.startsWith("/_hosted/")) return context.next();
  // Unknown hosts (e.g. a custom domain for KIKOA itself) fall through to the app.
  const res = await fetch(new URL(`/_hosted/${host}${url.pathname}${url.search}`, req.url), { headers: { accept: req.headers.get("accept") ?? "*/*" } });
  if (res.headers.get("x-kikoa-host") === "unknown") return context.next();
  return res;
};

export const config: Config = { path: "/*", excludedPath: ["/.netlify/*"] };
