import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createServer} from "vite";

// No real sign-in, AI or production API calls. Uses the optional template browser tools.
test("guest copy needs a database entitlement, resumes once and preserves the original prompt", {skip:!process.env.ZURI_TEST_DATABASE_URL,timeout:140000},async t=>{
  const tools=createRequire(process.env.ZURI_TEST_TOOLS_DIR
    ? resolve(process.env.ZURI_TEST_TOOLS_DIR,"package.json")
    : new URL("./fixtures/zuri-tools/package.json",import.meta.url));
  const chrome=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
  const browser=await tools("playwright").chromium.launch({executablePath:await chrome.executablePath(),args:chrome.args});
  t.after(()=>browser.close());
  const server=await createServer({server:{host:"127.0.0.1",port:5188},plugins:[{
    name:"isolated-auth", enforce:"pre", transform(code,id){
      if(id.endsWith("/src/lib/auth.tsx")) return code.replace("await getUser().catch(() => null)","(localStorage.testAuth?{id:'test'}:null)");
    }
  }]});
  t.after(()=>server.close());
  await server.listen();
  const url=server.resolvedUrls!.local[0];
  const p=await browser.newPage({locale:"en-US"});
  p.setDefaultTimeout(22000);
  const errors:string[]=[], sent:any[]=[], edits:any[]=[];
  let features:string[]=[];
  p.on("pageerror",(e:Error)=>errors.push(e.message));
  await p.route("**/*",async (route:any)=>{
    const req=route.request(), u=new URL(req.url());
    if(!u.href.startsWith(url)) return route.abort();
    if(!u.pathname.startsWith("/api/")) return route.continue();
    const key=u.pathname.slice(5);if(req.method()==="POST") sent.push(key);
    if(req.method()==="PUT") edits.push(req.postDataJSON());
    if(req.method()==="POST" && key.endsWith("/messages")) sent.push(req.postDataJSON());
    const data:Record<string,unknown>={
      "public/entry-pricing":{plan:1,build:3},me:{user:{id:"test",role:"user",emailVerified:true},balance:20,features,plan:{}},
      projects:Array.from({length:6},(_,i)=>({id:String(i),name:"Shop "+i,status:i===5?"failed":"ready_for_review"})),
      "projects/demo":{project:{name:"Demo",id:"demo",status:"ready_for_review"},files:[{path:"index.html"}],versions:[],jobs:[],access:"write"},
      "projects/demo/preview-url":{url:"about:blank",expiresAt:"2099-01-01"},
      "projects/demo/files/content":{content:"<h1>Kikoa</h1><p>Keep</p><div style='width:800px;height:10px'></div>",sha:"f".repeat(64)},
      "starters/zuri/copy":{project:{id:"demo"}},"starters/flow-reading-list/copy":{project:{id:"demo"}},estimate:{modify:1}
    };
    return route.fulfill({json:{ok:true,data:data[key]??[]}});
  });

  await p.addInitScript(()=>localStorage.setItem("kikoa.language","sw"));
  await p.setViewportSize({width:390,height:820});
  await p.goto(url+"build",{waitUntil:"domcontentloaded"});
  const prompt="Please preserve this unrelated draft";
  await p.locator(".k-entry-composer textarea:enabled").fill(prompt);
  await p.locator(".k-template").filter({hasText:"Zuri Stays"}).click();
  await p.getByRole("dialog").getByText(/Inahitaji kifurushi chenye database/).waitFor();
  assert.equal(await p.getByRole("dialog").locator("iframe").count(),0);
  await p.getByRole("button",{name:"Ingia ili kutumia template",exact:true}).click();
  await p.waitForURL("**/login?next=*");
  const next=new URL(p.url()).searchParams.get("next")!;
  assert.match(next,/^\/build\?copy=/);
  assert.deepEqual(sent,[]);
  await p.evaluate(()=>{localStorage.testAuth="yes"});
  await p.goto(new URL(next,url).href,{waitUntil:"domcontentloaded"});
  await p.locator(".k-copy-error").filter({hasText:"Hakuna mradi ulioundwa."}).waitFor();
  assert.deepEqual(sent,[]);
  assert.equal(await p.locator(".k-entry-composer textarea").inputValue(),prompt);
  features=["database"];
  await p.goto(new URL(next,url).href,{waitUntil:"domcontentloaded"});
  await p.waitForURL("**/app/projects/demo");
  assert.deepEqual(sent,["starters/zuri/copy"]);
  await p.goto(new URL(next,url).href,{waitUntil:"domcontentloaded"});
  await p.locator(".k-copy-error").waitFor();
  assert.equal(await p.locator(".k-entry-composer textarea").inputValue(),prompt);
  await p.locator(".kw-list button").first().click();
  await p.getByRole("button",{name:"Tumia template",exact:true}).click();
  await p.waitForURL("**/app/projects/demo");
  assert.deepEqual(sent,["starters/zuri/copy","starters/flow-reading-list/copy"]);
  assert.deepEqual(errors,[]);
});
