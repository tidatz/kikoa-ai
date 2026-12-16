import test from "node:test";
import assert from "node:assert/strict";
import { runStaticChecks, summarize } from "../server/engine/qa.ts";
import { deliveryContext } from "../server/engine/delivery-quality.ts";
import { zuriBookingFiles } from "../server/engine/zuri-booking.ts";

const requirements = {auth:{required:true},data:{persistenceRequired:true}};
const options = {profile:"static-supabase",requirements};
const check = (files: Record<string,string>) => runStaticChecks(files, options).find(x=>x.id==="backend_wiring");
const html = '<!doctype html><html lang="sw"><title>Bookings</title><script type="module" src="./app.js"></script></html>';
const config = 'import {SUPABASE_URL} from "./kikoa.config.js";';
const signedIn = 'const login=async()=>db.auth.signInWithPassword(credentials);';
const persist = 'const book=async()=>db.from("stays").insert(record);';

test("checks linked code, never just comments, strings, sample data or unlinked files",()=>{
  const state = check({
    "index.html":html,
    "app.js": config+'// '+signedIn+'\n'+JSON.stringify(persist)+'; localStorage.setItem("booking", "okay");',
    "sample.js":config+signedIn+persist,
    "unused.html":html.replace('app.js','sample.js'),
  });
  assert.equal(state?.status,"failed");
  assert.match(state?.detail ?? "",/sign-in/);
  assert.match(state?.detail ?? "",/primary write/);
});
test("accepts linked modules with SDK calls or Supabase HTTP calls, but not GET-only reads",()=>{
  const files={"index.html":html,"app.js":'import "./flows/start.js";',"flows/start.js":'import "../kikoa.config.js";'+signedIn+persist};
  assert.equal(check(files)?.status,"passed");
  files["flows/start.js"] = 'import "../kikoa.config.js"; fetch(new URL("/auth/v1/token?grant_type=password",url),{method:"POST"});';
  assert.equal(check({...files,"flows/start.js":files["flows/start.js"]+'fetch(new URL("/rest/v1/rpc/request",url),{method:"POST"});'})?.status,"passed");
  assert.equal(check({...files,"flows/start.js":files["flows/start.js"]+'fetch(new URL("/rest/v1/bookings",url));'})?.status,"failed");
});
test("an empty SQL migration is not persistent storage",()=>{
  const files={"index.html":html,"app.js":config+signedIn+persist,"supabase/migrations/0001_app.sql":"-- no tables"};
  assert.equal(runStaticChecks(files,options).find(x=>x.id==="sql_rls")?.status,"failed");
});
test("Zuri linked scripts pass source QA but do not certify browser acceptance",()=>{
  const checks=runStaticChecks(zuriBookingFiles("owner@example.invalid"), options);
  assert.equal(checks.find(x=>x.id==="backend_wiring")?.status,"passed");
  assert.equal(checks.find(x=>x.id==="browser_e2e")?.status,"skipped");
  assert.equal(summarize(checks).status,"partial");
});
test("static brochure projects are not required to invent backend wiring",()=>{
  assert.equal(runStaticChecks({"index.html":"<!doctype html>"},{profile:"static-web"}).some(x=>x.id==="backend_wiring"),false);
});
test("task guidance preserves customer acceptance criteria without a new model call",()=>{
  const context=deliveryContext({requirements:{...requirements,acceptanceCriteria:[null,"Mgeni ahifadhi ombi.","Mpokeaji pekee aone rekodi."]}},"integration");
  assert.match(context,/360px/);
  assert.match(context,/Mgeni ahifadhi ombi/);
  assert.match(context,/reload from persisted state/);
  assert.match(context,/backend-enforced permissions/);
  assert.doesNotMatch(context,/\bnull\b/);
});
