import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverResources, readMcp, validResource } from "../server/infra/connector-client.ts";

const cred = { secret: { token: "test-credential" }, config: { teamId: "team_ab" } };
function mock(fn: (url: URL, init: RequestInit) => Response) {
  return (async (url: URL | string | Request, init: RequestInit = {}) => {
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-credential");
    return fn(new URL(url.toString()), init);
  }) as typeof fetch;
}

test("each vendor uses its fixed API and only serializes safe resource fields", async () => {
  const data = {
    github: { host: "api.github.com", id: "customer/project", row: { full_name: "customer/project", private: true } },
    supabase: { host: "api.supabase.com", id: "a".repeat(20), row: { ref: "a".repeat(20), name: "Test DB", region: "us-west-1" } },
    vercel: { host: "api.vercel.com", id: "prj_ABC", row: { id: "prj_ABC", name: "Test Vercel" } },
    netlify: { host: "api.netlify.com", id: "3d663b36-607d-4bd7-8f87-dd45ea581ff9", row: { id: "3d663b36-607d-4bd7-8f87-dd45ea581ff9", name: "Test Netlify" } },
  } as const;
  for (const p of Object.keys(data) as Array<keyof typeof data>) {
    const { host, id, row } = data[p];
    const rows = await discoverResources(p, cred, undefined, mock((url) => {
      assert.equal(url.origin, "https://" + host);
      if (p === "vercel") assert.equal(url.searchParams.get("teamId"), "team_ab");
      const values = [{ ...row, secret: "do not expose" }];
      return Response.json(p === "vercel" ? { projects: values } : values);
    }));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, id);
    assert.equal(Object.hasOwn(rows[0], "secret"), false);
  }
});

test("reject redirects, wrong selected resource, and invalid identifiers", async () => {
  assert.equal(validResource("github", "owner/.."), false);
  assert.equal(validResource("supabase", "https://untrusted.example"), false);
  assert.deepEqual(await discoverResources("github", cred, "owner/repo", mock(() =>
    Response.json({ full_name: "other/repo", private: true }))), []);
  await assert.rejects(discoverResources("netlify", cred, undefined, mock(() =>
    Response.redirect("https://untrusted.example"))), /302/);
  await assert.rejects(discoverResources("github", cred, "owner/..", mock(() => { throw Error("no network expected"); })), /Invalid/);
});

test("Supabase MCP binds read-only scope to one database and only returns table names", async () => {
  const seen: string[] = [];
  const names = await readMcp("supabase", cred, "a".repeat(20), mock((url, init) => {
    assert.equal(url.origin, "https://mcp.supabase.com");
    assert.equal(url.searchParams.get("project_ref"), "a".repeat(20));
    assert.equal(url.searchParams.get("read_only"), "true");
    if (init.method === "DELETE") { seen.push("DELETE"); return new Response(null, { status: 204 }); }
    const msg = JSON.parse(String(init.body));
    seen.push(msg.method);
    if (msg.method === "initialize") return Response.json({ id: 1, result: { protocolVersion: "2025-03-26" } }, { headers: { "mcp-session-id": "test-session" } });
    assert.equal(new Headers(init.headers).get("mcp-session-id"), "test-session");
    if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.deepEqual(msg.params, { name: "list_tables", arguments: { schemas: ["public"], verbose: false } });
    return new Response(`event: message\ndata: ${JSON.stringify({ id: 2, result: { structuredContent: { tables: [{ name: "rooms", rows: [{ password: "never" }] }] } } })}\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  }));
  assert.deepEqual(names, { tool: "list_tables", names: ["rooms"] });
  assert.deepEqual(seen, ["initialize", "notifications/initialized", "tools/call", "DELETE"]);
});

test("GitHub MCP is fixed to read-only repository branches and rejects tool errors", async () => {
  await assert.rejects(readMcp("github", cred, "customer/repo", mock((url, init) => {
    assert.equal(url.href, "https://api.githubcopilot.com/mcp/readonly");
    const msg = JSON.parse(String(init.body));
    if (msg.method === "initialize") return Response.json({ id: 1, result: { protocolVersion: "2025-06-18" } });
    if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.equal(msg.params.name, "list_branches");
    assert.equal(msg.params.arguments.owner, "customer");
    assert.equal(msg.params.arguments.repo, "repo");
    return Response.json({ id: 2, result: { isError: true, content: [{ text: "unsafe upstream detail" }] } });
  })), (e: Error) => /MCP could not complete/.test(e.message) && !/unsafe upstream detail/.test(e.message));
});
