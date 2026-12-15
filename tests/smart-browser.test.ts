import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {createServer} from "vite";

// No real sign-in, AI or production API calls. Uses the optional template browser tools.
test("mobile and desktop builder with local auth and API fixtures", {skip:!process.env.ZURI_TEST_DATABASE_URL,timeout:80000},async t=>{
  const tools=createRequire(new URL("./fixtures/zuri-tools/package.json",import.meta.url));
  const chrome=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
  const browser=await tools("playwright").chromium.launch({executablePath:await chrome.executablePath(),args:chrome.args});
  t.after(()=>browser.close());
  const server=await createServer({server:{host:"127.0.0.1",port:5185},plugins:[{
    name:"isolated-auth", enforce:"pre", transform(code,id){
      if(id.endsWith("/src/lib/auth.tsx")) return code.replace("await getUser().catch(() => null)","({id:'test'})");
    }
  }]});
  t.after(()=>server.close());
  await server.listen();
  const url=server.resolvedUrls!.local[0];
  const p=await browser.newPage({locale:"en-US"});
  p.setDefaultTimeout(10000);
  const errors:string[]=[], sent:any[]=[];
  p.on("pageerror",(e:Error)=>errors.push(e.message));
  await p.route("**/*",async (route:any)=>{
    const req=route.request(), u=new URL(req.url());
    if(!u.href.startsWith(url)) return route.abort();
    if(!u.pathname.startsWith("/api/")) return route.continue();
    const key=u.pathname.slice(5);
    if(req.method()==="POST" && key.endsWith("/messages")) sent.push(req.postDataJSON());
    const data:Record<string,unknown>={
      "public/entry-pricing":{plan:1,build:3},me:{user:{id:"test",role:"user",emailVerified:true},balance:20,features:[],plan:{}},
      "projects/demo":{project:{name:"Demo",id:"demo",status:"ready_for_review"},files:[{path:"index.html"}],versions:[],jobs:[],access:"write"},
      "projects/demo/preview-url":{url:"about:blank",expiresAt:"2099-01-01"},
      estimate:{modify:1}
    };
    return route.fulfill({json:{ok:true,data:data[key]??[]}});
  });
  for(const width of [360,390,1366]){
    await p.setViewportSize({width,height:800});
    await p.goto(url+"build");
    await p.locator(".k-entry-composer textarea:enabled").fill("");
    await p.locator(".k-lang").click();
    await p.locator(".k-draft-info").click();
    assert.match(await p.locator(".k-entry-status").first().innerText(),/Mpango pekee/);
    await p.getByRole("button",{name:"Duka",exact:true}).click();
    assert.match(await p.locator("textarea").first().inputValue(),/Nijengee duka/);
    await p.locator("input[type=search]").fill("zuri");
    assert.equal(await p.locator(".k-template").count(),1);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await p.goto(url+"app/projects/demo");
    await p.locator("#workspace-chat-message").fill("Je, hii inafanya kazi?");
    assert.match(await p.locator(".kmode-action").innerText(),/Ask/);
    await p.locator("#workspace-chat-message").fill("Ongeza menu");
    assert.match(await p.locator(".kmode-action").innerText(),/Edit/);
    await p.locator(".kmodes button").nth(2).click();
    await p.locator(".workspace-send-button").click();
    await p.waitForFunction(()=>!(document.querySelector("#workspace-chat-message") as HTMLTextAreaElement)?.value);
    assert.equal(sent.at(-1)?.mode,"plan");
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  assert.equal(sent.length,3);
  assert.deepEqual(errors,[]);
});
