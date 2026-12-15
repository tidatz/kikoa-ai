import {PGlite} from "@electric-sql/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {recordsSql,recordsBlueprint} from "../../server/engine/templates/records.ts";
import {workflows} from "../../src/lib/workflows.ts";
import {zuriBookingFiles,ZURI_MIGRATION} from "../../server/engine/zuri-booking.ts";
import {runStaticChecks} from "../../server/engine/qa.ts";
import {templateBootstrapCodes,templateExportFiles} from "../../server/engine/template-export.ts";

test("private workflows isolate users and enforce amount and stage limits",async t=>{
 const db=await setup(t);
 await db.exec(recordsSql+recordsSql);
 await db.exec("set role authenticated;set test.uid='"+a+"';insert into public.kikoa_private_records(flow,title,detail) values('flow-expense-log','Tea','1200')");
 await assert.rejects(db.exec("update public.kikoa_private_records set stage=8"));
 await assert.rejects(db.exec("insert into public.kikoa_private_records(flow,title,detail) values('flow-expense-log','Tea','abc')"));
 await db.exec("update public.kikoa_private_records set stage=1;set test.uid='"+b+"'");
 assert.equal((await db.query("select * from public.kikoa_private_records")).rows.length,0);
 assert.equal((await db.query("update public.kikoa_private_records set stage=2 returning id")).rows.length,0);
 await db.exec("reset role;set role anon");
 await assert.rejects(db.exec("select * from public.kikoa_private_records"));
 for(const w of workflows){
   const full=recordsBlueprint(w,["database"]);
   assert.deepEqual(runStaticChecks(full.files,{profile:full.techProfile}).filter(c=>c.status==="failed"),[]);
 }
});
const a=randomUUID(),b=randomUUID();
async function setup(t){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role authenticated;create role anon;create schema auth;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 insert into auth.users values('${a}','owner@example.test',now()),('${b}','guest@example.test',now());
 create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.uid')::uuid $$;
 grant usage on schema auth to authenticated;`);
 return db;
}
test("Zuri owner-only setup, isolation, stale writes, overlapping stays and cancellation",async t=>{
 const db=await setup(t);
 const files=zuriBookingFiles("owner@example.test");
 const [code]=templateBootstrapCodes(files);
 assert.ok(code);
 assert.ok(!JSON.stringify(templateExportFiles(files)).includes(code));
 assert.deepEqual(runStaticChecks(files,{profile:"static-supabase"}).filter(c=>c.status==="failed"),[]);
 await db.exec(files[ZURI_MIGRATION]);
 const id=randomUUID(),other=randomUUID();
 await db.exec(`insert into public.zuri_booking_requests(request_id,arrival,departure,guests,room,contact) values
 ('${id}','2030-03-01','2030-03-04',2,'garden','guest@example.test'),('${other}','2030-03-02','2030-03-05',1,'garden','other@example.test');
 set role anon;`);
 await assert.rejects(db.exec("select * from public.zuri_desk()"));
 await db.exec("reset role;set role authenticated;set test.uid='"+b+"'");
 await assert.rejects(db.query("select public.kikoa_claim_owner($1)",[code]));
 await assert.rejects(db.exec("select * from public.zuri_desk()"));
 await db.exec("set test.uid='"+a+"'");
 await assert.rejects(db.exec("select public.kikoa_claim_owner('wrong')"));
 await db.query("select public.kikoa_claim_owner($1)",[code]);
 assert.equal((await db.query("select * from public.zuri_desk()")).rows.length,2);
 const decide=(key,prior,next)=>db.query("select public.zuri_decide($1,$2,$3)",[key,prior,next]);
 await decide(id,"pending","confirmed");
 await assert.rejects(decide(id,"pending","declined"),/Refresh/);
 await assert.rejects(decide(other,"pending","confirmed"),/already confirmed/);
 await decide(id,"confirmed","cancelled");
 await decide(other,"pending","confirmed");
 await db.exec("set test.uid='"+b+"'");
 await assert.rejects(decide(other,"confirmed","cancelled"),/Staff only/);
});
