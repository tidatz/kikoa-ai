import { serveProjectFiles } from "../server/infra/serve-project.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { browserDbModule } from "../server/infra/browser-db-config.ts";
import { BROWSER_ROUTER, needsBrowserRouter, withBrowserRuntime } from "../server/infra/browser-router.ts";
import { manualAcceptanceChecks, runStaticChecks, summarize } from "../server/engine/qa.ts";

const fakeConfig={url:"https://abcdefghijklmnopqrst.supabase.co",publicKey:"sb_publishable_synthetic_fixture_key_012345"};
const dataModule=(text:string)=>"data:text/javascript;base64,"+Buffer.from(text).toString("base64");
async function router(config:typeof fakeConfig|null, transport:typeof fetch) {
  // Supply an isolated fetch and unique module URL, not global state or real network.
  const name="__routerFixture"+Math.random().toString(36).slice(2);
  (globalThis as any)[name]=transport;
  try { return await import(dataModule("const fetch=globalThis["+JSON.stringify(name)+"];\n"+BROWSER_ROUTER.replace('"./kikoa.config.js"',JSON.stringify(dataModule(browserDbModule(config)))))); }
  finally { delete (globalThis as any)[name]; }
}
const userToken = (role: string) => ["eyJ0eXAiOiJKV1QifQ",Buffer.from(JSON.stringify({role,sub:"synthetic-user"})).toString("base64url"),"test"].join(".");
const started = () => new Response(JSON.stringify({id:"fixture"}),{status:200});

test("managed router scopes requests to the bound backend, uses a public key and optional user session only", async () => {
  const calls:{url:string;init:RequestInit}[]=[];
  const r=await router(fakeConfig, (async (url:any,init:RequestInit)=>{calls.push({url:url.href,init});return started()}) as typeof fetch);
  assert.deepEqual(await r.callRpc("submit_booking",{room:"garden"}),{id:"fixture"});
  assert.deepEqual(await r.callEdgeFunction("quote-service",{sku:"book"},{accessToken:userToken("authenticated")}),{id:"fixture"});
  assert.equal(calls[0].url,fakeConfig.url+"/rest/v1/rpc/submit_booking");
  assert.deepEqual(calls[0].init.headers,{apikey:fakeConfig.publicKey,"Content-Type":"application/json",Accept:"application/json"});
  assert.equal(calls[1].url,fakeConfig.url+"/functions/v1/quote-service");
  assert.equal((calls[1].init.headers as any).Authorization,"Bearer "+userToken("authenticated"));
  for(const item of calls){
    assert.equal(item.init.credentials,"omit");
    assert.equal(item.init.redirect,"error");
    assert.equal(item.init.method,"POST");
  }
});
test("invalid names, missing secret-bound role, unsafe token, and disconnected backend do not make a request", async () => {
  const never = (async () => { throw Error("unexpected call"); }) as typeof fetch;
  const r=await router(fakeConfig,never);
  for(const path of ["https://unrelated.test","../other","/root","foo?name=else"])
    await assert.rejects(r.callRpc(path,{}),(e:any)=>e.code==="invalid_action");
  await assert.rejects(r.callEdgeFunction("charge-book",{}),(e:any)=>e.code==="signin_required");
  await assert.rejects(r.callEdgeFunction("charge-book",{},{accessToken:userToken("service_role")}),(e:any)=>e.code==="signin_required");
  const disconnected=await router(null,never);
  await assert.rejects(disconnected.callRpc("submit_booking",{}),(e:any)=>e.code==="backend_not_connected");
});
test("HTTP and invalid JSON never present backend success or expose upstream error text", async () => {
  let calls=0;
  const fixture = [new Response("private detail",{status:403}),new Response("private detail",{status:404}),new Response("<html>missing</html>")];
  const r=await router(fakeConfig,(async ()=>{calls++;return fixture.shift()!}) as typeof fetch);
  for(const code of ["access_denied","action_not_deployed","invalid_backend_response"])
    await assert.rejects(r.callRpc("submit_booking",{}),(e:any)=>e.code===code&&!e.message.includes("private detail"));
  assert.equal(calls,3);
});
const requirements={ data:{persistenceRequired:true}, acceptanceCriteria:["New request remains after refresh.","Only the authorized role can see the request."] };
const files={
  "index.html":'<html lang="en"><head><title>Zuri</title></head><script type="module" src="./app.js"></script></html>',
  "app.js":'import {callRpc as requestBooking} from "./kikoa.router.js"; document.onclick=()=>requestBooking("submit_booking",{room:"garden"});',
  "supabase/migrations/0001.sql":"create table public.bookings(id int); alter table public.bookings enable row level security; create policy owner_only on bookings using (false); create function public.submit_booking() returns int language sql as $$insert into public.bookings values(1) returning id$$;"
};
test("managed file is injected consistently and QA catches an invented route or unserved Node API", () => {
  assert.equal(needsBrowserRouter(files),true);
  assert.equal(withBrowserRuntime(files,browserDbModule(fakeConfig))["kikoa.router.js"],BROWSER_ROUTER);
  const gate=(f:Record<string,string>)=>runStaticChecks(f,{profile:"static-supabase",requirements});
  assert.equal(gate(files).find(c=>c.id==="backend_wiring")?.status,"passed");
  assert.equal(gate(files).find(c=>c.id==="references")?.status,"passed");
  for(const js of [files["app.js"].replace("submit_booking","fake_procedure"),'import "./kikoa.config.js"; fetch("/api/booking",{method:"POST"})',
    'import "./server/router.js";']) assert.equal(gate({...files,"app.js":js}).find(c=>c.id==="backend_wiring")?.status,"failed");
  assert.equal(gate({...files,"app.js":files["app.js"]+"const privateKey = import.meta.env.OPENAI_API_KEY;"}).find(c=>c.id==="security")?.status,"failed");
  const check=manualAcceptanceChecks({status:"approved",requirements});
  assert.equal(check.length,2);
  assert.equal(manualAcceptanceChecks({status:"draft",requirements}).length,0);
  assert.equal(summarize([...gate(files),...check]).status,"partial");
  assert.match(summarize([...gate(files),...check]).summary,/2 requirements await review/);
});

test("preview refuses to serve recognizable private credentials even before build checks", async () => {
  const staff = userToken("service_role");
  const fakeKey = "sk-proj-" + "SyntheticKeyNotASecret".repeat(2);
  for (const credential of [staff, fakeKey]) {
    const input = { "router.js": "const key = "+JSON.stringify(credential) };
    const r = serveProjectFiles(input,"router.js",{sandboxed:true,cache:"public, max-age=60"});
    assert.equal(r.status,503);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal((await r.text()).includes(credential),false);
  }
  const publicConfig = browserDbModule(fakeConfig);
  const r=serveProjectFiles({"kikoa.config.js":publicConfig},"kikoa.config.js",{sandboxed:true,cache:"no-store"});
  assert.equal(r.status,200);
  assert.match(await r.text(),/sb_publishable_/);
});
