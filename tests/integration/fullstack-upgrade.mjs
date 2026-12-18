import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { backendReasons } from "../../src/lib/backend-permission.ts";

test("existing static Zuri app: chat produces an approval-gated full-stack plan without touching its files or provider",async()=>{
  const pg = new PGlite(), projectId = randomUUID(), original = randomUUID();
  const hooks = registerHooks({load(url,ctx,next) {
    if(url.endsWith("/db/index.ts")) return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
    if(url.endsWith("/ai/gateway.ts")) return {format:"module",shortCircuit:true,source:"export const runAi=req=>globalThis.upgradeModel(req),parseJson=JSON.parse"};
    const r=next(url,ctx);
    if(url.endsWith("/server/crypto.ts")) return {...r,source:String(r.source).replace(/  const store = getStore\([\s\S]*?return \(cachedKey = Buffer.from\(hex, "hex"\)\);/, '  return Buffer.alloc(32, 5);')};
    return r;
  }});
  const fetch=globalThis.fetch;
  try {
    globalThis.localDb=drizzle({client:pg});
    const root=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const d of (await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name)))
      await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
    await pg.exec("insert into profiles(id,email) values ('owner','owner@example.invalid'),('outsider','outsider@example.invalid'); insert into coin_accounts(user_id,balance) values('owner',30)");
    await pg.query("insert into projects(id,owner_id,name,slug,tech_profile,status) values($1,'owner','Zuri Stays','zuri-stays-fixture','static-web','ready_for_review')",[projectId]);
    await pg.query("insert into project_specs(id,project_id,version,status,brief,architecture) values($1,$2,1,'approved',$3,$4)",
      [original,projectId,{idea:"Frontend only, preserve the Zuri brand and Garden Room TSh 190,000."},{techProfile:"static-web",database:{required:false}}]);
    await pg.query("insert into project_files(project_id,path,content,sha,size_bytes) values($1,'index.html','<h1>Zuri Stays</h1>','hash',19)",[projectId]);
    const {projectRoutes}=await import("../../server/routes/projects.ts");
    const {runJob}=await import("../../server/worker.ts");
    const {getSetting}=await import("../../server/settings.ts");
    let dispatches=0;
    globalThis.fetch=async(input)=>{
      assert.equal(new URL(input).href,"http://localhost/.netlify/functions/worker");
      dispatches++;
      return new Response("",{status:202});
    };
    const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("test-user")||"owner"});await next()});
    app.onError((e,c)=>c.json({message:e.message},e.status??500)).route("/",projectRoutes);
    const url="/projects/"+projectId;
    const post=(path,payload,user="owner",key=randomUUID())=>app.request(url+path,{method:"POST",headers:{"content-type":"application/json","test-user":user,"idempotency-key":key},body:JSON.stringify(payload)});
    const cost=(await getSetting("ai.pricing")).plan;
    const prices=()=>pg.query("select balance from coin_accounts where user_id='owner'").then(r=>r.rows[0].balance);
    const payload={content:"Unganisha database ya Zuri Stays ihifadhi bookings. Ongeza login ya staff, usichapishe production.",mode:"auto",expectedAction:"system-plan",maxCoins:cost};
    assert.equal((await post("/messages",payload,"outsider")).status,404);
    assert.equal((await post("/messages",{...payload,expectedAction:"edit"})).status,409);
    assert.equal((await post("/messages",{...payload,maxCoins:undefined})).status,409);
    assert.equal(await prices(),30);
    let req=await post("/messages",payload,"owner","same-retry");
    assert.equal(req.status,202,await req.clone().text());
    const jobId=(await req.json()).data.jobId;
    req=await post("/messages",payload,"owner","same-retry");
    assert.equal((await req.json()).data.jobId,jobId);
    assert.equal(await prices(),30-cost);
    let architectureCalls=0;
    const checks=["Guest booking is stored and returned to reception.","Staff sign-in uses real roles."];
    const {zuriBookingFiles}=await import("../../server/engine/zuri-booking.ts");
    const files=zuriBookingFiles("owner@example.invalid");
    globalThis.upgradeModel=async({route,prompt,system})=>{
      if(route==="requirements") {
        assert.match(prompt,/Garden Room TSh 190,000/);
        assert.match(prompt,/usichapishe production/);
        return {text:JSON.stringify({summary:"Zuri",pages:[{name:"Zuri",path:"index.html"}],auth:{required:false},data:{persistenceRequired:false},acceptanceCriteria:checks,
          clarifications:[{question:"Thibitisha nani?",options:["Mapokezi","Msimamizi"],defaultAssumption:"Mapokezi"},{question:"Malipo sasa?",options:["Hapana","Baadaye"],defaultAssumption:"Hapana"}]})};
      }
      assert.equal(route,"architecture","no code runs before consent");
      assert.match(prompt,/"persistenceRequired":true/);
      assert.match(prompt,/"auth":\{"required":true/);
      if(++architectureCalls===1)return {text:JSON.stringify({techProfile:"static-web",tasks:[{title:"Only a visual mockup",files:["index.html"]}]})};
      assert.match(system,/do not substitute static-web/);
      return {text:JSON.stringify({techProfile:"static-supabase",database:{required:true,tables:[{name:"zuri_booking_requests",columns:["request_id","arrival","departure"],policies:["Staff can read approved records; guests may only call RPC"]}]},
     authStrategy:"Supabase Auth with authorized reception staff",
     workflow:{action:"Request a room",page:"index.html",operation:{kind:"rpc",name:"zuri_request_booking",source:"supabase/migrations/0001_zuri_booking_requests.sql",input:"Arrival and departure dates",success:"Durable request UUID"},table:"zuri_booking_requests",access:"Guest can submit; only staff can review",verification:"Reload the staff screen and find the request."},tasks:[{role:"database",title:"Wire real Zuri bookings and staff workflow",files:Object.keys(files)}]})};
    };
    await runJob(jobId);
    assert.equal(architectureCalls,2);
    const {rows:specs}=await pg.query("select * from project_specs order by version");
    assert.equal(specs[0].status,"approved");
    assert.equal(specs[1].status,"draft");
    assert.equal(specs[1].architecture.techProfile,"static-supabase");
    assert.deepEqual(backendReasons(specs[1]),["records","accounts"]);
    assert.equal((await pg.query("select tech_profile from projects")).rows[0].tech_profile,"static-web");
    assert.equal((await pg.query("select content from project_files")).rows[0].content,"<h1>Zuri Stays</h1>");
    assert.equal((await pg.query("select count(*)::int n from databases")).rows[0].n,0);
    assert.equal((await pg.query("select count(*)::int n from deployments")).rows[0].n,0);
    assert.equal((await post("/build",{})).status,400);
    assert.equal((await post("/specs/"+specs[1].id+"/approve",{answers:["Mapokezi",""]})).status,400);
    assert.equal((await post("/messages",{content:"Badilisha rangi",mode:"edit"})).status,409);
    assert.equal(await prices(),30-cost);
    assert.equal(dispatches,1);

    req=await post("/specs/"+specs[1].id+"/approve",{answers:["Mapokezi","Hapana"]});
    assert.equal(req.status,200,await req.clone().text());
    assert.equal((await pg.query("select tech_profile from projects")).rows[0].tech_profile,"static-web");
    req=await post("/build",{});
    assert.equal(req.status,202,await req.clone().text());
    const buildId=(await req.json()).data.jobId;
    globalThis.upgradeModel=async({route,prompt})=>{
      assert.equal(route,"codegen");
      assert.match(prompt,/Profile: static-supabase/);
      assert.match(prompt,/usichapishe production/);
      const text=Object.entries(files).map(([path,content])=>'<<<FILE path="'+path+'">>>\n'+content+'\n<<<END FILE>>>').join("\n");
      return {text};
    };
    await runJob(buildId);
    const [build]=(await pg.query("select status,output from job_runs where id=$1",[buildId])).rows;
    assert.equal(build.status,"succeeded",JSON.stringify(build.output));
    assert.match(build.output.tests,/Browser workflows not tested/);
    assert.equal((await pg.query("select tech_profile from projects")).rows[0].tech_profile,"static-supabase");
    const [baseline]=(await pg.query("select files from project_versions where label='Before full-stack upgrade'")).rows;
    assert.deepEqual(baseline.files,{"index.html":"<h1>Zuri Stays</h1>"});
    assert.equal((await pg.query("select count(*)::int n from deployments")).rows[0].n,0);
    assert.equal((await pg.query("select count(*)::int n from databases")).rows[0].n,0);
    assert.equal(dispatches,2);
  } finally {globalThis.fetch=fetch;delete globalThis.localDb;delete globalThis.upgradeModel;hooks.deregister();await pg.close();}
});
