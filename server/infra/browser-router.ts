import { RESERVED_CONFIG, RESERVED_ROUTER } from "../engine/registry.ts";

/** Trusted browser adapter. The bound Supabase project remains the backend and enforces auth/RLS. */
export const BROWSER_ROUTER = String.raw`import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./kikoa.config.js";

export const backendConnected = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export class BackendError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "BackendError";
    this.code = code;
    this.status = status;
  }
}

function tokenForUser(token) {
  if (typeof token !== "string" || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
  try {
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return claims.role === "authenticated" && typeof claims.sub === "string" && Boolean(claims.sub);
  } catch { return false; }
}

async function request(kind, name, payload, { accessToken } = {}) {
  if (!backendConnected) throw new BackendError("backend_not_connected", "Connect the project database before using this feature.");
  if (typeof name !== "string" || !(kind === "rpc" ? /^[a-z][a-z0-9_]{0,62}$/ : /^[a-z][a-z0-9-]{0,62}$/).test(name))
    throw new BackendError("invalid_action", "Use an exact backend action name from the approved plan.");
  if ((accessToken !== undefined && !tokenForUser(accessToken)) || (kind === "edge" && !accessToken))
    throw new BackendError("signin_required", "Sign in again before using this feature.", 401);
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new BackendError("invalid_input", "Send a JSON object for this backend action.");
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length > 64_000) throw new BackendError("invalid_input", "The request is too large.");
  let response;
  try {
    const headers = { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json", Accept: "application/json" };
    if (accessToken) headers.Authorization = "Bearer " + accessToken;
    const prefix = kind === "rpc" ? "/rest/v1/rpc/" : "/functions/v1/";
    response = await fetch(new URL(prefix + name, SUPABASE_URL), {
      method: "POST", headers, body, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new BackendError("backend_unreachable", "Cannot reach the backend. Check its connection before trying again."); }
  if (!response.ok) {
    if (response.status === 401) throw new BackendError("signin_required", "Sign in again before using this feature.", 401);
    if (response.status === 403) throw new BackendError("access_denied", "This account cannot perform this action.", 403);
    if (response.status === 404) throw new BackendError("action_not_deployed", "The backend action is not available. Check the deployed migration or function.", 404);
    throw new BackendError("backend_rejected", "The backend did not complete this action.", response.status);
  }
  if (response.status === 204) return null;
  try { return await response.json(); }
  catch { throw new BackendError("invalid_backend_response", "The backend did not return a valid JSON response."); }
}

export const callRpc = (name, args, options) => request("rpc", name, args, options);
// This calls a separately deployed and authenticated Edge Function; it never creates or deploys one.
export const callEdgeFunction = (name, payload, options) => request("edge", name, payload, options);
`;

export function needsBrowserRouter(files: Record<string, string>) {
  return Object.entries(files).some(([path, content]) => path !== RESERVED_ROUTER
    && /\.(?:html?|[cm]?[jt]sx?)$/i.test(path) && /(?:\.{1,2}\/)+kikoa\.router\.js(?:[?#][^"'\s]+)?["']/.test(content));
}

export function withBrowserRuntime(files: Record<string, string>, configModule: string) {
  return { ...files, [RESERVED_CONFIG]: configModule,
    ...(needsBrowserRouter(files) ? { [RESERVED_ROUTER]: BROWSER_ROUTER } : {}) };
}
