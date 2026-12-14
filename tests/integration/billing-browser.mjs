// Run with Node 24, esbuild and playwright-core. All requests are intercepted.
import test from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {build} from "esbuild";

test("billing timeout, manual recovery, declined payments and password recovery",async()=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {BrowserRouter,Routes,Route} from "react-router";
  import {AuthProvider} from "./src/lib/auth";
  import {Login,ResetPassword,RecoveryGate} from "./src/pages/Auth";
  import BuildEntry from "./src/pages/BuildEntry";
  import Billing from "./src/pages/studio/Billing";
  createRoot(document.getElementById("root")).render(<BrowserRouter><AuthProvider><RecoveryGate><Routes>
    <Route path="/app/billing" element={<Billing/>}/><Route path="/login" element={<Login/>}/>
    <Route path="/reset-password" element={<ResetPassword/>}/><Route path="/build" element={<BuildEntry/>}/>
  </Routes></RecoveryGate></AuthProvider></BrowserRouter>);
 `},jsx:"automatic",bundle:true,write:false,loader:{".css":"empty"},plugins:[{name:"test-identity",setup(b){
   b.onResolve({filter:/^@netlify\/identity$/},()=>({path:"identity",namespace:"mock"}));
   b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:`
    export const handleAuthCallback=async()=>location.search==="?verified"?{type:"recovery"}:null;
    export const getUser=async()=>location.search==="?verified"||["/app/billing","/build"].includes(location.pathname)?{id:"member"}:null;
    export const onAuthChange=()=>()=>{},updateUser=async()=>{},refreshSession=async()=>null;
    export const login=()=>{},signup=()=>{},logout=()=>{},oauthLogin=()=>{},requestPasswordRecovery=()=>{};
    export class AuthError extends Error{};export class MissingIdentityError extends Error{};
   `}));
 }}]});
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try {
  const page=await browser.newPage({viewport:{width:360,height:780}});
  page.setDefaultTimeout(4000);
  await page.clock.install();
  const id="00000000-0000-4000-8000-000000000001";
  const watch="https://app.test/app/billing?payment="+id;
  const errors=[],writes=[];
  let state="offline",count=0;
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=="GET")writes.push(path);
    if(req.resourceType()==="document")return route.fulfill({contentType:"text/html",body:'<div id="root"></div><script src="/bundle.js"></script>'});
    if(path==="/bundle.js")return route.fulfill({contentType:"application/javascript",body:bundle.outputFiles[0].text});
    const payment={id,status:state,appliedAt:state==="completed"?"today":null,amount:15000,planId:"starter"};
    const ok=data=>route.fulfill({json:{ok:true,data}});
    if(path==="/api/billing")return ok({entitlements:{plan:{id:"free",name:"Free"}},totals:{},tokens:{},plans:[],payments:[payment],ledger:[],balance:12});
    if(path==="/api/public/entry-pricing")return ok({plan:1,build:3});
    if(path==="/api/projects"&&req.method()==="POST")return route.fulfill({status:402,json:{ok:false,error:{message:"Balance too low",details:{reason:"balance"}}}});
    if(path==="/api/me")return ok({user:{id:"member"}});
    if(path==="/api/billing/payments/"+id){
      count++;
      return state==="offline"?route.fulfill({status:503,json:{ok:false}}):ok(payment);
    }
    return route.abort();
  });
  await page.goto(watch);
  for(let i=1;i<=3;i++){
    await page.waitForTimeout(120);
    assert.equal(count,i);
    await page.clock.fastForward(6100);
  }
  await page.getByText(/Automatic checks paused/).waitFor();
  await page.clock.fastForward(130000);
  assert.equal(count,3);
  state="completed";
  await page.getByText("Check again").click();
  await page.getByText(/package is active/).waitFor();
  assert.equal(count,4);
  state="pending";await page.reload();
  await page.getByText(/Waiting for confirmation/).waitFor();
  await page.clock.fastForward(121000);
  await page.getByText("View payment history").click();
  await page.getByText("Check status").waitFor();
  state="failed";await page.getByText("Check status").click();
  await page.getByText(/Payment failed/).waitFor();
  await page.goto("https://app.test/reset-password");
  await page.getByText("Reset link unavailable").waitFor();
  assert.equal(await page.locator('input[type=password]').count(),0);
  await page.getByText("Request another link").click();
  await page.getByText("Send reset link").waitFor();
  await page.goto("https://app.test/reset-password?verified");
  await page.locator('input[type=password]').fill("local-only");
  await page.getByText("Save new password").click();
  await page.goto("https://app.test/build");
  await page.getByText(/first build use up to/).waitFor();
  const idea="Nijengee tovuti ya kuuza bidhaa za nyumbani";
  await page.fill("textarea",idea);
  await page.getByLabel("Send first prompt").click();
  await page.getByText("Balance too low").waitFor();
  await page.locator(".k-entry-status a").first().waitFor();
  state="completed";await page.goto(watch);
  await page.getByText("Return to your saved draft").click();
  await page.getByText(/first build use up to/).waitFor();
  assert.equal(await page.locator("textarea").inputValue(),idea);
  assert.deepEqual(errors,[]);assert.deepEqual(writes,["/api/projects"]);
 } finally {await browser.close()}
});
