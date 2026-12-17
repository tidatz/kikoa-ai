import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { backendReasons } from "../../src/lib/backend-permission.ts";
import { inspectDevelopmentTarget } from "../../server/infra/guided-database.ts";

const ref = "abcdefghijklmnopqrst", nextRef = "zyxwvutsrqponmlkjihg";
const publicKey = "sb_publishable_test00000000000000000";
const secret = "sb_secret_private000000000000000000000";

test("the structured plan, not message text, requests only relevant backend access", () => {
  assert.deepEqual(backendReasons({status:"draft", architecture:{techProfile:"static-web"}, requirements:{summary:"please connect admin",auth:{required:"true"}}}), []);
  assert.deepEqual(backendReasons({status:"draft", architecture:{techProfile:"static-supabase"}, requirements:{auth:{required:true},data:{persistenceRequired:true},payments:{required:true}}}), ["records","accounts","payments"]);
  assert.deepEqual(backendReasons({status:"superseded", architecture:{techProfile:"static-supabase"}}), []);
});

test("wrong resource, private key and failed DB probe all fail closed", async () => {
  let reads = 0;
  const deps = {confirmTarget: async () => ({id:ref}), readKeys:async()=>{reads++;return[{name:"anon",api_key:secret}]}, probe:async()=>[{ok:1}]};
  await assert.rejects(inspectDevelopmentTarget(ref, {...deps, confirmTarget:async()=>({id:nextRef})}), /different project/);
  assert.equal(reads,0);
  await assert.rejects(inspectDevelopmentTarget(ref, deps), /browser-safe/);
  await assert.rejects(inspectDevelopmentTarget(ref,{...deps,readKeys:async()=>[{type:"publishable",api_key:publicKey}],probe:async()=>[{ok:0}]}),/probe/);
});

test("HTTP permission attaches and resumes an existing development database only after explicit eligible owner approval", async () => {
  const pg = new PGlite(), projectId = randomUUID(), specId = randomUUID(), other = randomUUID();
  const hooks = registerHooks({load(url, ctx, next) {
    if (url.endsWith("/db/index.ts")) return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
    if (url.endsWith("/infra/integrations.ts")) {
      const result=next(url,ctx);
      return {...result,source:String(result.source).replace(/export const userSecret = .*;/, 'export const userSecret = globalThis.fixtureSecret;')};
    }
    return next(url,ctx);
  }});
  const originals = {fetch:globalThis.fetch};
  const outbound=[];
  let healthy=false;
  try {
    globalThis.localDb=drizzle({client:pg});
    globalThis.fixtureSecret=async()=>({secret:{token:"synthetic"},config:{}});
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input==="string" ? input : input.href);
      assert.equal(url.origin,"https://api.supabase.com");
      outbound.push({path:url.pathname,method:init?.method??"GET",body:init?.body});
      const target=url.pathname.split("/")[3];
      if (url.pathname.endsWith("/api-keys")) {
        assert.equal(url.searchParams.get("reveal"),"false");
        return Response.json([{type:"secret",api_key:secret},{type:"publishable",api_key:publicKey}]);
      }
      if (url.pathname.endsWith("/database/query")) {
        assert.deepEqual(JSON.parse(init.body),{query:"select 1 as ok",read_only:true});
        return Response.json([{ok:healthy?1:0}]);
      }
      return Response.json({ref:target,name:"Synthetic development"});
    };
    const root=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const d of (await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
      await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
    }
    await pg.query("insert into profiles(id,email) values ('owner','owner@example.invalid'),('other','other@example.invalid')");
    await pg.query("insert into projects(id,owner_id,name,slug) values ($1,'owner','Booking','booking'),($2,'other','Another','another')",[projectId,other]);
    await pg.query("insert into project_specs(id,project_id,version,brief,architecture,requirements) values ($1,$2,1,'{}','{\"techProfile\":\"static-supabase\"}','{\"auth\":{\"required\":true}}')",[specId,projectId]);
    const {infraRoutes}=await import("../../server/routes/infra.ts");
    const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("test-user")||"owner"});await next()});
    app.onError((e,c)=>c.json({message:e.message},e.status??500)).route("/",infraRoutes);
    const base={specId,projectRef:ref,grant:"attach-existing-development"};
    const post=(actor,body)=>app.request(`/projects/${projectId}/backend-permission`,{method:"POST",headers:{"content-type":"application/json","test-user":actor},body:JSON.stringify(body)});
    assert.equal((await post("other",base)).status,404);
    assert.equal((await post("owner",base)).status,402);
    await pg.exec("insert into subscriptions(user_id,plan_id,status,current_period_end) values ('owner','starter','active',now()+interval '1 day')");
    assert.equal((await post("owner",{...base,environment:"production"})).status,400);
    assert.equal((await post("owner",{...base,specId:randomUUID()})).status,409);
    assert.equal(outbound.length,0);
    assert.equal((await post("owner",base)).status,400);
    assert.equal((await pg.query("select * from databases")).rows.length,0);
    healthy=true;
    await pg.query("insert into databases(project_id,environment,status,name,external_ref) values ($1,'development','failed','Old unverified',$2)",[projectId,nextRef]);
    let result=await post("owner",base);
    assert.equal(result.status,200,await result.clone().text());
    const response=await result.json();
    assert.equal(JSON.stringify(response).includes(publicKey),false);
    assert.equal(JSON.stringify(response).includes(secret),false);
    assert.equal(response.data.connectionVerified,true);
    assert.equal((await post("owner",base)).status,200);
    assert.equal((await post("owner",{...base,projectRef:nextRef})).status,409);
    const {rows}=await pg.query("select status,environment,anon_key,secrets_enc,external_ref from databases");
    assert.deepEqual(rows,[{status:"active",environment:"development",anon_key:publicKey,secrets_enc:null,external_ref:ref}]);
    assert.deepEqual((await pg.query("select kind,status,payload->>'projectRef' as ref from approvals")).rows,[{kind:"backend_connection",status:"consumed",ref}]);
    assert.equal((await pg.query("select * from job_runs")).rows.length,0);
  } finally {hooks.deregister(); globalThis.fetch=originals.fetch; delete globalThis.localDb; delete globalThis.fixtureSecret; await pg.close();}
});
