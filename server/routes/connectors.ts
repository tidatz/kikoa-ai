import { Hono } from "hono";
import { z } from "zod";
import { userOf, type AuthUser } from "../auth.ts";
import { asUser } from "../db.ts";
import { projectFor } from "../access.ts";
import { bad, body, ok } from "../http.ts";
import { rateLimit } from "../ratelimit.ts";
import { connectorProviders, discoverResources, readMcp, validResource } from "../infra/connector-client.ts";
import { confirmProviderResource, connectorCredential } from "../infra/project-connectors.ts";

export const connectorRoutes = new Hono<{ Variables: { user: AuthUser } }>();
const providerSchema = z.enum(connectorProviders);

connectorRoutes.get("/projects/:id/connectors/:provider/resources", rateLimit("connector-resources", 20, 60_000), async (c) => {
  const u = userOf(c);
  await asUser(u.id, (tx) => projectFor(tx, u.id, c.req.param("id"), "write"));
  const parsed = providerSchema.safeParse(c.req.param("provider"));
  if (!parsed.success) throw bad("Unknown connector.");
  const resources = await discoverResources(parsed.data, await connectorCredential(u.id, parsed.data));
  return ok(c, { resources });
});

connectorRoutes.post("/projects/:id/connectors/:provider/mcp/read", rateLimit("connector-mcp", 8, 60_000), async (c) => {
  const u = userOf(c);
  await asUser(u.id, (tx) => projectFor(tx, u.id, c.req.param("id"), "write"));
  const p = c.req.param("provider");
  if (p !== "github" && p !== "supabase") throw bad("Read-only MCP is not enabled for this connector.");
  const { targetId } = await body(c, z.object({ targetId: z.string().max(160) }));
  if (!validResource(p, targetId)) throw bad("Invalid resource identifier.");
  const credential = await connectorCredential(u.id, p);
  const target = await confirmProviderResource(credential, p, targetId);
  return ok(c, await readMcp(p, credential, target.id));
});
