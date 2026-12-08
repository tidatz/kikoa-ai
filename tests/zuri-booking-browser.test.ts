import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zuriBookingFiles, ZURI_MIGRATION } from "../server/engine/zuri-booking.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";

// The adapter is deliberately local. It runs the actual migration and RPC as
// anon in PostgreSQL, but is not a substitute for hosted Supabase/PostgREST QA.
const configured = process.env.ZURI_TEST_DATABASE_URL;
test("Zuri browser → sandboxed public files → local RPC → PostgreSQL", {
  skip: !configured && "Run with scripts/with-zuri-postgres.mjs and the optional zuri-tools dependencies",
  timeout: 90_000,
}, async (t) => {
  const baseUrl = new URL(configured!);
  assert.ok(["postgres:", "postgresql:"].includes(baseUrl.protocol), "Use a PostgreSQL test URL");
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(baseUrl.hostname), "Only loopback test databases are allowed");
  assert.match(baseUrl.pathname, /^\/zuri_/, "Refuse a database without the isolated zuri_ test prefix");
  assert.equal(baseUrl.search, "", "Connection overrides are forbidden");
  assert.equal(baseUrl.hash, "", "Connection overrides are forbidden");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const toolRequire = createRequire(path.join(process.env.ZURI_TEST_TOOLS_DIR ?? path.join(root, "tests/fixtures/zuri-tools"), "package.json"));
  const pg = toolRequire("pg");
  const { chromium: playwright } = toolRequire(process.env.ZURI_PLAYWRIGHT_MODULE ?? "playwright");
  const chromiumModule = toolRequire.resolve(process.env.ZURI_CHROMIUM_MODULE ?? "@sparticuz/chromium");
  const chromium = (await import(pathToFileURL(chromiumModule).href)).default;

  const admin = new pg.Client({ connectionString: baseUrl.href });
  await admin.connect();
  const dbName = "zuri_browser_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${dbName}`);
  baseUrl.pathname = "/" + dbName;
  const database = new pg.Client({ connectionString: baseUrl.href });
  await database.connect();
  await database.query(`do $roles$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin nosuperuser noinherit; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin nosuperuser noinherit; end if;
  end $roles$;`);
  const generated = zuriBookingFiles();
  await database.query(generated[ZURI_MIGRATION]);

  let responseModes: string[] = [];
  let calls: Array<Record<string, unknown>> = [];
  let origins: string[] = [];
  let fixtureOrigin = "";
  const apiKey = "public-local-regression-key";
  const server = createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url!, fixtureOrigin);
      if (requestUrl.pathname === "/previous") {
        res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><h1>Local previous page</h1>"); return;
      }
      if (requestUrl.pathname === "/rest/v1/rpc/zuri_request_booking") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "apikey, content-type, authorization");
        if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
        assert.equal(req.method, "POST");
        assert.equal(req.headers.apikey, apiKey);
        origins.push(String(req.headers.origin));
        let body = "";
        for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body);
        calls.push(payload);
        const mode = responseModes.shift() ?? "ok";
        if (mode === "unavailable") { res.writeHead(503).end("Unavailable"); return; }
        const connection = new pg.Client({ connectionString: baseUrl.href });
        let result;
        try {
          await connection.connect();
          await connection.query("begin");
          await connection.query("set local role anon");
          result = await connection.query(`select public.zuri_request_booking($1::uuid,$2::date,$3::date,$4::integer,$5::text,$6::text) as request_id`, [
            payload.p_request_id, payload.p_arrival, payload.p_departure,
            payload.p_guests, payload.p_room, payload.p_contact,
          ]);
          await connection.query("commit");
        } catch {
          await connection.query("rollback").catch(() => {});
          res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ message: "Invalid booking request" }));
          return;
        } finally { await connection.end(); }
        // Both faults happen AFTER the durable commit, as with a lost response.
        if (mode === "drop") {
          // Flush a partial receipt before losing the connection. A bare socket
          // reset can be automatically retried by Chromium before fetch rejects.
          res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "999" });
          res.write('"', () => res.destroy()); return;
        }
        if (mode === "wrong-id") {
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(randomUUID())); return;
        }
        if (mode === "invalid-json") {
          res.writeHead(200, { "Content-Type": "application/json" }).end("invalid-json"); return;
        }
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result.rows[0].request_id));
        return;
      }
      const missing = requestUrl.pathname.startsWith("/missing/");
      const files = { ...generated, "kikoa.config.js": `export const SUPABASE_URL=${missing ? "null" : JSON.stringify(fixtureOrigin)};export const SUPABASE_ANON_KEY=${missing ? "null" : JSON.stringify(apiKey)};` };
      const subpath = requestUrl.pathname.replace(/^\/(site|missing)\//, "");
      const response = serveProjectFiles(files, subpath, { sandboxed: true, cache: "no-store" });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain" }).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  fixtureOrigin = `http://127.0.0.1:${address.port}`;
  // Packaged Chromium ships permissive screenshot defaults. Keep real CSP/CORS
  // enforcement enabled so this suite tests the actual browser security model.
  const browserArgs = chromium.args.filter((arg: string) => ![
    "--disable-web-security", "--allow-running-insecure-content", "--disable-site-isolation-trials",
  ].includes(arg) && !arg.startsWith("--disable-features="));
  const browser = await playwright.launch({ executablePath: await chromium.executablePath(), args: browserArgs, headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  // Fonts and marketing images in the starter are irrelevant to booking QA.
  // Prevent every browser request to an external host, including unexpected ones.
  await context.route("**/*", route => new URL(route.request().url()).origin === fixtureOrigin ? route.continue() : route.abort());
  const page = await context.newPage();
  const browserErrors: string[] = [];
  page.on("pageerror", (error: Error) => browserErrors.push(error.message));
  t.after(async () => {
    await context.close();
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await database.end();
    await admin.query(`drop database ${dbName} with (force)`);
    await admin.end();
  });

  const tzToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Dar_es_Salaam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const day = (offset: number) => new Date(Date.parse(tzToday + "T00:00:00Z") + offset * 86_400_000).toISOString().slice(0, 10);
  const details = { arrival: day(7), departure: day(10), guests: "2", room: "garden", contact: "Guest@Example.invalid" };
  async function fill(values = details) {
    for (const name of ["arrival", "departure", "contact"]) await page.locator(`[name=${name}]`).fill(values[name]);
    for (const name of ["guests", "room"]) await page.locator(`[name=${name}]`).selectOption(values[name]);
  }
  async function reset() {
    await database.query("truncate public.zuri_booking_requests");
    responseModes = []; calls = []; origins = [];
    await page.goto(fixtureOrigin + "/site/");
    await page.locator("#booking button[type=submit]").waitFor({ state: "visible" });
    await page.waitForFunction(() => !(document.querySelector("#booking button[type=submit]") as HTMLButtonElement).disabled);
  }
  async function status(pattern: RegExp) {
    await page.waitForFunction(({ source, flags }) => new RegExp(source, flags).test(document.querySelector("#booking-status")?.textContent ?? ""), { source: pattern.source, flags: pattern.flags });
    return await page.locator("#booking-status").textContent();
  }
  async function submit() { await page.locator("#booking button[type=submit]").click(); }
  async function rows() { return (await database.query("select request_id, contact from public.zuri_booking_requests order by created_at, request_id")).rows; }

  await t.test("missing database configuration disables submission and never calls a backend", async () => {
    await page.goto(fixtureOrigin + "/missing/");
    await status(/not connected|not available/i);
    assert.equal(await page.locator("#booking button[type=submit]").isDisabled(), true);
    assert.equal(calls.length, 0);
  });

  await t.test("exact public CSP permits modules and RPC while a rapid double submit stores one normalized request", async () => {
    await reset();
    assert.equal(await page.evaluate(() => globalThis.origin), "null", "CSP must retain the opaque sandbox origin");
    assert.equal(await page.evaluate(() => localStorage.length), 0, "Storage shim starts empty");
    await fill();
    await page.locator("#booking").evaluate((form: HTMLFormElement) => { form.requestSubmit(); form.requestSubmit(); });
    const message = await status(/request received/i);
    assert.match(message!, /not yet confirmed|not a confirmed reservation/i);
    assert.equal(calls.length, 1);
    assert.deepEqual(origins, ["null"]);
    const persisted = await rows();
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].contact, "guest@example.invalid");
    assert.equal(persisted[0].request_id, calls[0].p_request_id);
    const hash = new URL(page.url()).hash;
    assert.match(hash, /zuri_request=[0-9a-f-]{36}/);
    assert.match(hash, /zuri_fingerprint=[0-9a-f]{64}/);
    assert.doesNotMatch(hash, /guest|example|arrival|contact|room/i);
    assert.equal(await page.locator("#booking button[type=submit]").isDisabled(), true);
    assert.equal(await page.locator("#new-booking").isVisible(), true);
  });

  await t.test("lost committed response, reload and normalized retry retain the UUID and a single durable row", async () => {
    await reset(); responseModes = ["drop"];
    await fill(); await submit();
    await status(/could not confirm|unable to confirm/i);
    assert.equal((await rows()).length, 1);
    const originalId = calls[0].p_request_id;
    const originalHash = new URL(page.url()).hash;
    await page.reload();
    await page.waitForFunction(() => !(document.querySelector("#booking button[type=submit]") as HTMLButtonElement).disabled);
    await fill({ ...details, contact: "guest@example.invalid" });
    await submit(); await status(/request received/i);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].p_request_id, originalId);
    assert.equal((await rows()).length, 1);
    assert.equal(new URL(page.url()).hash, originalHash);
  });

  await t.test("Back and Forward preserve the retry reference without a tokenless duplicate history entry", async () => {
    await reset();
    await page.goto(fixtureOrigin + "/previous");
    await page.goto(fixtureOrigin + "/site/");
    await page.waitForFunction(() => !(document.querySelector("#booking button[type=submit]") as HTMLButtonElement).disabled);
    const historyLength = await page.evaluate(() => history.length);
    responseModes = ["drop"];
    await fill(); await submit(); await status(/could not confirm|unable to confirm/i);
    const first = calls[0].p_request_id;
    const fragment = new URL(page.url()).hash;
    assert.equal(await page.evaluate(() => history.length), historyLength);
    await page.goBack();
    assert.equal(new URL(page.url()).pathname, "/previous");
    await page.goForward();
    assert.equal(new URL(page.url()).hash, fragment);
    await page.waitForFunction(() => !(document.querySelector("#booking button[type=submit]") as HTMLButtonElement).disabled);
    await fill(); await submit(); await status(/request received/i);
    assert.equal(calls[1].p_request_id, first);
    assert.equal((await rows()).length, 1);
  });

  for (const fault of ["wrong-id", "invalid-json", "unavailable"]) {
    await t.test(`${fault} is not shown as success, and retry reuses the request identity`, async () => {
      await reset(); responseModes = [fault];
      await fill(); await submit();
      const message = await status(/could not confirm|unable to confirm/i);
      assert.doesNotMatch(message!, /^request received/i);
      assert.equal(await page.locator("#new-booking").isVisible(), false);
      const first = calls[0].p_request_id;
      await submit(); await status(/request received/i);
      assert.equal(calls[1].p_request_id, first);
      assert.equal((await rows()).length, 1);
    });
  }

  await t.test("changed details after uncertain delivery get a fresh identity; no old request is overwritten", async () => {
    await reset(); responseModes = ["drop"];
    await fill(); await submit(); await status(/could not confirm|unable to confirm/i);
    await fill({ ...details, room: "ocean" });
    await submit(); await status(/request received/i);
    assert.notEqual(calls[1].p_request_id, calls[0].p_request_id);
    assert.equal((await rows()).length, 2);
  });

  await t.test("another successful request requires the explicit new request action", async () => {
    await reset(); await fill(); await submit(); await status(/request received/i);
    const first = calls[0].p_request_id;
    await page.locator("#new-booking").click();
    assert.equal(new URL(page.url()).hash, "");
    await fill(); await submit(); await status(/request received/i);
    assert.notEqual(calls[1].p_request_id, first);
    assert.equal((await rows()).length, 2);
  });

  assert.deepEqual(browserErrors, [], "Generated app should have no uncaught browser errors");
});
