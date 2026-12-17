import test from "node:test";
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {registerHooks} from "node:module";
import {randomUUID} from "node:crypto";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {Hono} from "hono";

test("an active domain keeps its route on DNS timeout and separate consent is required to attach hosting", {timeout:30000},async()=>{
  const pg=new PGlite(), projectId=randomUUID(), domainId=randomUUID();
  const hooks=registerHooks({load(url,context,next) {
    if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
    if(url.endsWith("/infra/dns.ts")){
      const r=next(url,context);const original=String(r.source);
      const start=original.indexOf("export async function inspectDNS("), end=original.indexOf("export async function observe(",start);
      return {...r,source:original.slice(0,start)+"export const inspectDNS=globalThis.domainDNS;\n"+original.slice(end)};
    }
    if(url.endsWith("/infra/hosting-probe.ts")){
      const r=next(url,context);const original=String(r.source);
      const start=original.indexOf("export function probeCustomProject(");
      return {...r,source:original.slice(0,start)+"export const probeCustomProject=globalThis.domainProbe;\n"};
    }
    if(url.endsWith("/infra/deploy.ts")){
      const r=next(url,context);const original=String(r.source);
      const start=original.indexOf("export async function attachPlatformAlias(");
      return {...r,source:original.slice(0,start)+"export const attachPlatformAlias=globalThis.domainAttach;\nexport const detachPlatformAlias=globalThis.domainDetach;\n"};
    }
    return next(url,context);
  }});
  let dnsMode="clean", tlsMode="wrong", detachFail=true;
  const writes=[];
  try{
    globalThis.localDb=drizzle({client:pg});
    globalThis.domainDNS=async(type,name)=>{
      if(type==="TXT")return {available:true,values:["kikoa-verify=fixture"]};
      if(type==="AAAA")return {available:dnsMode!=="timeout",values:[]};
      if(type==="A")return {available:true,values:dnsMode==="mixed"?["75.2.60.5","192.0.2.9"]:["75.2.60.5"]};
      return {available:true,values:[]};
    };
    globalThis.domainAttach=async host=>writes.push(["attach",host]);
    globalThis.domainDetach=async host=>{writes.push(["detach",host]);if(detachFail)throw Error("provider did not confirm removal");};
    globalThis.domainProbe=async()=>tlsMode==="wrong"?{status:"pending",error:"HTTPS did not serve this KIKOA project yet."}
      :{status:"active",validTo:"2035-01-01T00:00:00Z"};
    const root=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const d of (await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))){
      await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
    }
    await pg.exec("insert into profiles(id,email) values('owner','o@example.invalid'),('other','x@example.invalid'); insert into subscriptions(user_id,plan_id,status,current_period_end) values ('owner','starter','active',now()+interval '1 day');");
    await pg.query("insert into projects(id,owner_id,name,slug) values($1,'owner','P','project')",[projectId]);
    await pg.query("insert into deployments(project_id,user_id,provider,environment,status,verified_at) values($1,'owner','kikoa','production','live',now())",[projectId]);
    await pg.query("insert into domains(id,owner_id,project_id,hostname,verification_token,status) values($1,'owner',$2,'shop.co.tz','fixture','pending_dns')",[domainId,projectId]);
    const {infraRoutes}=await import("../../server/routes/infra.ts");
    const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("test-user")||"owner"});await next();});
    app.onError((e,c)=>c.json({message:e.message},e.status??500)).route("/api",infraRoutes);
    const base=`https://kikoa.fixture/api/domains/${domainId}`;
    const check=(data={},actor="owner")=>app.request(base+"/check",{method:"POST",headers:{"content-type":"application/json","test-user":actor},body:JSON.stringify(data)});
    const status=async()=> (await pg.query("select status,hosting_attached_at,dns_verified_at,ssl_status from domains")).rows[0];
    assert.equal((await check({attach:true,hostname:"shop.co.tz"},"other")).status,404);
    assert.equal((await check({attach:true,hostname:"unrelated.co.tz"})).status,409);
    dnsMode="mixed";
    assert.equal((await check({attach:true,hostname:"shop.co.tz"})).status,200);
    assert.equal((await status()).dns_verified_at,null);
    assert.deepEqual(writes,[]);
    dnsMode="clean";
    assert.equal((await check()).status,200);
    assert.equal((await status()).status,"verified");
    assert.equal((await status()).hosting_attached_at,null,"reading DNS alone does not attach hosting");
    assert.deepEqual(writes,[]);
    const attach=await check({attach:true,hostname:"shop.co.tz"});
    assert.equal(attach.status,200,await attach.clone().text());
    assert.deepEqual(writes,[["attach","shop.co.tz"]]);
    assert.equal((await status()).status,"verified","wrong project/TLS response cannot mark connected");
    tlsMode="correct";
    assert.equal((await check()).status,200);
    assert.equal((await status()).status,"connected");
    const old=await status();
    dnsMode="timeout";
    assert.equal((await check()).status,409);
    assert.deepEqual(await status(),old,"a resolver outage cannot take an existing route down");
    assert.equal((await app.request(base,{method:"DELETE"})).status,500);
    assert.equal((await status()).status,"connected","provider removal failure keeps the domain mapping");
    detachFail=false;
    assert.equal((await app.request(base,{method:"DELETE"})).status,200);
    assert.equal(await status(),undefined);
    assert.deepEqual(writes,[["attach","shop.co.tz"],["detach","shop.co.tz"],["detach","shop.co.tz"]]);
  }finally{
    hooks.deregister();delete globalThis.localDb;delete globalThis.domainDNS;delete globalThis.domainProbe;delete globalThis.domainAttach;delete globalThis.domainDetach;await pg.close();
  }
});
