import {readFile,readdir} from "node:fs/promises";
import {registerHooks} from "node:module";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
test("plan, approved build, advice, truncated edit, recovery and stale edits with a simulated model",async()=>{
 const pg=new PGlite(),id=randomUUID(),specId=randomUUID();
 const hooks=registerHooks({load(url,ctx,next){
   if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
   if(url.endsWith("/ai/gateway.ts"))return {format:"module",shortCircuit:true,source:"export const runAi=req=>globalThis.fixture(req),parseJson=JSON.parse"};
   return next(url,ctx);
 }});
 try{
 globalThis.localDb=drizzle({client:pg});
 const migrationRoot = new URL("../../netlify/database/migrations/",import.meta.url);
 for (const entry of (await readdir(migrationRoot,{withFileTypes:true})).filter(e=>e.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
   const migration = new URL(entry.name+"/migration.sql",migrationRoot);
   try { await pg.exec(await readFile(migration,"utf8")); } catch (e) { throw new Error("Could not apply "+entry.name,{cause:e}); }
 }
 await pg.exec(`
 insert into profiles(id,email) values ('alice','owner@example.invalid');
 insert into projects(id,owner_id,name,slug) values('${id}','alice','Booking','booking');

 `);
 const lastInstruction="Usiwahi kumwonyesha mgeni barua pepe za wageni wengine.";
 const longBrief="Nijengee mfumo wa kuhifadhi vyumba. "+("Maelezo ya biashara. ".repeat(350))+lastInstruction;
 assert.ok(longBrief.length>5000);
 await pg.query("insert into project_specs(id,project_id,version,brief) values ($1,$2,1,$3::jsonb)",
   [specId,id,JSON.stringify({idea:longBrief})]);
 const {runPlan,runBuild,runModify}=await import("../../server/engine/orchestrator.ts");
 const {zuriBookingFiles}=await import("../../server/engine/zuri-booking.ts");
 const files=zuriBookingFiles("owner@example.invalid");
 const mockFiles={...files,"booking.js":'document.querySelector("#booking").onsubmit = event => { event.preventDefault(); localStorage.setItem("booking", "saved"); };'};
 let repairs=0;
 const block=([path,content])=>'<<<FILE path="'+path+'">>>\n'+content+'\n<<<END FILE>>>';
 const job=async(kind,mode)=>{
   const j={kind,projectId:id,userId:"alice",id:randomUUID(),input:{specId,mode,message:"Badilisha jina"}};
   await pg.query("insert into job_runs(id,user_id,project_id,kind,status) values($1,'alice',$2,$3,'running')",[j.id,id,kind]);
   try{return await ({plan:runPlan,build:runBuild,modify:runModify}[kind])(j)}
   finally{await pg.query("update job_runs set status='succeeded' where id=$1",[j.id])}
 };
 const read=async()=>Object.fromEntries((await pg.query("select path,content from project_files")).rows.map(r=>[r.path,r.content]));
 const versions=async()=>(await pg.query("select * from project_versions order by number")).rows;
 globalThis.fixture=async({route,prompt})=>{
 if (route==="codegen") {assert.match(prompt,/Staff signs in and reviews a persisted request/);assert.match(prompt,/backend-enforced permissions/);assert.ok(prompt.includes(lastInstruction));}
 if (route==="debug") {repairs++;assert.ok(prompt.includes(lastInstruction));assert.match(prompt,/Approved workflow has backend wiring/);}
 return {text:{
   requirements:JSON.stringify({summary:"Booking",auth:{required:true},data:{persistenceRequired:true},acceptanceCriteria:["Guest submits a request and gets a reference.","Staff signs in and reviews a persisted request."],pages:[{name:"Booking",path:"index.html"}],database:{required:true}}),
   architecture:JSON.stringify({techProfile:"static-supabase",database:{required:true,tables:[{name:"zuri_booking_requests",columns:["request_id","arrival","departure"],policies:["Staff can read approved records; guests may only call RPC"]}]},
     authStrategy:"Supabase Auth with authorized reception staff",
     workflow:{action:"Request a room",page:"index.html",operation:{kind:"rpc",name:"zuri_request_booking",source:"supabase/migrations/0001_zuri_booking_requests.sql",input:"Arrival and departure dates",success:"Durable request UUID"},table:"zuri_booking_requests",access:"Guest can submit; only staff can review",verification:"Reload the staff screen and find the request."},tasks:[{title:"Booking",files:Object.keys(files)}]}),
   codegen:Object.entries(mockFiles).map(block).join("\n"),
   debug:block(["booking.js",files["booking.js"]]),
   review:"Jibu"
 }[route]};};
 const goodFixture=globalThis.fixture;
 let malformedArchitecture=0;
 globalThis.fixture=async req=>{
   if(req.route!=="architecture")return goodFixture(req);
   malformedArchitecture++;
   assert.equal(req.cacheable,malformedArchitecture===1);
   return {text:JSON.stringify({techProfile:"static-supabase",tasks:[]})};
 };
 await assert.rejects(job("plan"),/valid architecture plan.*No build was started/);
 assert.equal(malformedArchitecture,2);
 const [failedPlan]=(await pg.query("select requirements,architecture from project_specs where id=$1",[specId])).rows;
 assert.equal(failedPlan.requirements,null,"do not publish a half-complete plan");
 assert.equal(failedPlan.architecture,null);
 assert.equal((await pg.query("select status from projects where id=$1",[id])).rows[0].status,"planning");
 assert.equal((await pg.query("select count(*)::int n from messages where project_id=$1",[id])).rows[0].n,0);
 let malformedRequirements=0;
 globalThis.fixture=async req=>{
   if(req.route==="requirements" && !malformedRequirements++){
     assert.equal(req.cacheable,true);
     return {text:'{"summary": "booking", "auth":{"required":"true"}}'};
   }
   if(req.route==="requirements")assert.equal(req.cacheable,false);
   return goodFixture(req);
 };
 await job("plan");
 assert.equal(malformedRequirements,2);
 await assert.rejects(job("build"),/approved/);
 await pg.exec("update project_specs set status='approved'");
 const build=await job("build");
 assert.ok(build.ok,build.error+JSON.stringify((await pg.query("select result from tasks")).rows));
 assert.equal(repairs,1,"the existing debug loop must repair the mock before it is ready to review");
 const runs=(await pg.query("select checks from test_runs order by created_at")).rows;
 assert.deepEqual(runs.map(r=>r.checks.find(c=>c.id==="backend_wiring").status),["failed","passed"]);
 assert.match(build.tests,/Browser workflows not tested/);
 assert.equal((await pg.query("select checks from test_runs order by created_at desc limit 1")).rows[0].checks.find(c=>c.id==="backend_wiring").status,"passed");
 const before=await read();
 for(const path of Object.keys(files))assert.equal(before[path].trim(),files[path].trim());
 for(const mode of ["ask","plan"])assert.ok((await job("modify",mode)).ok);
 assert.deepEqual(await read(),before);
 let calls=0;
 globalThis.fixture=async()=>{calls++;return {text:'<<<FILE path="index.html">>>\npartial'}};
 await assert.rejects(job("modify","edit"),/token limit/);
 assert.equal(calls,2);
 assert.equal((await versions()).length,1);
 assert.deepEqual(await read(),before);
 const edit=block(["index.html",before["index.html"].replace("<title>","<title>Karibu ")]);
 globalThis.fixture=async()=>({text:edit+'\n<<<PATCH path="booking.js">>><<<END PATCH>>>'});
 await assert.rejects(job("modify","edit"),/Malformed file/);
 assert.deepEqual(await read(),before);
 globalThis.fixture=async()=>({text:edit});
 const result=await job("modify","edit");
 assert.ok(result.ok,result.error);
 assert.match((await read())["index.html"],/<title>Karibu /);
 const history=await versions();
 assert.equal(history[1].label,"Before AI edit");
 assert.deepEqual(history[1].files,before);
 const {restoreCheckpoint}=await import("../../server/engine/files.ts");
 const {asSystem}=await import("../../server/db.ts");
 await asSystem(tx=>restoreCheckpoint(tx,id,history[1].id));
 assert.deepEqual(await read(),before);
 globalThis.fixture=async()=>{
   await pg.exec("update project_files set content='newer' where path='index.html'");
   return {text:edit};
 };
 await assert.rejects(job("modify","edit"),/Files changed/);
 assert.equal((await read())["index.html"],"newer");
 assert.equal((await versions()).length,4);

 // First-build pre-authorization and a sufficient ceiling are not answers to the plan.
 const decisionProject=randomUUID(), decisionSpec=randomUUID(), decisionJob=randomUUID();
 await pg.query("insert into projects(id,owner_id,name,slug) values($1,'alice','Decision project','decision-project')",[decisionProject]);
 await pg.query("insert into project_specs(id,project_id,version,brief) values ($1,$2,1,$3::jsonb)",
   [decisionSpec,decisionProject,JSON.stringify({idea:"Build a single page for a community event.",entryMaxCoins:50})]);
 await pg.query("insert into job_runs(id,user_id,project_id,kind,status,input) values($1,'alice',$2,'plan','queued',$3::jsonb)",
   [decisionJob,decisionProject,JSON.stringify({specId:decisionSpec,entryOrigin:"http://localhost",planPrice:1})]);
 await pg.exec("insert into coin_accounts(user_id,balance) values('alice',50) on conflict(user_id) do update set balance=50");
 globalThis.fixture=async ({route})=>{
   if(route==="requirements")return {text:JSON.stringify({
     summary:"Event website",pages:[{name:"Event",path:"index.html"}],auth:{required:false},data:{persistenceRequired:false},
     acceptanceCriteria:["The home page explains the event."],clarifications:[
       {question:"Which language?",options:["Kiswahili","English"],defaultAssumption:"Kiswahili",answer:"English"},
       {question:"Which event audience?",options:["Adults","Families"],defaultAssumption:"Adults",answer:"Families"},
     ],
   })};
   assert.equal(route,"architecture","No code generation should start");
   return {text:JSON.stringify({techProfile:"static-web",tasks:[{title:"Event website",files:["index.html"]}]})};
 };
 const {runJob}=await import("../../server/worker.ts");
 const fetchStub=globalThis.fetch;
 let workerDispatches=0;
 try {
   globalThis.fetch=async()=>{workerDispatches++;throw Error("Unexpected external network call in worker fixture");};
   await runJob(decisionJob);
 } finally { globalThis.fetch=fetchStub; }
 const [decisionPlan]=(await pg.query("select status,requirements from project_specs where id=$1",[decisionSpec])).rows;
 assert.equal(decisionPlan.status,"draft");
 assert.deepEqual(decisionPlan.requirements.clarifications.map(v=>v.answer),[undefined,undefined]);
 const decisionJobs=(await pg.query("select kind,status,events from job_runs where project_id=$1",[decisionProject])).rows;
 assert.equal(decisionJobs.length,1);
 assert.equal(decisionJobs[0].kind,"plan");
 assert.equal(decisionJobs[0].status,"succeeded");
 assert.ok(decisionJobs[0].events.some(e=>e.type==="review"&&/questions/.test(e.message)));
 assert.equal(workerDispatches,0);
 assert.equal((await pg.query("select balance from coin_accounts where user_id='alice'")).rows[0].balance,50);
 }finally{hooks.deregister();delete globalThis.localDb;delete globalThis.fixture;await pg.close()}
});
