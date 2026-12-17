// Real Hono routes, KIKOA transactions/RLS and worker; synthetic provider and workers, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { Hono } from "hono";

test("project image is opt-in, owner-only, idempotent, saved privately and costs no Coins in the pilot", async () => {
  const origin="https://deploy-preview-77--fixture.netlify.app";
  const pg = new PGlite(), id = randomUUID();
  const fetchBefore = globalThis.fetch;
  let queueCalls = 0, providerCalls = 0;
  const knobs = { KIKOA_IMAGE_PILOT_ENABLED:"true", KIKOA_IMAGE_PILOT_SLOT:"slot_integration_01",
    KIKOA_IMAGE_PILOT_USER_ID:"owner", KIKOA_IMAGE_PILOT_PROJECT_ID:id, KIKOA_IMAGE_OPENAI_KEY:"local-fixture-never-real", KIKOA_IMAGE_PILOT_ORIGIN:origin };
  const prev = Object.fromEntries(Object.keys(knobs).map(k => [k,process.env[k]]));
  const webp="UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoMAAwAAUAmJaACdLoB+AADsAD+8MQL/yC5YXXI1/7Kx9Kx9Kx+vQAA";
  const hooks = registerHooks({ load(url, ctx, next) {
    if (url.endsWith("/db/index.ts")) return {format:"module",shortCircuit:true,source:"export const db=globalThis.imageLocalDb"};
    if (url.includes("/node_modules/openai/") && /\/index\.mjs$/.test(url))
      return {format:"module",shortCircuit:true,source:`export default class OpenAI {constructor(options) { this.images = {generate:(request)=>globalThis.imageFixture(options,request)}; }}`};
    if (url.endsWith("/server/crypto.ts")) {
      const loaded=next(url,ctx);
      return {...loaded,source:Buffer.from(loaded.source).toString("utf8").replace('return createHmac("sha256", await subKey(purpose)).update(data).digest("base64url");','return "local-worker-signature";')};
    }
    return next(url, ctx);
  }});
  try {
    globalThis.imageLocalDb=drizzle({client:pg});
    globalThis.fetch=async (url) => {
      assert.equal(String(url),origin+"/.netlify/functions/worker");
      queueCalls++;
      return new Response(null,{status:202});
    };
    globalThis.imageFixture=async(options,request)=>{
      providerCalls++;
      assert.equal(options.apiKey,"local-fixture-never-real");
      assert.equal(options.maxRetries,0);
      assert.equal(options.baseURL,"https://api.openai.com/v1");
      assert.equal(request.n,1);
      assert.equal(request.output_format,"webp");
      assert.equal(request.prompt,"Picha ya kikombe cha kahawa");
      return {data:[{b64_json:webp}]};
    };
    const migrations=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const dir of (await readdir(migrations,{withFileTypes:true})).filter(e=>e.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))){
      await pg.exec(await readFile(new URL(dir.name+"/migration.sql",migrations),"utf8"));
    }
    await pg.query("insert into profiles(id,email) values ('owner','owner@example.invalid'),('outside','outside@example.invalid')");
    await pg.query("insert into projects(id,owner_id,name,slug,tech_profile) values($1,'owner','Project','project','static-web')",[id]);
    const {projectRoutes}=await import("../../server/routes/projects.ts");
    const {runJob}=await import("../../server/worker.ts");
    const app=new Hono();
    app.use("*",async(c,next)=>{c.set("user",{id:c.req.header("x-fixture-user")||"owner"});await next();});
    app.onError((e,c)=>c.json({error:e.message},e.status??500));
    app.route("/",projectRoutes);
    const http=(path,opts={})=>app.request(origin+path,opts);
    const post=(u="owner",confirm=true,prompt="Picha ya kikombe cha kahawa")=>http(`/projects/${id}/images`,{
      method:"POST",headers:{"content-type":"application/json","x-fixture-user":u},body:JSON.stringify({prompt,shape:"landscape",confirm})});
    for(const k of Object.keys(knobs))delete process.env[k];
    assert.equal((await post()).status,404);
    Object.assign(process.env,knobs);
    assert.equal((await post("outside")).status,404);
    assert.equal((await post("owner",false)).status,400);
    assert.equal(queueCalls,0);
    const start=await post();
    assert.equal(start.status,202,await start.clone().text());
    const jobId=(await start.json()).data.jobId;
    const dup=await post("owner",true,"Another request should not make a second image");
    assert.equal(dup.status,202,await dup.clone().text());
    assert.deepEqual((await dup.json()).data,{jobId,duplicate:true});
    assert.equal(queueCalls,1);
    assert.equal(providerCalls,0);
    await runJob(jobId);
    await runJob(jobId);
    assert.equal(providerCalls,1);
    const jobs=(await pg.query("select status,output,coins_charged from job_runs")).rows;
    assert.equal(jobs.length,1);
    assert.equal(jobs[0].status,"succeeded",JSON.stringify((await pg.query("select error from job_runs")).rows));
    assert.equal(jobs[0].coins_charged,0);
    assert.equal((await pg.query("select count(*)::int n from coin_transactions")).rows[0].n,0);
    assert.equal((await pg.query("select count(*)::int n from project_versions where project_id=$1",[id])).rows[0].n,1);
    const path=jobs[0].output.path;
    const fileUrl=`/projects/${id}/images/content?download=1&path=`+encodeURIComponent(path);
    const got=await http(fileUrl);
    assert.equal(got.status,200);
    assert.equal(got.headers.get("cache-control"),"private, no-store");
    assert.match(got.headers.get("content-disposition"),/^attachment.*\.webp"$/);
    assert.equal(Buffer.from(await got.arrayBuffer()).toString("base64"),webp);
    assert.equal((await http(fileUrl,{headers:{"x-fixture-user":"outside"}})).status,404);
    assert.deepEqual((await (await http("/jobs/"+jobId)).json()).data.input,{});
    Object.assign(process.env,{KIKOA_IMAGE_PILOT_SLOT:"second_synthetic_attempt"});
    const crashed=await post();
    assert.equal(crashed.status,429,"first pilot reached the route rate cap");
    const {enqueueJob,claimJob}=await import("../../server/jobs.ts");
    const stale=(await enqueueJob({userId:"owner",projectId:id,kind:"project_image",coins:0,input:{
      prompt:"Picha ya kikombe cha kahawa",shape:"square",slot:"second_synthetic_attempt",origin
    },reason:"synthetic worker recovery",origin,idempotencyKey:"local-stale-fixture"})).job;
    await claimJob(stale.id);
    await pg.query("update job_runs set heartbeat_at=now()-interval '20 minutes' where id=$1",[stale.id]);
    await runJob(stale.id);
    const lost=(await pg.query("select status,error,attempts from job_runs where id=$1",[stale.id])).rows[0];
    assert.equal(lost.status,"failed");
    assert.match(lost.error,/not be retried automatically/);
    assert.equal(lost.attempts,2);
    assert.equal(providerCalls,1);
  } finally {
    hooks.deregister(); globalThis.fetch=fetchBefore; delete globalThis.imageFixture; delete globalThis.imageLocalDb;
    for (const [k,v] of Object.entries(prev)) if(v===undefined)delete process.env[k];else process.env[k]=v;
    await pg.close();
  }
});
