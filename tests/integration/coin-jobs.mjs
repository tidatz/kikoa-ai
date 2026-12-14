// Node 24 + @electric-sql/pglite. No external database or worker calls.
import {registerHooks} from "node:module";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import test from "node:test";
import assert from "node:assert/strict";

test("job, ledger, resume and refund are atomic and retry-safe",async()=>{
 const pg = new PGlite();
 const hooks=registerHooks({load(url,ctx,next){
   if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
   if(url.endsWith("/server/crypto.ts"))return {format:"module",shortCircuit:true,source:"export const sign=async()=> 'test'"};
   return next(url,ctx);
 }});
 const original=globalThis.fetch;
 try {
   await pg.exec(`
     create table job_runs(id uuid primary key, project_id uuid,user_id text, kind text,status text,stage text,progress int default 0,
       idempotency_key text,input jsonb,output jsonb,events jsonb,error text,coins_reserved int,coins_charged int default 0,
       attempts int default 0,heartbeat_at timestamptz,started_at timestamptz,finished_at timestamptz,created_at timestamptz default now(),
       unique(user_id,idempotency_key));
     create table coin_accounts(user_id text primary key,balance int check(balance>=0),lifetime_granted int default 0,lifetime_spent int default 0,updated_at timestamptz);
     create table coin_transactions(id uuid primary key default gen_random_uuid(),user_id text,type text,amount int,balance_after int,job_id uuid,project_id uuid,
       payment_id uuid,reason text,idempotency_key text unique,created_by text,created_at timestamptz default now());
     insert into coin_accounts(user_id,balance) values('owner',10);
   `);
   globalThis.localDb=drizzle({client:pg});
   let calls=0;
   globalThis.fetch=async()=>{calls++;return new Response(null,{status:202})};
   const {enqueueJob,finishJob,claimJob}=await import("../../server/jobs.ts");
   const opts={userId:"owner",projectId:null,kind:"build",coins:4,reason:"test",input:{},origin:"https://local.invalid",idempotencyKey:"build1"};
   const one=async sql=>(await pg.query(sql)).rows[0];
   const balance=async()=>(await one("select balance from coin_accounts")).balance;
   await assert.rejects(enqueueJob({...opts,coins:20}),e=>e.status===402);
   await assert.rejects(enqueueJob({...opts,beforeTrigger:async()=>{throw Error("copy failed")}}),/copy failed/);
   assert.equal(await balance(),10);
   assert.equal((await one("select count(*)::int n from job_runs")).n,0);
   assert.equal(calls,0);
   const {job}=await enqueueJob(opts);
   assert.equal(job.coinsReserved,4);
   assert.equal((await enqueueJob(opts)).duplicate,true);
   assert.equal(calls,1);
   assert.equal(await balance(),6);
   const active=await claimJob(job.id);
   await finishJob(job,{ok:false});
   assert.equal(await balance(),6);
   await pg.exec("alter table job_runs add constraint reject_failed check(status <> 'failed')");
   await assert.rejects(finishJob(active,{ok:false}));
   assert.equal(await balance(),6);
   await pg.exec("alter table job_runs drop constraint reject_failed");
   await finishJob(active,{ok:false});
   await finishJob(active,{ok:false});
   assert.equal(await balance(),10);
   assert.equal((await one("select count(*)::int n from coin_transactions where type='refund'")).n,1);
   assert.deepEqual((await one("select events from job_runs")).events.map(x=>x.type),["queued","refund","failed"]);
   const next=await enqueueJob({...opts,idempotencyKey:"build2"});
   const successful=await claimJob(next.job.id);
   await finishJob(successful,{ok:true});
   await finishJob(successful,{ok:false});
   assert.equal(await balance(),6);
 }finally{hooks.deregister();globalThis.fetch=original;delete globalThis.localDb;await pg.close()}
});
