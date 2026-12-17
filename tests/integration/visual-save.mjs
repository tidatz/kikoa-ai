import {readFile,readdir} from "node:fs/promises";
import {registerHooks} from "node:module";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {Hono} from "hono";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
test("visual save and restore with repository migrations and tenant role checks",async()=>{
 const pg=new PGlite(),id=randomUUID(),org=randomUUID(),src="<h1>Original</h1>";
 const sha=s=>createHash("sha256").update(s).digest("hex");
 const hooks=registerHooks({load(url,ctx,next){
   if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
   if(url.endsWith("/server/crypto.ts")) {
     const r=next(url,ctx);return {...r,source:String(r.source).replace("if (cachedKey) return cachedKey;","return Buffer.alloc(32,31);")};
   }
   return next(url,ctx);
 }});
 const originalFetch=globalThis.fetch;
 const calls=[];
 try{
 globalThis.fetch=async url=>{calls.push(String(url));assert.equal(String(url),"http://localhost/.netlify/functions/worker");return new Response(null,{status:202});};
 globalThis.localDb=drizzle({client:pg});
 const migrationRoot = new URL("../../netlify/database/migrations/",import.meta.url);
 for (const entry of (await readdir(migrationRoot,{withFileTypes:true})).filter(e=>e.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
   const migration = new URL(entry.name+"/migration.sql",migrationRoot);
   try { await pg.exec(await readFile(migration,"utf8")); } catch (e) { throw new Error("Could not apply "+entry.name,{cause:e}); }
 }
 await pg.exec(`
 insert into profiles(id,email) values ('alice','owner@example.invalid'),('bob','outsider@example.invalid'),('dev','developer@example.invalid'),('viewer','viewer@example.invalid');
 insert into organizations(id,name,owner_id) values ('${org}','Fixture organization','alice');
 insert into organization_members(org_id,user_id,role) values ('${org}','dev','developer'),('${org}','viewer','viewer');
 insert into projects(id,owner_id,org_id,name,slug) values('${id}','alice','${org}','Fixture project','fixture-project');
 insert into project_files(project_id,path,content,sha,size_bytes) values('${id}','index.html','${src}','${sha(src)}',${Buffer.byteLength(src)});
 `);
 const {asUser}=await import("../../server/db.ts");
 const {sql}=await import("drizzle-orm");
 for (const [user,visible] of [["alice",1],["dev",1],["viewer",1],["bob",0]]) {
   const [row] = await asUser(user,async tx => (await tx.execute(sql`select current_user as role, count(*)::int as visible from project_files where project_id=${id}`)).rows);
   assert.equal(row.role,"kikoa_tenant_v1");
   assert.equal(row.visible,visible,`unexpected project-file visibility for ${user}`);
 }
 const {projectRoutes}=await import("../../server/routes/projects.ts");
 const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("x-test")});await next()}).route("/api",projectRoutes);
 app.onError((e,c)=>{if(!e.status)console.log(e.message,e.cause?.message);return c.json({error:e.message},e.status||500)});
 const request=(suffix,body,user="alice",method="PUT")=>app.request("http://localhost/api/projects/"+id+suffix,{method,body:JSON.stringify(body),headers:{"Content-Type":"application/json","x-test":user}});
 await pg.query("update projects set settings=$1",[JSON.stringify({starter:{id:"soko"}})]);
 const get= user=>app.request("http://localhost/api/projects/"+id+"/files/content?path=index.html",{headers:{"x-test":user}});
 for (const user of ["alice","dev","viewer"]) assert.equal((await get(user)).status,200,user);
 assert.equal((await get("bob")).status,404);
 const pin=(text,user="alice")=>request("/instructions",{text,previous:""},user,"PATCH");
 assert.equal((await pin("new","bob")).status,404);
 assert.equal((await pin("Use TZS")).status,200);
 assert.equal((await pin("stale")).status,409);
 assert.deepEqual((await pg.query("select settings from projects")).rows[0].settings,{starter:{id:"soko"},instructions:"Use TZS"});
 const spec=randomUUID();
 await pg.query("insert into project_specs(id,project_id,version,requirements,architecture,status) values($1,$2,1,$3,'{}','draft')",[spec,id,JSON.stringify({clarifications:[{question:"Language?",defaultAssumption:"English",options:["English","Kiswahili"]},{question:"Who can view bookings?",defaultAssumption:"Authorized staff only", options:["Authorized staff only","Guest sees their own booking"]}]})]);
 const approve="/specs/"+spec+"/approve";
 assert.equal((await request(approve,{answers:[]},"alice","POST")).status,400);
 assert.equal((await request(approve,{},"alice","POST")).status,400);
 assert.equal((await request(approve,{answers:["English",""]},"alice","POST")).status,400);
 assert.equal((await request(approve,{answers:["English","Authorized staff only"]},"alice","POST")).status,200);
 assert.deepEqual((await pg.query("select requirements from project_specs where id=$1",[spec])).rows[0].requirements.clarifications.map(c=>c.answer),["English","Authorized staff only"]);
 await pg.query("update project_specs set status='draft',requirements=requirements #- '{clarifications,0,answer}' #- '{clarifications,1,answer}' where id=$1",[spec]);
 assert.equal((await request(approve,{answers:["Kiswahili","Authorized staff only"]},"alice","POST")).status,409);
 assert.equal((await request("/build",{},"alice","POST")).status,400);
 assert.equal((await pg.query("select count(*)::int n from job_runs")).rows[0].n,0);
 await pg.exec("insert into coin_accounts(user_id,balance) values('alice',4) on conflict(user_id) do update set balance=4");
 const replanning=async (maxCoins, key="same-confirmation", answers=["Kiswahili","Authorized staff only"])=>app.request("http://localhost/api/projects/"+id+"/specs/"+spec+"/replan",{
   method:"POST",body:JSON.stringify({answers,maxCoins}),headers:{"content-type":"application/json","x-test":"alice","idempotency-key":key}
 });
 assert.equal((await replanning(0)).status,409);
 assert.equal((await replanning(1,"incomplete",["Kiswahili",""])).status,400);
 assert.equal(calls.length,0);
 const response=await replanning(1);
 assert.equal(response.status,202,await response.clone().text());
 const job=(await response.json()).data;
 assert.equal((await replanning(1)).status,200);
 assert.equal(calls.length,1);
 const plans=(await pg.query("select id,brief,status from project_specs order by version")).rows;
 assert.deepEqual(plans.map(p=>p.status),["superseded","draft"]);
 assert.equal(plans[1].id,job.specId);
 assert.deepEqual(plans[1].brief.confirmedClarifications,[{question:"Language?",answer:"Kiswahili"},{question:"Who can view bookings?",answer:"Authorized staff only"}]);
 assert.deepEqual((await pg.query("select kind,coins_reserved from job_runs")).rows,[{kind:"plan",coins_reserved:1}]);
 assert.equal((await pg.query("select balance from coin_accounts where user_id='alice'")).rows[0].balance,3);
 assert.equal((await request("/build",{},"alice","POST")).status,400);
 await pg.exec("update job_runs set status='succeeded'");
 const edit={path:"index.html",content:"<h1>New</h1>",expectedSha:sha(src)};
 assert.equal((await request("/files",edit,"bob")).status,404);
 assert.equal((await request("/files",edit,"viewer")).status,403);
 await pg.exec(`insert into job_runs(project_id,user_id,kind,status)values('${id}','alice','build','running')`);
 assert.equal((await request("/files",edit)).status,409);
 await pg.exec("delete from job_runs");
 const ok=await request("/files",edit,"dev");
 assert.equal(ok.status,200,await ok.text());
 assert.equal((await request("/files",edit)).status,409);
 const rows=(await pg.query("select * from project_versions order by number")).rows;
 assert.deepEqual(rows.map(r=>r.files["index.html"]),[src,edit.content]);
 assert.equal((await request("/versions/"+rows[0].id+"/restore",{},"viewer","POST")).status,403);
 const restored=await request("/versions/"+rows[0].id+"/restore",{},"alice","POST");
 assert.equal(restored.status,200,await restored.text());
 assert.equal((await pg.query("select content from project_files")).rows[0].content,src);
 }finally{hooks.deregister();globalThis.fetch=originalFetch;delete globalThis.localDb;await pg.close()}
});
