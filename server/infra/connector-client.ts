import { bad, providerError, unavailable } from "../http.ts";

export const connectorProviders = ["supabase", "github", "vercel", "netlify"] as const;
export type ConnectorProvider = typeof connectorProviders[number];
export type ConnectorResource = { id: string; name: string; detail?: string };
export type Credential = { secret: { token: string }; config: { teamId?: string } };
export const resourceIdPattern = /^[A-Za-z0-9_./-]{1,160}$/;

export function validResource(provider: ConnectorProvider, id: string) {
  if (!resourceIdPattern.test(id)) return false;
  if (provider === "github") return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(id) && !/\/\.{1,2}$/.test(id);
  if (provider === "supabase") return /^[a-z0-9]{20}$/.test(id);
  if (provider === "vercel") return /^prj_[A-Za-z0-9]+$/.test(id);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

const mcpOrigins = {
  github: "https://api.githubcopilot.com/mcp/readonly",
  supabase: "https://mcp.supabase.com/mcp",
};

function apiUrl(provider: ConnectorProvider, cred: Credential, id?: string) {
  if (id && !validResource(provider, id)) throw bad("Invalid resource identifier.");
  switch (provider) {
    case "github":
      return new URL(id ? `https://api.github.com/repos/${id}` : "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member");
    case "supabase":
      return new URL("https://api.supabase.com/v1/projects" + (id ? `/${id}` : ""));
    case "netlify":
      return new URL("https://api.netlify.com/api/v1/sites" + (id ? `/${id}` : "?per_page=100"));
    case "vercel": {
      const url = new URL("https://api.vercel.com/v9/projects" + (id ? `/${id}` : "?limit=100"));
      if (cred.config.teamId) url.searchParams.set("teamId", cred.config.teamId);
      return url;
    }
  }
}

async function request(url: URL, token: string, init: RequestInit = {}, send: typeof fetch = fetch) {
  const response = await send(url, {
    ...init, redirect: "error", signal: AbortSignal.timeout(7000),
    headers: { authorization: `Bearer ${token}`, "user-agent": "KIKOA Connectors", ...init.headers },
  }).catch(() => { throw unavailable("Could not reach the provider. Try again."); });
  return response;
}

async function boundedText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.length;
      if (size > 4_000_000) throw unavailable("The provider returned too much data. Narrow the selection.");
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export async function discoverResources(provider: ConnectorProvider, cred: Credential, id?: string, send: typeof fetch = fetch) {
  const r = await request(apiUrl(provider, cred, id), cred.secret.token, {}, send);
  if (!r.ok) { await r.body?.cancel(); throw providerError(provider, r.status); }
  const decoded = JSON.parse(await boundedText(r));
  const rows = id ? [decoded] : provider === "vercel" ? decoded.projects : decoded;
  if (!Array.isArray(rows)) throw unavailable("Unexpected response from the provider.");
  return rows.slice(0, 100).flatMap((row): ConnectorResource[] => {
    const resourceId = provider === "github" ? row?.full_name : provider === "supabase" ? (row?.ref ?? row?.id) : row?.id;
    const name = provider === "github" ? row?.full_name : row?.name;
    if (typeof resourceId !== "string" || !validResource(provider, resourceId) || typeof name !== "string") return [];
    if (id && (provider === "github" ? resourceId.toLowerCase() !== id.toLowerCase() : resourceId !== id)) return [];
    const detail = provider === "github" ? (row.private === true ? "Private" : "Public") : provider === "supabase" ? row.region : undefined;
    return [{ id: resourceId, name: name.slice(0, 160), ...(typeof detail === "string" ? { detail: detail.slice(0, 60) } : {}) }];
  });
}

async function rpcMessage(response: Response, id: number) {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(await boundedText(response));
  }
  const reader = response.body?.getReader();
  if (!reader) throw unavailable("MCP sent an empty response.");
  const decoder = new TextDecoder();
  let buffer = "", size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw unavailable("MCP closed before replying.");
      size += value.length;
      if (size > 2_000_000) throw unavailable("MCP response exceeded the limit.");
      buffer += decoder.decode(value, { stream: true });
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const packet = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = packet.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
        if (!data) continue;
        const message = JSON.parse(data);
        if (message?.id === id) return message;
      }
    }
  } finally { void reader.cancel().catch(() => {}); }
}

/** The provider URL and the only callable operations are chosen on the server. No raw tool execution. */
export async function readMcp(provider: keyof typeof mcpOrigins, cred: Credential, target: string, send: typeof fetch = fetch) {
  if (!validResource(provider, target)) throw bad("Invalid resource identifier.");
  const url = new URL(mcpOrigins[provider]);
  if (provider === "supabase") {
    url.searchParams.set("project_ref", target);
    url.searchParams.set("read_only", "true");
    url.searchParams.set("features", "database");
  }
  let session: string | null = null;
  let version = "2025-06-18";
  const rpc = async (method: string, params: object, id?: number) => {
    const r = await request(url, cred.secret.token, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": version, ...(session ? { "mcp-session-id": session } : {}),
        ...(provider === "github" ? { "x-mcp-toolsets": "repos", "x-mcp-readonly": "true" } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === undefined ? {} : { id }) }),
    }, send);
    if (!r.ok) { void r.body?.cancel().catch(() => {}); throw providerError(`${provider} MCP`, r.status); }
    if (id === undefined) { void r.body?.cancel().catch(() => {}); return null; }
    if (method === "initialize") session = r.headers.get("mcp-session-id");
    const msg = await rpcMessage(r, id);
    if (msg?.id !== id || !msg.result || msg.error || msg.result.isError) throw unavailable("MCP could not complete this read. Check the provider permissions.");
    return msg.result;
  };
  try {
    const init = await rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "KIKOA Studio", version: "1.0.0" } }, 1);
    if (!["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(init?.protocolVersion)) throw unavailable("This MCP protocol version is not supported.");
    version = init.protocolVersion;
    await rpc("notifications/initialized", {});
    const tool = provider === "supabase" ? "list_tables" : "list_branches";
    const [owner, repo] = target.split("/");
    const reply = await rpc("tools/call", {
      name: tool,
      arguments: provider === "supabase" ? { schemas: ["public"], verbose: false } : { owner, repo, perPage: 25 },
    }, 2);
    // Accept only structured JSON lists, never instructions or freeform output from a remote tool.
    let result: any = reply.structuredContent;
    if (!result && Array.isArray(reply.content)) {
      const text = reply.content.find((x: any) => x?.type === "text")?.text;
      if (typeof text === "string") { try { result = JSON.parse(text); } catch {} }
    }
    const rows = Array.isArray(result) ? result : provider === "supabase" ? result?.tables : result?.branches;
    if (!Array.isArray(rows)) throw unavailable("MCP did not return a readable list.");
    return { tool, names: rows.slice(0, 100).flatMap((row: any) =>
      typeof row?.name === "string" ? [row.name.slice(0, 160)] : []) };
  } finally {
    if (session) {
      const current = session;
      const r = await request(url, cred.secret.token, { method: "DELETE", headers: { "mcp-session-id": current, "mcp-protocol-version": version } }, send).catch(() => null);
      void r?.body?.cancel().catch(() => {});
    }
  }
}
