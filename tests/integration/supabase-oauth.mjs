import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {readFile,readdir} from "node:fs/promises";
import {registerHooks} from "node:module";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {Hono} from "hono";

test("scoped OAuth and PKCE produce only a pending grant; the selected Development target still needs explicit approval", {timeout:30000},async()=>{
  const pg=new PGlite(), projectId=randomUUID(), specId=randomUUID(), clientId=randomUUID(), otherId=randomUUID();
  const registered="https://staging.example.test", ref="abcdefghijklmnopqrst", otherRef="zyxwvutsrqponmlkjihg";
  const goodToken="synthetic_access_token_only_for_tests", freshToken="synthetic_access_token_after_one_refresh", refresh="synthetic_refresh_token_only_for_tests";
  const appSecret="synthetic-app-secret", published="sb_publishable_localfixture00000000";
  const keys=["KIKOA_SUPABASE_OAUTH_ENABLED","KIKOA_SUPABASE_OAUTH_CLIENT_ID","KIKOA_SUPABASE_OAUTH_CLIENT_SECRET","KIKOA_SUPABASE_OAUTH_ORIGIN","DEPLOY_PRIME_URL"];
  const oldEnv=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  const original=globalThis.fetch;
  const hooks=registerHooks({load(url,ctx,next) {
    if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.localDb"};
    if(url.endsWith("/server/crypto.ts")){
      const r=next(url,ctx);return {...r,source:String(r.source).replace("if (cachedKey) return cachedKey;","return Buffer.alloc(32,36);")};
    }
    return next(url,ctx);
  }});
  let selectedGrant=null, challenge=null, exchanged=0, refreshed=0, scopes="projects:read database:write secrets:read";
  const requests=[], sqlWrites=[];
  try {
    Object.assign(process.env,{
      KIKOA_SUPABASE_OAUTH_ENABLED:"true",
      KIKOA_SUPABASE_OAUTH_CLIENT_ID:clientId,
      KIKOA_SUPABASE_OAUTH_CLIENT_SECRET:appSecret,
      KIKOA_SUPABASE_OAUTH_ORIGIN:registered,
      DEPLOY_PRIME_URL:registered,
    });
    globalThis.localDb=drizzle({client:pg});
    const root=new URL("../../netlify/database/migrations/",import.meta.url);
    for(const d of (await readdir(root,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
      await pg.exec(await readFile(new URL(d.name+"/migration.sql",root),"utf8"));
    }
    await pg.exec("insert into profiles(id,email) values('owner','o@example.invalid'),('outsider','x@example.invalid'); insert into subscriptions(user_id,plan_id,status,current_period_end) values ('owner','starter','active',now()+interval '1 day');");
    await pg.query("insert into projects(id,owner_id,name,slug) values($1,'owner','Booking','booking'),($2,'owner','Second','second')",[projectId,otherId]);
    await pg.query("insert into project_specs(id,project_id,version,brief,architecture,requirements) values($1,$2,1,'{}','{\"techProfile\":\"static-supabase\"}','{\"data\":{\"persistenceRequired\":true}}')",[specId,projectId]);
    globalThis.fetch=async(url,init={})=>{
      const u=new URL(typeof url==="string"?url:url.href);
      if(u.origin===registered && u.pathname==="/.netlify/functions/worker" && init.method==="POST")return new Response(null,{status:202});
      assert.equal(u.origin,"https://api.supabase.com");
      assert.equal(init.redirect,"error");
      requests.push(u.pathname);
      if(u.pathname==="/v1/oauth/token"){
        assert.equal(init.method,"POST");
        assert.equal(new Headers(init.headers).get("authorization"),"Basic "+Buffer.from(clientId+":"+appSecret).toString("base64"));
        const form=new URLSearchParams(init.body);
        if(form.get("grant_type")==="authorization_code"){
          exchanged++;
          assert.equal(form.get("redirect_uri"),registered+"/api/supabase-oauth/callback");
          assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"),challenge);
        }else{
          refreshed++;
          assert.equal(form.get("grant_type"),"refresh_token");
          assert.equal(form.get("refresh_token"),refresh);
        }
        return Response.json({access_token:refreshed?freshToken:goodToken,refresh_token:refresh,expires_in:3600,
          token_type:"Bearer",scope:scopes,project_refs:selectedGrant});
      }
      const authorization=new Headers(init.headers).get("authorization");
      assert.ok(authorization==="Bearer "+goodToken || authorization==="Bearer "+freshToken);
      assert.ok(u.pathname===`/v1/projects/${ref}`||u.pathname===`/v1/projects/${ref}/api-keys`||u.pathname===`/v1/projects/${ref}/database/query`);
      if(u.pathname.endsWith("/api-keys")){
        assert.equal(u.searchParams.get("reveal"),"false");
        return Response.json([{type:"publishable",api_key:published}]);
      }
      if(u.pathname.endsWith("/database/query")){
        const b=JSON.parse(init.body);
        if(b.read_only===true){assert.equal(b.query,"select 1 as ok");return Response.json([{ok:1}]);}
        assert.match(b.query,/^create table public\.fixture_notes/);
        sqlWrites.push({ref,query:b.query});
        return Response.json([]);
      }
      return Response.json({ref,name:"Only Development"});
    };
    const {infraRoutes}=await import("../../server/routes/infra.ts");
    const {managementToken}=await import("../../server/infra/supabase.ts");
    const {decryptSecret,encryptSecret}=await import("../../server/crypto.ts");
    const app=new Hono().use("*",async(c,next)=>{c.set("user",{id:c.req.header("test-user")||"owner"});await next()});
    app.onError((e,c)=>c.json({message:e.message},e.status??500)).route("/api",infraRoutes);
    const path=`/api/projects/${projectId}`;
    const request=(path,body,user="owner",base=registered)=>app.request(base+path,{
      method:body===undefined?"GET":"POST",headers:{"content-type":"application/json","test-user":user},body:body===undefined?undefined:JSON.stringify(body)
    });
    async function start(){
      const started=await request(path+"/supabase-oauth/start",{specId});
      assert.equal(started.status,200,await started.clone().text());
      const h=started.headers.get("set-cookie");
      assert.match(h,/__Host-kikoa-supabase-oauth=/);
      for(const flag of [/HttpOnly/i,/Secure/i,/SameSite=Lax/i,/Path=\//i,/Max-Age=600/i])assert.match(h,flag);
      const u=new URL((await started.json()).data.authorizationUrl);
      assert.equal(u.origin,"https://api.supabase.com");assert.equal(u.pathname,"/v1/oauth/authorize");
      assert.equal(u.searchParams.get("code_challenge_method"),"S256");
      assert.equal(u.searchParams.get("client_id"),clientId);
      assert.equal(u.searchParams.has("scope"),false);
      assert.equal(u.searchParams.get("redirect_uri"),registered+"/api/supabase-oauth/callback");
      assert.equal(u.href.includes(appSecret),false);
      challenge=u.searchParams.get("code_challenge");
      return {state:u.searchParams.get("state"),cookie:h.split(";")[0]};
    }
    const callback=({cookie,state},user="owner",code="synthetic-one-time-code",base=registered)=>{
      return app.request(base+"/api/supabase-oauth/callback?"+new URLSearchParams({state,code}),{headers:{cookie,"test-user":user}});
    };
    const status=async()=> (await (await request(path+"/supabase-oauth/status")).json()).data;
    assert.deepEqual(await status(),{enabled:true});
    assert.equal((await request(path+"/supabase-oauth/start",{specId},"outsider")).status,404);
    assert.equal((await request(path+"/supabase-oauth/start",{specId},"owner","https://else.example.test")).status,409);
    assert.equal(requests.length,0);
    const a=await start();
    assert.match((await callback(a,"outsider")).headers.get("location"),/error$/);
    assert.match((await callback({...a,state:"A".repeat(43)})).headers.get("location"),/error$/);
    assert.equal(exchanged,0);
    assert.match((await callback(a)).headers.get("location"),/error$/); // broad grant
    assert.equal(exchanged,1);
    assert.deepEqual(await status(),{enabled:true});
    selectedGrant=[ref,otherRef];
    assert.match((await callback(await start())).headers.get("location"),/error$/);
    assert.equal((await pg.query("select * from integrations")).rows.length,0);
    selectedGrant=[ref];
    const returned=await callback(await start());
    assert.equal(returned.status,303);assert.match(returned.headers.get("location"),/supabaseOAuth=granted$/);
    assert.match(returned.headers.get("set-cookie"),/Max-Age=0/i);
    assert.deepEqual(await status(),{enabled:true,grant:{projectRef:ref,name:"Only Development"}});
    assert.equal((await pg.query("select * from databases")).rows.length,0);
    const scoped=(await pg.query("select * from integrations")).rows[0];
    assert.equal(scoped.provider,`supabase-oauth-dev:${projectId}`);
    assert.equal(JSON.stringify(scoped).includes(goodToken),false);
    assert.equal((await (await request("/api/integrations")).json()).data.length,0);
    const payload={specId,projectRef:ref,grant:"attach-existing-development"};
    assert.equal((await request(path+"/backend-permission",{...payload,projectRef:otherRef})).status,503);
    const result=await request(path+"/backend-permission",payload);
    assert.equal(result.status,200,await result.clone().text());
    assert.equal((await result.json()).data.connectionVerified,true);
    assert.deepEqual((await pg.query("select environment,external_ref,secrets_enc from databases")).rows,[{environment:"development",external_ref:ref,secrets_enc:null}]);
    assert.equal((await pg.query("select count(*)::int n from job_runs")).rows[0].n,0);
    await assert.rejects(managementToken("owner",ref,{projectId,environment:"production"}),/Connect Supabase/);
    await assert.rejects(managementToken("owner",ref,{projectId:otherId,environment:"development"}),/Connect Supabase/);
    const old=JSON.parse(await decryptSecret(scoped.secret_enc));
    await pg.query("update integrations set secret_enc=$1 where id=$2",[await encryptSecret(JSON.stringify({...old,expiresAt:Date.now()-1000})),scoped.id]);
    assert.equal((await managementToken("owner",ref,{projectId,environment:"development"})).token,freshToken);
    assert.equal((await managementToken("owner",ref,{projectId,environment:"development"})).token,freshToken);
    assert.equal(refreshed,1);
    assert.equal(sqlWrites.length,0);
    const file="supabase/migrations/0001_oauth_fixture.sql", ddl="create table public.fixture_notes(id int primary key);";
    await pg.query("insert into project_files(project_id,path,content,sha,size_bytes) values ($1,$2,$3,$4,$5)",
      [projectId,file,ddl,createHash("sha256").update(ddl).digest("hex"),ddl.length]);
    const dbId=(await pg.query("select id from databases")).rows[0].id;
    assert.equal((await request(`/api/databases/${dbId}/migrate`,{},"outsider")).status,404);
    assert.equal(sqlWrites.length,0);
    const migration=await request(`/api/databases/${dbId}/migrate`,{});
    assert.equal(migration.status,202,await migration.clone().text());
    const {runJob}=await import("../../server/worker.ts");
    await runJob((await migration.json()).data.jobId);
    assert.deepEqual(sqlWrites,[{ref,query:ddl}]);
    assert.deepEqual((await pg.query("select status from database_migrations")).rows,[{status:"applied"}]);
    delete process.env.KIKOA_SUPABASE_OAUTH_ENABLED;
    assert.deepEqual(await status(),{enabled:false});
    await assert.rejects(managementToken("owner",ref,{projectId,environment:"development"}),/Connect Supabase/);
  } finally {
    hooks.deregister();delete globalThis.localDb;globalThis.fetch=original;
    for(const k of keys)if(oldEnv[k]===undefined)delete process.env[k];else process.env[k]=oldEnv[k];
    await pg.close();
  }
});
