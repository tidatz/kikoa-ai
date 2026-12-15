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
  const errors:string[]=[], sent:any[]=[], edits:any[]=[];
  p.on("pageerror",(e:Error)=>errors.push(e.message));
  await p.route("**/*",async (route:any)=>{
    const req=route.request(), u=new URL(req.url());
    if(!u.href.startsWith(url)) return route.abort();
    if(!u.pathname.startsWith("/api/")) return route.continue();
    const key=u.pathname.slice(5);
    if(req.method()==="PUT") edits.push(req.postDataJSON());
    if(req.method()==="POST" && key.endsWith("/messages")) sent.push(req.postDataJSON());
    const data:Record<string,unknown>={
      "public/entry-pricing":{plan:1,build:3},me:{user:{id:"test",role:"user",emailVerified:true},balance:20,features:[],plan:{}},
      projects:Array.from({length:6},(_,i)=>({id:String(i),name:"Shop "+i,status:i===5?"failed":"ready_for_review"})),
      "projects/demo":{project:{name:"Demo",id:"demo",status:"ready_for_review"},files:[{path:"index.html"}],versions:[],jobs:[],access:"write"},
      "projects/demo/preview-url":{url:"about:blank",expiresAt:"2099-01-01"},
      "projects/demo/files/content":{content:"<h1>Kikoa</h1><p>Keep</p><div style='width:800px;height:10px'></div>",sha:"f".repeat(64)},
      estimate:{modify:1}
    };
    return route.fulfill({json:{ok:true,data:data[key]??[]}});
  });
  for(const width of [360,390,1366]){
    await p.setViewportSize({width,height:800});
    await p.goto(url+"build");
    await p.locator(".k-entry-composer textarea:enabled").fill("");
    if(await p.locator(".k-lang").innerText()==="Kiswahili")await p.locator(".k-lang").click();
    const theme=p.locator(".k-theme");
    assert.equal(await theme.getAttribute("aria-pressed"),String(width===390));
    await theme.click();
    assert.equal(await p.locator(".k-builder").getAttribute("data-theme"),width===390?"light":"dark");
    await p.locator(".k-draft-info").click();
    assert.match(await p.locator(".k-entry-status").first().innerText(),/Mpango pekee/);
    await p.getByRole("button",{name:"Duka",exact:true}).click();
    assert.match(await p.locator("textarea").first().inputValue(),/Nijengee duka/);
    if(width===390){
      await p.locator(".kw-list button").first().waitFor();
      assert.equal(await p.locator(".kw-list button").count(),13);
      for(const btn of await p.locator(".kw-list button").all()){
        await btn.click();
        const demo=p.locator(".kw-sample");
        await demo.locator("form input").first().fill("Test");
        await demo.locator("form input").last().fill("15000");
        await demo.locator("form button").click();
        const stage=demo.locator('select[aria-label="Status"]');
        await stage.selectOption("1");
        assert.equal(await stage.inputValue(),"1");
        await demo.locator('input[aria-label="Search records"]').fill("other");
        assert.equal(await stage.count(),0);
        await p.getByRole("button",{name:"Close",exact:true}).click();
      }
    }
    const search=p.getByLabel("Tafuta project");
    await search.waitFor();
    const rows=p.locator(".k-recent-grid a");
    assert.equal(await rows.count(),4);
    await p.locator(".k-recent-head button").click();
    assert.equal(await rows.count(),6);
    await p.getByLabel("Hali ya project").selectOption("failed");
    assert.equal(await rows.count(),1);
    assert.equal(await rows.first().getAttribute("href"),"/app/projects/5");
    await search.fill("shop 2");
    assert.equal(await rows.count(),0);
    await p.getByLabel("Hali ya project").selectOption("all");
    assert.equal(await rows.first().getAttribute("href"),"/app/projects/2");
    await p.locator('input[type=search]:not([aria-label="Tafuta project"])').fill("zuri");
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
    if(await p.locator("#workspace-tab-preview").isVisible())await p.locator("#workspace-tab-preview").click();
    await p.locator(".kv-edit").click();
    await p.locator(".kv-layout summary").filter({hasText:/360px overflow .*768px overflow .*1280px fits/}).waitFor();
    const layout=p.frameLocator('iframe[title="Safe layout"]');
    await layout.locator("p").click();
    assert.equal(await p.locator(".kv-properties textarea").inputValue(),"Keep");
    await layout.locator("h1").click();
    await p.locator(".kv-properties textarea").fill("Karibu");
    await p.getByRole("button",{name:"Save edit"}).click();
    await p.locator(".kv-editor").waitFor({state:"detached"});
    assert.deepEqual(edits.at(-1),{content:"<h1>Karibu</h1><p>Keep</p><div style='width:800px;height:10px'></div>",path:"index.html",expectedSha:"f".repeat(64)});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  assert.equal(sent.length,3);
  assert.deepEqual(errors,[]);
});
