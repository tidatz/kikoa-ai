import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { sokoFiles, SOKO_MIGRATION } from "../server/engine/templates/soko-template.ts";
import { relayFiles, RELAY_MIGRATION } from "../server/engine/templates/relay-template.ts";

const configured = process.env.ZURI_TEST_DATABASE_URL;
const ownerEmail = "owner@example.invalid";
const errorCode = (code: string) => (error: any) => { assert.equal(error.code, code, error.message); return true; };

async function fixture(migration: string) {
  const url = new URL(configured!);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Remote databases are forbidden");
  assert.match(url.pathname, /^\/zuri_(regression|test_[a-z0-9_]+)$/);
  assert.equal(url.search, ""); assert.equal(url.hash, "");
  const require = createRequire(process.env.ZURI_TEST_TOOLS_DIR ? path.join(process.env.ZURI_TEST_TOOLS_DIR,"package.json") : new URL("./fixtures/zuri-tools/package.json",import.meta.url));
  const {Client} = require("pg"), admin = new Client({connectionString:url.href});
  await admin.connect();
  const databaseName = "zuri_test_" + randomUUID().replaceAll("-", "");
  await admin.query(`create database ${databaseName}`);
  url.pathname = "/"+databaseName;
  const db = new Client({connectionString:url.href}); await db.connect();
  const createdRoles: string[] = [];
  for (const role of ["anon","authenticated"]) {
    const exists = (await admin.query("select rolsuper,rolbypassrls from pg_roles where rolname=$1",[role])).rows[0];
    if (!exists) {await admin.query(`create role ${role} nologin nosuperuser nobypassrls noinherit`);createdRoles.push(role);}
    else {assert.equal(exists.rolsuper,false);assert.equal(exists.rolbypassrls,false);}
  }
  await db.query(`create schema auth; create table auth.users(id uuid primary key,email text not null,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    alter default privileges in schema public grant all on tables to anon,authenticated;
    alter default privileges in schema public grant execute on functions to anon,authenticated;`);
  await db.query(migration);
  const owner = randomUUID(), outsider = randomUUID(), unconfirmed = randomUUID();
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,'visitor@example.invalid',now()),($4,'unconfirmed@example.invalid',null)",[owner,ownerEmail,outsider,unconfirmed]);
  await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner'),($2,'member')",[owner,unconfirmed]);
  async function as(role: string, uid: string|null, sql: string, args: any[] = []) {
    assert.ok(["anon","authenticated"].includes(role));
    const client = new Client({connectionString:url.href,statement_timeout:10_000});
    try { await client.connect(); await client.query("select set_config('request.jwt.claim.sub',$1,false)",[uid??""]);
      await client.query(`set role ${role}`); return await client.query(sql,args);
    } finally {await client.end();}
  }
  async function close() {await db.end();await admin.query(`drop database ${databaseName} with (force)`);for(const role of createdRoles)await admin.query(`drop role ${role}`);await admin.end();}
  return {db,as,owner,outsider,unconfirmed,close};
}

