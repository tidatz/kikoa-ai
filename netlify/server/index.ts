import { Hono } from "hono";
import type { Config } from "@netlify/server";
import { AppError } from "../../server/http.ts";
import { authenticate, sameOrigin, requireAdmin } from "../../server/auth.ts";
import { publicRoutes } from "../../server/routes/public.ts";
import { projectRoutes } from "../../server/routes/projects.ts";
import { starterRoutes } from "../../server/routes/starters.ts";
import { infraRoutes } from "../../server/routes/infra.ts";
import { connectorRoutes } from "../../server/routes/connectors.ts";
import { billingRoutes, webhookRoutes } from "../../server/routes/billing.ts";
import { adminRoutes } from "../../server/routes/admin.ts";

/**
 * KIKOA API — modular monolith on Netlify Server.
 * Static assets and SPA routes are served by the CDN; everything below reaches this app.
 */
const app = new Hono();

app.onError((err, c) => {
  if (err instanceof AppError) return c.json({ ok: false, error: { code: err.code, message: err.message, details: err.details } }, err.status as any);
  const status = (err as any)?.status;
  if (status === 401 || status === 404) return c.json({ ok: false, error: { code: "error", message: (err as Error).message } }, status);
  console.error("unhandled", c.req.method, new URL(c.req.url).pathname, (err as Error)?.stack ?? err);
  // Never leak stack traces or internals to customers.
  return c.json({ ok: false, error: { code: "internal_error", message: "Something went wrong on our side. Please try again." } }, 500);
});

app.use("*", async (c, next) => {
  await next();
  if (new URL(c.req.url).pathname.startsWith("/api/")) {
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
  }
});

app.route("/", publicRoutes);
app.route("/api", webhookRoutes);

const api = new Hono();
api.use("*", sameOrigin, authenticate);
api.route("/", projectRoutes);
api.route("/", starterRoutes);
api.route("/", infraRoutes);
api.route("/", connectorRoutes);
api.route("/", billingRoutes);
const admin = new Hono();
admin.use("*", requireAdmin);
admin.route("/", adminRoutes);
api.route("/admin", admin);
app.route("/api", api);

app.notFound((c) => c.json({ ok: false, error: { code: "not_found", message: "Not found." } }, 404));

export default app;

export const config: Config = {
  path: ["/api/*", "/preview/*", "/s/*", "/_hosted/*"],
};
