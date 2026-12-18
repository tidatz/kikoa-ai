import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrationFiles } from "../../server/infra/migration-guard.ts";
import { REVIEW_CASES } from "../../src/lib/release-review.ts";

test("real deploy API and worker refuse missing review or drift; exact preview works and static releases stay available", {timeout:30000}, async () => {
  const pg=new PGlite(), projectId=randomUUID(), specId=randomUUID(), versionId=randomUUID(), badVersion=randomUUID();
  const staticId=randomUUID(), brochureId=randomUUID(), devId=randomUUID(), prodId=randomUUID();
  const originals={fetch:globalThis.fetch};
  const hooks=registerHooks({load(url,ctx,next) {
    if(url.endsWith("/db/index.ts")) return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
    if(url.endsWith("/server/crypto.ts")) {
      const r=next(url,ctx);
      return {...r,source:String(r.source).replace("if (cachedKey) return cachedKey;","return Buffer.alloc(32,29);")};
    }
    return next(url,ctx);
  }});
  const refs={development:"abcdefghijklmnopqrst",production:"zyxwvutsrqponmlkjihg"};
  const key="sb_publishable_synthetic00000000000";
  const fixtureFiles={
    "index.html":'<!doctype html><html lang="sw"><title>Records</title><script type="module" src="./app.js"></script></html>',
    "app.js":'import "./kikoa.config.js"; const login=async()=>db.auth.signInWithPassword(credentials); const save=async()=>db.from("notes").insert(record);',
    "supabase/migrations/001_notes.sql":"create table notes(id int primary key); alter table notes enable row level security; create policy readers on notes for select to authenticated using(false);",
  };
  const routeRequests=[];
  try {
    globalThis.localDb=drizzle({client:pg});
    globalThis.fetch=async(url,opts)=>{
      const u=new URL(url);
      assert.equal(u.origin,"http://fixture.local");
      routeRequests.push([u.pathname,opts?.method ?? "GET"]);
      return new Response("synthetic local hosting", {status:200});
    };
    const root=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const d of (await readdir(root,{withFileTypes:true})).filter(r=>r.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
      await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
    }
    await pg.exec("insert into profiles(id,email) values ('owner','u@example.invalid'),('outsider','o@example.invalid')");
    await pg.query("insert into projects(id,owner_id,name,slug,tech_profile) values($1,'owner','Notes','notes','static-supabase'),($2,'owner','Brochure','brochure','static-web')",[projectId,staticId]);
    const requirements={auth:{required:true},data:{persistenceRequired:true},pages:[{name:"Notes",path:"index.html"}],acceptanceCriteria:["The right user can save a note."]};
    await pg.query("insert into project_specs(id,project_id,version,status,requirements,architecture,approved_at) values($1,$2,1,'approved',$3::jsonb,'{\"techProfile\":\"static-supabase\"}',now())",[specId,projectId,JSON.stringify(requirements)]);
    const addVersion=(id,p,version,f)=>pg.query("insert into project_versions(id,project_id,number,label,files,file_count,size_bytes) values($1,$2,$3,'Fixture',$4::jsonb,$5,$6)",[id,p,version,JSON.stringify(f),Object.keys(f).length,JSON.stringify(f).length]);
    await addVersion(versionId,projectId,1,fixtureFiles);
    await addVersion(badVersion,projectId,2,{...fixtureFiles,"app.js":'console.log("only a mock");'});
    await addVersion(brochureId,staticId,1,{"index.html":fixtureFiles["index.html"].replace(/<script.*?>.*?<\/script>/,"")});
    const [{name,checksum,sql}]=migrationFiles(fixtureFiles);
    for(const [id,environment] of [[devId,"development"],[prodId,"production"]]) {
      await pg.query("insert into databases(id,project_id,environment,name,status,external_ref,api_url,anon_key,verified_at) values($1,$2,$3,'Fixture','active',$4,$5,$6,now())",
        [id,projectId,environment,refs[environment],`https://${refs[environment]}.supabase.co`,key]);
      await pg.query("insert into database_migrations(database_id,name,checksum,sql,status) values($1,$2,$3,$4,'applied')",[id,name,checksum,sql]);
    }
    const {infraRoutes}=await import("../../server/routes/infra.ts");
    const {runJob}=await import("../../server/worker.ts");
    const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("test-user")||"owner"});await next()});
    app.onError((e,c)=>c.json({message:e.message},e.status??500)).route("/",infraRoutes);
    const post=(route,body,user="owner")=>app.request("http://fixture.local"+route,{method:"POST",headers:{"content-type":"application/json","test-user":user},body:JSON.stringify(body)});
    const route=`/projects/${projectId}/deployments`, params={provider:"kikoa",versionId};
    const start=async (body,p=route)=>{
      const r=await post(p,body);
      assert.equal(r.status,202,await r.clone().text());
      const result=(await r.json()).data;
      await runJob(result.jobId);
      return (await pg.query("select * from deployments where id=$1",[result.deployment.id])).rows[0];
    };
    assert.equal((await post(route,{...params,environment:"production"})).status,409);
    assert.equal((await post(route,{...params,environment:"preview"},"outsider")).status,404);
    const bad=await start({provider:"kikoa",versionId:badVersion,environment:"preview"});
    assert.equal(bad.status,"failed");assert.match(bad.error,/backend wiring/i);
    assert.equal(routeRequests.filter(([p])=>p.startsWith("/s/")).length,0);
    const preview=await start({...params,environment:"preview"});
    assert.equal(preview.status,"live");assert.ok(preview.verified_at);
    assert.equal(preview.logs.some(x=>x.startsWith("KIKOA_CHECKED_PREVIEW ")),true);
    const cases=REVIEW_CASES.map(c=>c.id);
    const reviewed={...params,environment:"production",review:{previewId:preview.id,cases}};
    assert.equal((await post(route,{...reviewed,versionId:badVersion})).status,409);
    assert.equal((await post(route,{...reviewed,review:{...reviewed.review,cases:Array(cases.length).fill("write")}})).status,409);
    const waiting=await start(reviewed);
    assert.equal(waiting.status,"awaiting_approval");
    assert.equal(routeRequests.filter(([p])=>p.startsWith("/s/")).length,1);
    const approve=async receipt=>{
      const r=await post(`/approvals/${receipt.approval_id}/decide`,{decision:"approve"});
      assert.equal(r.status,200,await r.clone().text());
      await runJob((await r.json()).data.jobId);
      return (await pg.query("select status,error from deployments where id=$1",[receipt.id])).rows[0];
    };
    await pg.query("update databases set anon_key=$1 where id=$2",["sb_publishable_changedfixture00000000",prodId]);
    const failed=await approve(waiting);
    assert.equal(failed.status,"failed");
    assert.match(failed.error,/production database.*changed/i);
    assert.equal(routeRequests.filter(([p])=>p.startsWith("/s/")).length,1);
    await pg.query("update databases set anon_key=$1 where id=$2",[key,prodId]);
    const good=await start(reviewed);
    assert.equal(good.status,"awaiting_approval");
    assert.equal((await approve(good)).status,"live");
    assert.equal(routeRequests.filter(([p])=>p.startsWith("/s/")).length,2);
    const brochure=await start({provider:"kikoa",versionId:brochureId,environment:"production"},`/projects/${staticId}/deployments`);
    assert.equal(brochure.status,"awaiting_approval");
  } finally { hooks.deregister(); globalThis.fetch=originals.fetch;delete globalThis.localDb;await pg.close(); }
});
