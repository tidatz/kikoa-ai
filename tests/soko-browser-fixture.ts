import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { serveProjectFiles } from "../server/infra/serve-project.ts";

/** Local Auth is a deterministic fixture, not hosted Supabase Auth. RPCs and SQL are real. */
export async function templateBrowserFixture(files: Record<string,string>, migrationPath: string, options: {
  service?: boolean;
  functionHandler?: (request: Request, context: { db: any; origin: string; owner: string }) => Promise<Response>;
} = {}) {
  const url = new URL(process.env.ZURI_TEST_DATABASE_URL!);
  assert.ok(["postgres:","postgresql:"].includes(url.protocol));
  assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname),"Remote databases are forbidden");
  assert.match(url.pathname,/^\/zuri_(regression|test_[a-z0-9_]+)$/);assert.equal(url.search,"");assert.equal(url.hash,"");
  const require=createRequire(process.env.ZURI_TEST_TOOLS_DIR?path.join(process.env.ZURI_TEST_TOOLS_DIR,"package.json"):new URL("./fixtures/zuri-tools/package.json",import.meta.url));
  const {Client}=require("pg"),{chromium:playwright}=require(process.env.ZURI_PLAYWRIGHT_MODULE??"playwright");
  const chromium=(await import(pathToFileURL(require.resolve(process.env.ZURI_CHROMIUM_MODULE??"@sparticuz/chromium")).href)).default;
  const admin=new Client({connectionString:url.href});await admin.connect();
  const name="zuri_test_"+randomUUID().replaceAll("-","");await admin.query(`create database ${name}`);url.pathname="/"+name;
  const db=new Client({connectionString:url.href});await db.connect();
  const createdRoles:string[]=[];
  let browser:any,context:any,server:any;
  const close=async()=>{
    if(context)await context.close();if(browser)await browser.close();
    if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
    await db.end();await admin.query(`drop database ${name} with (force)`);
    for(const role of createdRoles)await admin.query(`drop role ${role}`);await admin.end();
  };
  try {
    for(const role of ["anon","authenticated",...(options.service?["service_role"]:[])]){const row=(await admin.query("select rolsuper,rolbypassrls from pg_roles where rolname=$1",[role])).rows[0];
      if(!row){await admin.query(`create role ${role} nologin nosuperuser nobypassrls noinherit`);createdRoles.push(role);}else{assert.equal(row.rolsuper,false);assert.equal(row.rolbypassrls,false);}}
    await db.query(`create schema auth;create table auth.users(id uuid primary key,email text not null,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      alter default privileges in schema public grant all on tables to anon,authenticated;
      alter default privileges in schema public grant execute on functions to anon,authenticated;`);
    await db.query(files[migrationPath]);
    const owner=randomUUID(),outsider=randomUUID();
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'owner@example.invalid',now()),($2,'visitor@example.invalid',now())",[owner,outsider]);
    await db.query("insert into public.kikoa_staff(user_id,role) values($1,'owner')",[owner]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
    const signatures=new Map<string,any>();
    for(const fn of (await db.query("select p.proname,p.proargnames,p.proretset,oidvectortypes(p.proargtypes) as types from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")).rows){
      signatures.set(fn.proname,{names:fn.proargnames??[],types:fn.types?fn.types.split(", "):[],set:fn.proretset});
    }
    const tableColumns=new Map<string,string[]>();
    for(const column of (await db.query("select table_name,column_name from information_schema.columns where table_schema='public'")).rows){
      if(!tableColumns.has(column.table_name))tableColumns.set(column.table_name,[]);tableColumns.get(column.table_name)!.push(column.column_name);
    }
    const requests:Array<{name:string;args:any;role:string;origin:string}>=[],drops=new Set<string>();
    let origin="";
    server=createServer(async(req:any,res:any)=>{
      const send=(status:number,data:any)=>res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(data));
      try{
        const requestUrl=new URL(req.url,origin);
        if(requestUrl.pathname.startsWith("/functions/")&&options.functionHandler){
          let body="";for await(const chunk of req)body+=chunk;
          const response=await options.functionHandler(new Request(requestUrl,{method:req.method,headers:req.headers,...(!["GET","HEAD"].includes(req.method)&&body?{body}:{})}),{db,origin,owner});
          res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
        }
        if(requestUrl.pathname.startsWith("/auth/")||requestUrl.pathname.startsWith("/rest/")){
          res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","POST,GET,OPTIONS");res.setHeader("Access-Control-Allow-Headers","apikey,content-type,authorization");
          if(req.method==="OPTIONS"){res.writeHead(204).end();return;}
          let text="";for await(const chunk of req)text+=chunk;const args=text?JSON.parse(text):{};
          if(requestUrl.pathname==="/auth/v1/token"){
            const member=args.email==="owner@example.invalid"?{id:owner,email:args.email,token:"local-owner"}:args.email==="visitor@example.invalid"?{id:outsider,email:args.email,token:"local-visitor"}:null;
            if(!member||args.password!=="local-test-password"){send(401,{message:"Invalid local fixture credentials"});return;}
            send(200,{access_token:member.token,refresh_token:"local-refresh",expires_in:3600,user:{id:member.id,email:member.email}});return;
          }
          if(requestUrl.pathname==="/auth/v1/logout"){res.writeHead(204).end();return;}
          const authorization=req.headers.authorization,uid=authorization==="Bearer local-owner"?owner:authorization==="Bearer local-visitor"?outsider:null;
          if(authorization&&!uid){send(401,{message:"Unknown fixture token"});return;}
          const role=uid?"authenticated":"anon";
          const table=/^\/rest\/v1\/([a-z][a-z0-9_]*)$/.exec(requestUrl.pathname)?.[1];
          if(req.method==="GET"&&table&&tableColumns.has(table)){
            const columns=tableColumns.get(table)!,where:string[]=[],values:any[]=[];
            const selection=requestUrl.searchParams.get("select")??"*", selected=selection==="*"?columns:selection.split(",");
            assert.ok(selected.length>0&&selected.every(column=>columns.includes(column)));
            for(const [key,value] of requestUrl.searchParams){if(["select","order","limit"].includes(key))continue;
              assert.ok(columns.includes(key)&&["eq.false","eq.true"].includes(value));values.push(value==="eq.true");where.push(`"${key}"=$${values.length}`);}
            const order=requestUrl.searchParams.get("order")?.split(".");if(order)assert.ok(columns.includes(order[0])&&["asc","desc"].includes(order[1]));
            const limit=Number(requestUrl.searchParams.get("limit")??500);assert.ok(Number.isInteger(limit)&&limit>=1&&limit<=500);
            const client=new Client({connectionString:url.href});try{await client.connect();await client.query("select set_config('request.jwt.claim.sub',$1,false)",[uid??""]);await client.query(`set role ${role}`);
              const result=await client.query(`select ${selected.map(column=>`"${column}"`).join(",")} from public.${table}${where.length?" where "+where.join(" and "):""}${order?` order by "${order[0]}" ${order[1]}`:""} limit ${limit}`,values);send(200,result.rows);
            }catch(error:any){send(error.code==="42501"?403:400,{code:error.code,message:error.message});}finally{await client.end();}return;
          }
          const match=/^\/rest\/v1\/rpc\/([a-z][a-z0-9_]*)$/.exec(requestUrl.pathname),name=match?.[1],signature=name?signatures.get(name):null;
          if(!name||!signature){send(404,{message:"Fixture RPC not found"});return;}
          requests.push({name,args,role,origin:String(req.headers.origin)});
          const keys=Object.keys(args);if(keys.some(key=>!signature.names.includes(key))){send(400,{message:"Unknown RPC argument"});return;}
          const values:any[]=[],parameters:string[]=[];
          for(const key of keys){const type=signature.types[signature.names.indexOf(key)];assert.match(type,/^[a-z ]+(\[\])?$/);assert.match(key,/^[a-z][a-z0-9_]*$/);
            values.push(type==="jsonb"||type==="json"?JSON.stringify(args[key]):args[key]);parameters.push(`${key}=>$${values.length}::${type}`);}
          const client=new Client({connectionString:url.href,statement_timeout:10000});let result:any;
          try{await client.connect();await client.query("begin");await client.query("select set_config('request.jwt.claim.sub',$1,true)",[uid??""]);await client.query(`set local role ${role}`);
            const rows=(await client.query(`select to_jsonb(public.${name}(${parameters.join(",")})) as value`,values)).rows;
            result=signature.set?rows.map((row:any)=>row.value):rows[0].value;await client.query("commit");
          }catch(error:any){await client.query("rollback").catch(()=>{});send(error.code==="42501"?403:400,{code:error.code,message:error.message});return;}finally{await client.end();}
          if(drops.delete(name)){res.writeHead(200,{"Content-Type":"application/json","Content-Length":"999"});res.write('"',()=>res.destroy());return;}
          send(200,result);return;
        }
        const missing=requestUrl.pathname.startsWith("/missing/");
        const content={...files,"kikoa.config.js":`export const SUPABASE_URL=${missing?"null":JSON.stringify(origin)};export const SUPABASE_ANON_KEY=${missing?"null":JSON.stringify("local-public-key")};`};
        const response=serveProjectFiles(content,requestUrl.pathname.replace(/^\/(site|missing)\//,""),{sandboxed:true,cache:"no-store"});
        res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
      }catch(error:any){send(500,{message:String(error)});}
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));origin=`http://127.0.0.1:${server.address().port}`;
    const args=chromium.args.filter((arg:string)=>!["--disable-web-security","--allow-running-insecure-content","--disable-site-isolation-trials"].includes(arg)&&!arg.startsWith("--disable-features="));
    browser=await playwright.launch({executablePath:await chromium.executablePath(),args,headless:true});context=await browser.newContext({viewport:{width:390,height:844},isMobile:true});
    context.setDefaultTimeout(10000);context.setDefaultNavigationTimeout(10000);
    await context.route("**/*",(route:any)=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage(),errors:string[]=[];page.on("pageerror",(error:Error)=>errors.push(error.message));
    async function open(missing=false){await page.goto(origin+(missing?"/missing/":"/site/"));await page.waitForFunction(()=>document.querySelector("#template-status")?.textContent!=="Checking database connection…");}
    async function login(email="owner@example.invalid"){
      await page.locator("#staff-email").fill(email);await page.locator("#staff-password").fill("local-test-password");
      await page.locator("#staff-login button[type=submit]").click();
      if(email==="owner@example.invalid")await page.locator("#staff-content").waitFor({state:"visible"});
      else await page.waitForFunction(()=>document.querySelector("#template-status")?.getAttribute("data-error")==="true");
    }
    async function status(pattern:RegExp){await page.waitForFunction(({source,flags}:any)=>new RegExp(source,flags).test(document.querySelector("#template-status")?.textContent??""),{source:pattern.source,flags:pattern.flags});}
    return {page,db,owner,outsider,origin,requests,errors,dropNext:(name:string)=>drops.add(name),open,login,status,close};
  }catch(error){await close();throw error;}
}
