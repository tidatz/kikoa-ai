import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zuriBookingFiles, ZURI_MIGRATION } from "../server/engine/zuri-booking.ts";
import { templateBootstrapCodes } from "../server/engine/template-export.ts";
import { withBrowserRuntime } from "../server/infra/browser-router.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";

// The adapter is deliberately local. It runs the actual migration and RPC as
// anon in PostgreSQL, but is not a substitute for hosted Supabase/PostgREST QA.
const configured = process.env.ZURI_TEST_DATABASE_URL;
test("Zuri browser → sandboxed public files → local RPC → PostgreSQL", {
  skip: !configured && "Run with scripts/with-zuri-postgres.mjs and the optional zuri-tools dependencies",
  timeout: 180_000,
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
  const ownerId=randomUUID(), outsiderId=randomUUID(), receptionistId=randomUUID();
  await database.query(`create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.auth_uid',true),'')::uuid$$;
    grant usage on schema auth to authenticated;`);
  await database.query("insert into auth.users values ($1,'owner@example.test',now()),($2,'outsider@example.test',now()),($3,'reception@example.test',now())",[ownerId,outsiderId,receptionistId]);
  const generated = zuriBookingFiles("owner@example.test");
  const [setupCode]=templateBootstrapCodes(generated);
  assert.ok(setupCode);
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
      const staffRpc = requestUrl.pathname.match(/^\/rest\/v1\/rpc\/(kikoa_claim_owner|zuri_desk|zuri_decide)$/)?.[1];
      if(staffRpc){
        res.setHeader("Access-Control-Allow-Origin","*");
        res.setHeader("Access-Control-Allow-Methods","POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers","apikey, content-type, authorization");
        if(req.method==="OPTIONS"){res.writeHead(204).end();return;}
        if(req.method!=="POST" || req.headers.apikey!==apiKey){res.writeHead(403).end();return;}
        const user=req.headers.authorization==="Bearer fixture-owner" ? ownerId :
          req.headers.authorization==="Bearer fixture-reception" ? receptionistId : (req.headers.authorization==="Bearer fixture-outsider" ||
          req.headers.authorization?.endsWith(".fixture") && req.headers.authorization.includes("Bearer eyJ0eXAiOiJKV1QifQ.")) ? outsiderId : null;
        if(!user){res.writeHead(403).end();return;}
        let raw="";for await (const part of req)raw+=part;
        const p=JSON.parse(raw);
        const queries:Record<string,[string,unknown[]]>={
          kikoa_claim_owner:["select public.kikoa_claim_owner($1::text) as result",[p.p_setup_token]],
          zuri_desk:["select * from public.zuri_desk($1::int)",[p.p_offset]],
          zuri_decide:["select public.zuri_decide($1::uuid,$2::text,$3::text) as result",[p.p_id,p.p_expected,p.p_next]]
        };
        const connection=new pg.Client({connectionString:baseUrl.href});
        try{
          await connection.connect();await connection.query("begin");await connection.query("set local role authenticated");
          await connection.query("select set_config('fixture.auth_uid',$1,true)",[user]);
          const [sql,args]=queries[staffRpc],result=await connection.query(sql,args);
          await connection.query("commit");
          res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(staffRpc==="zuri_desk"?result.rows:result.rows[0].result));
        }catch{
          await connection.query("rollback").catch(()=>{});
          res.writeHead(403,{"Content-Type":"application/json"}).end(JSON.stringify({message:"Operation denied"}));
        }finally{await connection.end();}
        return;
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
      if (/^\/bridge(?:-missing)?\//.test(requestUrl.pathname)) {
        const missing = requestUrl.pathname.startsWith("/bridge-missing/");
        const bridgeFiles=withBrowserRuntime({
          "index.html": '<!doctype html><html lang="sw"><head><title>Router fixture</title></head><button id="book">Tuma ombi</button><button id="staff-only">Rekodi za mapokezi</button><output id="result" role="status"></output><script type="module" src="./router.js"></script></html>',
          "router.js": `import {callRpc} from "./kikoa.router.js";
            const result=document.querySelector("#result");
            const user="eyJ0eXAiOiJKV1QifQ."+btoa(JSON.stringify({role:"authenticated",sub:"outside"})).replace(/=+$/,"")+".fixture";
            document.querySelector("#book").onclick=async()=>{
              const now=new Date(), start=new Date(+now+3*86400000).toISOString().slice(0,10), end=new Date(+now+5*86400000).toISOString().slice(0,10);
              try { const id=await callRpc("zuri_request_booking",{p_request_id:crypto.randomUUID(),p_arrival:start,p_departure:end,p_guests:2,p_room:"garden",p_contact:"router-guest@example.invalid"}); result.textContent="Imepokelewa: "+id; }
              catch(e){result.textContent=e.code}
            };
            document.querySelector("#staff-only").onclick=async()=>{try { await callRpc("zuri_desk",{p_offset:0},{accessToken:user});result.textContent="Unexpected access"; }catch(e){result.textContent=e.code;}};
          `,
        },`export const SUPABASE_URL=${missing?"null":JSON.stringify(fixtureOrigin)};export const SUPABASE_ANON_KEY=${missing?"null":JSON.stringify(apiKey)};`);
        const response=serveProjectFiles(bridgeFiles,requestUrl.pathname.replace(/^\/bridge(?:-missing)?\//,""),{sandboxed:true,cache:"no-store"});
        res.writeHead(response.status,Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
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
  page.setDefaultTimeout(12000);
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
    await database.query("truncate public.zuri_decisions, public.zuri_booking_requests");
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

  await t.test("mobile guest sees the room estimate before submitting and can change the room without a write", async () => {
    await reset();
    await fill({ ...details, departure: day(9) });
    assert.match((await page.locator("#stay-estimate").textContent())!,/TSh 380,000/);
    await page.locator("[name=room]").selectOption("ocean");
    assert.match((await page.locator("#stay-estimate").textContent())!,/TSh 570,000/);
    await page.locator("[name=departure]").fill(day(7));
    assert.equal((await page.locator("#stay-estimate").textContent())!.trim(),"");
    assert.equal(calls.length,0);
    assert.equal((await rows()).length,0);
  });

  await t.test("managed router in sandboxed browser saves to PostgreSQL, fails without binding, and denies nonstaff", async () => {
    await reset();
    await page.goto(fixtureOrigin+"/bridge-missing/");
    await page.locator("#book").click();
    await page.waitForFunction(()=>document.querySelector("#result")?.textContent==="backend_not_connected");
    assert.equal(calls.length,0);
    await page.goto(fixtureOrigin+"/bridge/");
    await page.locator("#book").click();
    await page.waitForFunction(()=>document.querySelector("#result")?.textContent?.startsWith("Imepokelewa:"));
    const receipt=(await page.locator("#result").textContent())!.split(": ")[1];
    assert.equal((await rows())[0].request_id,receipt);
    assert.equal((await rows())[0].contact,"router-guest@example.invalid");
    await page.reload();
    await page.locator("#staff-only").click();
    await page.waitForFunction(()=>document.querySelector("#result")?.textContent==="access_denied");
    assert.deepEqual(await rows(),[{request_id:receipt,contact:"router-guest@example.invalid"}]);
    const served=(await page.request.get(fixtureOrigin+"/bridge/kikoa.router.js"));
    assert.match(await served.text(), /SUPABASE_ANON_KEY/);
    assert.doesNotMatch(await served.text(), /SUPABASE_SERVICE_ROLE_KEY|OPENAI_API_KEY|PRIVATE OWNER SETUP CODE/);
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

  await t.test("separate staff browser sees the durable requests and confirms only one overlapping stay",async()=>{
    await reset();
    responseModes=["wrong-id"]; // The first commit happened, but the guest cannot verify the receipt.
    await fill();await submit();await status(/could not confirm/i);
    await page.reload();
    await page.waitForFunction(() => !(document.querySelector("#booking button[type=submit]") as HTMLButtonElement).disabled);
    await fill();await submit();
    const receipt=await status(/request received/i);
    const guestReference=receipt?.match(/Save reference ([a-f0-9-]{36})\./i)?.[1];
    assert.ok(guestReference,"The guest received a reference in the browser");
    assert.equal(guestReference,calls[1].p_request_id);
    assert.equal(calls[0].p_request_id,calls[1].p_request_id);
    assert.equal((await rows()).length,1);
    await page.locator("#new-booking").click();
    await fill({...details,arrival:day(8),contact:"other@example.invalid"});
    await submit();await status(/request received/i);
    assert.equal((await rows()).length,2);
    const guestStatus=await page.evaluate(async()=>fetch("/rest/v1/rpc/zuri_desk",{
      method:"POST",headers:{apikey:"public-local-regression-key","Content-Type":"application/json"},body:JSON.stringify({p_offset:0})
    }).then(r=>r.status));
    assert.equal(guestStatus,403);
    assert.equal(await page.locator("#reservations article").count(),0);

    const staff=await browser.newContext({viewport:{width:1240,height:860}});
    try{
      // Only the Auth interface is simulated; all persistence and staff checks
      // run under actual PostgreSQL roles with generated SQL in the same database.
      let sdkAttempts = 0, sdkFailures = 1;
      await staff.route("**/*",route=>{
        const url=route.request().url();
        if(new URL(url).origin===fixtureOrigin)return route.continue();
        if(!["https://esm.sh/@supabase/supabase-js@2","https://esm.sh/@supabase/supabase-js@2?target=es2022"].includes(url))return route.abort();
        sdkAttempts++;
        if(sdkFailures>0){sdkFailures--;return route.abort();}

        return route.fulfill({headers:{"Access-Control-Allow-Origin":"*","Content-Type":"text/javascript"},body:`
          export function createClient(url,key){
            let token="";
            const signInWithPassword=async({email,password})=>{
              token=password==="fixture-password"?(email==="owner@example.test"?"fixture-owner":email==="outsider@example.test"?"fixture-outsider":email==="reception@example.test"?"fixture-reception":""):"";
              return token?{data:{session:{}},error:null}:{data:{},error:"Invalid fixture credentials"};
            };
            return {auth:{signInWithPassword,signOut:async()=>{token="";}},rpc:async(name,p)=>{
              const r=await fetch(new URL("/rest/v1/rpc/"+name,url),{method:"POST",headers:{apikey:key,authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(p)});
              const data=await r.json();return r.ok?{data,error:null}:{data:null,error:data};
            }};
          }`});
      });
      const desk=await staff.newPage();
      desk.setDefaultTimeout(12000);
      desk.on("dialog",dialog=>dialog.accept());
      const login=async(email:string,code="")=>{
        if(!await desk.locator("#desk").evaluate((el:HTMLDetailsElement)=>el.open)) await desk.locator("#desk summary").click();
        await desk.locator("#staff input").nth(0).fill(email);
        await desk.locator("#staff input").nth(1).fill("fixture-password");
        if(code)await desk.locator("#staff input").nth(2).fill(code);
        await desk.locator("#staff").getByRole("button",{name:"Sign in",exact:true}).click();
      };
      await desk.goto(fixtureOrigin+"/site/");
      assert.equal(sdkAttempts,0,"SDK must not load until the staff desk opens");
      await desk.locator("#desk summary").click();
      await desk.locator("#desk-retry").waitFor({state:"visible"});
      assert.equal(sdkAttempts,1);
      assert.equal(await desk.locator("#staff button").first().isDisabled(),true,"cannot submit before Auth initializes");
      assert.match((await desk.locator("#desk-note").textContent())!,/No sign-in was attempted/);
      await desk.locator("#desk-retry").click();
      await desk.waitForFunction(()=>document.querySelector("#desk-note")?.textContent?.includes("confirmed staff account"));
      assert.equal(sdkAttempts,2);
      assert.equal(await desk.locator("#desk-retry").isVisible(),false);
      await login("outsider@example.test");
      await desk.waitForFunction(()=>document.querySelector("#desk-note")?.textContent?.includes("Unable to complete"));
      assert.equal(await desk.locator("#staff-tools").isVisible(),false);
      await desk.reload();await login("owner@example.test",setupCode);
      const find=(contact:string)=>desk.locator("#reservations article").filter({hasText:contact});
      const first=find("guest@example.invalid"),second=find("other@example.invalid");
      await first.getByText("garden · pending",{exact:true}).waitFor();
      await second.getByText("garden · pending",{exact:true}).waitFor();
      await first.getByRole("button",{name:"Confirm stay",exact:true}).click();
      await first.getByText("garden · confirmed",{exact:true}).waitFor();
      await second.getByRole("button",{name:"Confirm stay",exact:true}).click();
      await desk.waitForFunction(()=>document.querySelector("#desk-note")?.textContent?.includes("Check overlaps"));
      await second.getByText("garden · pending",{exact:true}).waitFor();
      // Explicit fixture provisioning, not evidence of any in-app staff invitation.
      await database.query("insert into public.kikoa_staff(user_id,role) values ($1,'member')",[receptionistId]);
      await desk.reload();
      assert.equal(await desk.locator("#staff-tools").isVisible(),false,"Reload does not retain the desk session");
      const replied=desk.waitForResponse((res: any)=>new URL(res.url()).pathname==="/rest/v1/rpc/zuri_desk" &&
        res.request().method()==="POST" && res.request().headers().authorization==="Bearer fixture-reception");
      await login("reception@example.test");
      const deskReply=await replied;
      assert.equal(deskReply.status(),200);
      const deskRows=await deskReply.json();
      assert.equal(deskRows.filter((row:{id:string})=>row.id===guestReference).length,1);
      await first.getByText("Reference: "+guestReference,{exact:true}).waitFor();
      await first.getByText("garden · confirmed",{exact:true}).waitFor();
      assert.equal((await database.query("select count(*)::int as n from public.zuri_decisions")).rows[0].n,1);
      sdkFailures=2;const lastAttempts=sdkAttempts;
      await desk.reload();await desk.locator("#desk summary").click();
      await desk.locator("#desk-retry").waitFor({state:"visible"});await desk.locator("#desk-retry").click();
      await desk.waitForFunction(()=>document.querySelector("#desk-note")?.textContent?.includes("Reload this page"));
      assert.equal(await desk.locator("#desk-retry").isVisible(),false);
      assert.equal(await desk.locator("#staff button").first().isDisabled(),true);
      await desk.locator("#desk summary").click();await desk.locator("#desk summary").click();
      assert.equal(sdkAttempts,lastAttempts+2,"failure cannot cause an unbounded retry loop");
    }finally{await staff.close();}
  });

  assert.deepEqual(browserErrors, [], "Generated app should have no uncaught browser errors");
});
