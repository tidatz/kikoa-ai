// Disposable database; no Netlify, AI or payment calls.
import {readFile,readdir} from "node:fs/promises";
import {registerHooks} from "node:module";
import {randomUUID} from "node:crypto";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {Hono} from "hono";
import test from "node:test";
import assert from "node:assert/strict";

test("entry plan quotes gate writes and a successful retry returns the original job", async()=>{
 const pg=new PGlite(),fetchBefore=globalThis.fetch;
 const hooks=registerHooks({load(url,context,next){
  if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.entryQuoteDb"};
  if(url.includes("/node_modules/@netlify/blobs/"))return {format:"module",shortCircuit:true,source:'export function getStore(name){if(name?.name!=="kikoa-keyring")throw Error("Test unexpectedly accessed storage");return {get:async()=>"11".repeat(32)}}'};
  return next(url,context);
 }});
 const workerEvents=[];
 globalThis.fetch=async url=>{
   const endpoint=new URL(String(url));
   assert.equal(endpoint.href,"https://entry.test/.netlify/functions/worker");
   workerEvents.push(endpoint.href);
   return new Response(null,{status:202});
 };
 try{
   globalThis.entryQuoteDb=drizzle({client:pg});
   const root=new URL("../../netlify/database/migrations/",import.meta.url);
   for(const d of (await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name)))
    await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
   await pg.exec("insert into profiles(id,email) values('learner','learner@example.invalid');insert into coin_accounts(user_id,balance) values('learner',10);");
   const {projectRoutes}=await import("../../server/routes/projects.ts");
   const {setSetting}=await import("../../server/settings.ts");
   const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:"learner"});await next()}).route("/api",projectRoutes)
     .onError((e,c)=>c.json({ok:false,error:{code:e.code,message:e.message,details:e.details}},e.status||500));
   const entryId=randomUUID(),idea="Build a synthetic Zanzibar rooms and booking-request website.";
   const payload={entryId,name:"Zuri Stays",idea,entryTemplate:"zuri",entryPlanMaxCoins:1};
   const send=(body=payload)=>app.request("https://entry.test/api/projects",{method:"POST",body:JSON.stringify(body),headers:{"content-type":"application/json"}});
   const snapshot=async()=>(await pg.query(`select (select count(*)::int from projects) projects,
     (select count(*)::int from job_runs) jobs,(select count(*)::int from coin_transactions) ledger,
     (select balance from coin_accounts where user_id='learner') balance`)).rows[0];
   const price=plan=>setSetting("ai.pricing",{plan,build:3,modify:1},"learner");
   await price(2);
   const rejected=await send(), failure=await rejected.json();
   assert.equal(rejected.status,409);assert.equal(failure.error.code,"entry_quote_changed");
   assert.deepEqual(failure.error.details,{approved:1,current:2});
   const build=await send({...payload,entryId:randomUUID(),entryPlanMaxCoins:undefined,entryMaxCoins:4});
   assert.equal(build.status,409);assert.deepEqual((await build.json()).error.details,{approved:4,current:5});
   assert.deepEqual(await snapshot(),{projects:0,jobs:0,ledger:0,balance:10});assert.equal(workerEvents.length,0);
   await price(1);
   const accepted=await send();
   const ok=await accepted.json();assert.equal(accepted.status,201,JSON.stringify(ok));
   const [job]=(await pg.query("select id,kind,coins_reserved from job_runs")).rows;
   assert.deepEqual(job,{id:ok.data.jobId,kind:"plan",coins_reserved:1});
   const [{brief}]=(await pg.query("select brief from project_specs")).rows;
   assert.equal(brief.idea,idea);assert.equal(brief.entryTemplate,"zuri");
   assert.equal(brief.entryPlanMaxCoins,1);assert.equal(brief.entryMaxCoins,null);
   const state=await snapshot();assert.deepEqual(state,{projects:1,jobs:1,ledger:1,balance:9});
   await price(2);
   const retry=await send();
   assert.equal(retry.status,200);assert.equal((await retry.json()).data.jobId,job.id);
   assert.deepEqual(await snapshot(),state);assert.equal(workerEvents.length,1);
 }finally{hooks.deregister();globalThis.fetch=fetchBefore;delete globalThis.entryQuoteDb;await pg.close();}
});