test("Soko real PostgreSQL catalogue, order snapshots and staff permissions", {skip: !configured}, async t => {
  const f = await fixture(sokoFiles(ownerEmail)[SOKO_MIGRATION]);t.after(f.close);
  const product = (id: string,price = 10000,active = true) => f.as("authenticated",f.owner,"select public.soko_save_product($1,'Test chair','A real item',$2,$3) as value",[id,price,active]);
  const catalogue = async () => (await f.as("anon",null,"select public.soko_catalog() as value")).rows[0].value;
  const order = (id: string,items: any[],overrides: any = {}) => f.as("anon",null,"select public.soko_request_order($1,$2,$3,$4::jsonb) as value",[id,overrides.name??"Guest Buyer",overrides.email??" Buyer@Example.invalid ",JSON.stringify(items)]);
  const chair = randomUUID(), table = randomUUID(), inactive = randomUUID();

  await t.test("new store starts empty and public catalogue reveals only active product fields",async()=>{
    assert.deepEqual(await catalogue(),[]);await product(chair);await product(table,25000);await product(inactive,99,false);
    const rows=await catalogue();assert.equal(rows.length,2);assert.ok(rows.every((p:any)=>Object.keys(p).sort().join(",")==="description,id,name,price_tzs"));
  });
  await t.test("anonymous, nonstaff and unconfirmed members cannot manage products or view orders",async()=>{
    for(const [role,uid] of [["anon",null],["authenticated",f.outsider],["authenticated",f.unconfirmed]] as const){
      await assert.rejects(f.as(role,uid,"select public.soko_staff_snapshot()"),errorCode("42501"));
      await assert.rejects(f.as(role,uid,"select public.soko_save_product(null,'Intruder','',1,true)"),errorCode("42501"));
    }
  });
  const id=randomUUID(), cart=[{product_id:chair,quantity:2},{product_id:table,quantity:1}];
  await t.test("server calculates price snapshots and returns a pending request without private contact fields",async()=>{
    const receipt=(await order(id,cart)).rows[0].value;assert.deepEqual(receipt,{request_id:id,total_tzs:45000,currency:"TZS",status:"pending"});
    const row=(await f.db.query("select * from public.soko_order_requests where request_id=$1",[id])).rows[0];
    assert.equal(row.email,"buyer@example.invalid");assert.equal(row.total_tzs,"45000");assert.equal(row.items.find((i:any)=>i.product_id===chair).unit_price_tzs,10000);
  });
  await t.test("normalization and reordered cart replay the same snapshot after price change and archive",async()=>{
    await product(chair,90000,false);const receipt=(await order(id,[...cart].reverse(),{email:"buyer@example.invalid"})).rows[0].value;
    assert.equal(receipt.total_tzs,45000);assert.equal((await f.db.query("select count(*)::int n from public.soko_order_requests where request_id=$1",[id])).rows[0].n,1);
    await assert.rejects(order(randomUUID(),cart),errorCode("22023"));await product(chair);
  });
  await t.test("same UUID with changed guest or items cannot overwrite a request",async()=>{
    for(const [changed,overrides] of [[cart,{email:"other@example.invalid"}],[[{product_id:chair,quantity:1}],{}]] as any[])
      await assert.rejects(order(id,changed,overrides),errorCode("22023"));
    assert.equal((await f.db.query("select email from public.soko_order_requests where request_id=$1",[id])).rows[0].email,"buyer@example.invalid");
  });
  await t.test("simultaneous identical requests persist one order",async()=>{
    const request=randomUUID();const receipts=await Promise.all(Array.from({length:8},()=>order(request,cart)));
    assert.ok(receipts.every(r=>r.rows[0].value.request_id===request));assert.equal((await f.db.query("select count(*)::int n from public.soko_order_requests where request_id=$1",[request])).rows[0].n,1);
  });
  await t.test("conflicting concurrent payloads have one winner and cannot overwrite it",async()=>{
    const request=randomUUID();const results=await Promise.allSettled([order(request,cart),order(request,cart,{email:"rival@example.invalid"})]);
    assert.equal(results.filter(r=>r.status==="fulfilled").length,1);assert.equal((results.find(r=>r.status==="rejected") as PromiseRejectedResult).reason.code,"22023");
  });
  await t.test("price injection, duplicate lines, invalid quantities and empty carts are rejected",async()=>{
    for(const bad of [[],[{product_id:chair,quantity:1,price_tzs:1}],Array(2).fill({product_id:chair,quantity:1}),[{product_id:chair,quantity:0}],[{product_id:chair,quantity:21}],[{product_id:chair,quantity:1.5}],[{product_id:chair,quantity:"1"}],[{product_id:randomUUID(),quantity:1}]])
      await assert.rejects(order(randomUUID(),bad),errorCode("22023"));
  });
  await t.test("direct table reads and writes remain forbidden under broad Supabase-style defaults",async()=>{
    for(const role of ["anon","authenticated"]){for(const tableName of ["soko_products","soko_order_requests","soko_order_status_events"])
      await assert.rejects(f.as(role,role==="authenticated"?f.owner:null,`select * from public.${tableName}`),errorCode("42501"));
      await assert.rejects(f.as(role,role==="authenticated"?f.owner:null,"update public.soko_order_requests set status='fulfilled'"),errorCode("42501"));
    }
  });
  await t.test("staff status transition is audited, stale updates fail and paid is never accepted",async()=>{
    await assert.rejects(f.as("authenticated",f.owner,"select public.soko_set_order_status($1,'pending','paid')",[id]),errorCode("22023"));
    await f.as("authenticated",f.owner,"select public.soko_set_order_status($1,'pending','accepted')",[id]);
    await assert.rejects(f.as("authenticated",f.owner,"select public.soko_set_order_status($1,'pending','cancelled')",[id]),errorCode("40001"));
    const events=(await f.db.query("select actor_id,previous_status,next_status from public.soko_order_status_events where request_id=$1",[id])).rows;
    assert.deepEqual(events,[{actor_id:f.owner,previous_status:"pending",next_status:"accepted"}]);
    const staff=(await f.as("authenticated",f.owner,"select public.soko_staff_snapshot() as value")).rows[0].value;
    assert.equal(staff.orders.find((o:any)=>o.request_id===id).email,"buyer@example.invalid");
  });
});

test("Relay real PostgreSQL workflow runs, atomic actions and manual due schedules",{skip:!configured},async t=>{
  const f=await fixture(relayFiles(ownerEmail)[RELAY_MIGRATION]);t.after(f.close);
  const steps=[{kind:"create_task",text:"Call the customer"},{kind:"append_event",text:"Follow-up prepared"}];
  const save=(id:string,actions:any=steps,active=true)=>f.as("authenticated",f.owner,"select public.relay_save_workflow($1,'Customer follow-up',$2::jsonb,$3) as value",[id,JSON.stringify(actions),active]);
  const run=(workflow:string,id:string)=>f.as("authenticated",f.owner,"select public.relay_run_workflow($1,$2) as value",[workflow,id]);
  const workflow=randomUUID();await save(workflow);
  await t.test("anonymous, nonstaff and unconfirmed accounts cannot list, edit or run workflows",async()=>{
    for(const [role,uid] of [["anon",null],["authenticated",f.outsider],["authenticated",f.unconfirmed]] as const){
      await assert.rejects(f.as(role,uid,"select public.relay_snapshot()"),errorCode("42501"));
      await assert.rejects(f.as(role,uid,"select public.relay_run_workflow($1,$2)",[workflow,randomUUID()]),errorCode("42501"));
      await assert.rejects(f.as(role,uid,"select public.relay_run_due(10)"),errorCode("42501"));
    }
  });
  const runId=randomUUID();let original:any;
  await t.test("a real run creates durable task and event rows with a persisted execution receipt",async()=>{
    original=(await run(workflow,runId)).rows[0].value;assert.equal(original.status,"succeeded");assert.equal(original.results.length,2);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks where run_id=$1",[runId])).rows[0].n,1);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_events where run_id=$1",[runId])).rows[0].n,1);
  });
  await t.test("eight simultaneous retries return one immutable execution even after the workflow changes",async()=>{
    await save(workflow,[{kind:"create_task",text:"Changed later"}],false);
    const results=await Promise.all(Array.from({length:8},()=>run(workflow,runId)));assert.ok(results.every(r=>JSON.stringify(r.rows[0].value)===JSON.stringify(original)));
    assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks where run_id=$1",[runId])).rows[0].n,1);
    await assert.rejects(run(workflow,randomUUID()),errorCode("22023"));await save(workflow);
  });
  await t.test("new concurrent run has exactly one set of effects and a conflicting workflow ID is refused",async()=>{
    const request=randomUUID();await Promise.all(Array.from({length:8},()=>run(workflow,request)));
    assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks where run_id=$1",[request])).rows[0].n,1);
    const other=randomUUID();await save(other);await assert.rejects(run(other,request),errorCode("22023"));
  });
  await t.test("unsupported external actions and malformed workflow steps are rejected on save",async()=>{
    for(const bad of [[],[{kind:"send_email",text:"secret"}],[{kind:"http",text:"https://example.invalid"}],[{kind:"create_task",text:""}],[{kind:"create_task",text:"Hello",url:"https://example.invalid"}],Array(11).fill(steps[0])])
      await assert.rejects(save(randomUUID(),bad),errorCode("22023"));
  });
  await t.test("an action failure rolls back all effects but commits a failed receipt; retry remains failed",async()=>{
    await f.db.query("create function public.relay_test_fail() returns trigger language plpgsql as $$begin raise exception 'Injected test failure'; end$$; create trigger relay_test_fail before insert on public.relay_events for each row execute function public.relay_test_fail()");
    const request=randomUUID(),receipt=(await run(workflow,request)).rows[0].value;
    assert.equal(receipt.status,"failed");assert.deepEqual(receipt.results,[]);assert.equal(receipt.error_code,"P0001");
    assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks where run_id=$1",[request])).rows[0].n,0);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_events where run_id=$1",[request])).rows[0].n,0);
    await f.db.query("drop trigger relay_test_fail on public.relay_events; drop function public.relay_test_fail()");
    assert.deepEqual((await run(workflow,request)).rows[0].value,receipt);
  });
  await t.test("concurrent due executors consolidate overdue intervals into one run and advance the schedule",async()=>{
    await f.as("authenticated",f.owner,"select public.relay_save_schedule($1,60,now()-interval '3 hours',true)",[workflow]);
    const results=await Promise.all(Array.from({length:4},()=>f.as("authenticated",f.owner,"select public.relay_run_due(10) as value")));
    const receipts=results.flatMap(r=>r.rows[0].value);assert.equal(receipts.length,1);assert.equal(receipts[0].status,"succeeded");
    assert.equal((await f.db.query("select next_run_at>now() as advanced from public.relay_schedules where workflow_id=$1",[workflow])).rows[0].advanced,true);
  });
  await t.test("future, disabled and paused schedules execute no work",async()=>{
    assert.deepEqual((await f.as("authenticated",f.owner,"select public.relay_run_due(10) as value")).rows[0].value,[]);
    await f.as("authenticated",f.owner,"select public.relay_save_schedule($1,60,now()-interval '1 hour',false)",[workflow]);
    assert.deepEqual((await f.as("authenticated",f.owner,"select public.relay_run_due(10) as value")).rows[0].value,[]);
    await f.as("authenticated",f.owner,"select public.relay_save_schedule($1,60,now()-interval '1 hour',true)",[workflow]);await save(workflow,steps,false);
    assert.deepEqual((await f.as("authenticated",f.owner,"select public.relay_run_due(10) as value")).rows[0].value,[]);await save(workflow);
  });
  await t.test("staff can complete a real task, while direct reads and writes stay denied",async()=>{
    const task=original.results[0].id;await f.as("authenticated",f.owner,"select public.relay_set_task_status($1,'done')",[task]);
    assert.equal((await f.db.query("select status from public.relay_tasks where id=$1",[task])).rows[0].status,"done");
    for(const table of ["relay_workflows","relay_runs","relay_tasks","relay_events","relay_schedules"])
      for(const role of ["anon","authenticated"])await assert.rejects(f.as(role,role==="authenticated"?f.owner:null,`select * from public.${table}`),errorCode("42501"));
  });
});
