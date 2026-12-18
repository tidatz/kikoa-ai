import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {REVIEW_CASES,PREVIEW_RELEASE_PREFIX} from "../../src/lib/release-review.ts";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const {chromium}=tools("playwright");

test("browser owner can review the exact preview; merely opening or selecting it cannot publish", {timeout:60000}, async()=>{
  const projectId="00000000-0000-4000-8000-000000000001", versionId="00000000-0000-4000-8000-000000000002";
  const previewId="00000000-0000-4000-8000-000000000003";
  const server=await createServer({ server:{host:"127.0.0.1",port:5188}, plugins:[{
    name:"isolated-auth",enforce:"pre",transform(code,id) {
      if(id.endsWith("/src/lib/auth.tsx")) return code.replace("await getUser().catch(() => null)","({id:'fixture'})");
    },
  }]});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  try {
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:900}});
      if(width===390)await context.addInitScript(()=>{if(window===window.top)localStorage.setItem("kikoa.language","sw");});
      const page=await context.newPage(), writes=[], errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      const full={id:previewId,versionId,environment:"preview",status:"live",provider:"kikoa",url:origin+"/local-preview",
        verifiedAt:"2026-12-17T12:00:00Z",logs:[PREVIEW_RELEASE_PREFIX+"{}"]};
      await page.route("**/*",route=>{
        const req=route.request(),u=new URL(req.url()),p=u.pathname;
        if(u.origin!==origin)return route.abort();
        if(!p.startsWith("/api/"))return route.continue();
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(p==="/api/me")return ok({user:{id:"fixture",role:"user"},features:["database"],balance:30});
        if(p==="/api/capabilities")return ok({deployProviders:[{id:"kikoa",name:"KIKOA Hosting",available:true}]});
        if(p==="/api/projects/"+projectId)return ok({project:{id:projectId,name:"Notes",status:"ready_for_review",techProfile:"static-supabase"},access:"admin",
          files:[{path:"index.html"},{path:"supabase/migrations/001_notes.sql"}],jobs:[],databases:[],versions:[{id:versionId,number:2}],spec:null});
        if(p==="/api/databases")return ok([{projectId,environment:"production",status:"active"}]);
        if(p.endsWith("/deployments")) {
          if(req.method()==="POST"){writes.push(req.postDataJSON());return ok({jobId:"fixture"});}
          return ok([full,{...full,id:"00000000-0000-4000-8000-000000000004",versionId:"older"}]);
        }
        if(p.endsWith("/preview-url"))return ok({url:"about:blank",expiresAt:"2090-01-01T00:00:00Z"});
        return ok([]);
      });
      await page.goto(origin+"/app/projects/"+projectId);
      await page.getByRole("button",{name:"Publish",exact:true}).click();
      const dialog=page.getByRole("dialog",{name:"Publish project"});
      await dialog.getByLabel("Release type").selectOption("production");
      const submit=dialog.getByRole("button",{name:"Run checks",exact:true});
      const picker=dialog.getByLabel(width===390?"Preview iliyopimwa":"Preview tested");
      await picker.selectOption(previewId);
      assert.equal(await picker.locator("option").count(),2,"older previews do not count");
      assert.equal(await submit.isDisabled(),true);
      const boxes=dialog.getByRole("checkbox");
      assert.equal(await boxes.count(),REVIEW_CASES.length);
      for(let i=0;i<REVIEW_CASES.length-1;i++) await boxes.nth(i).check();
      assert.equal(await submit.isDisabled(),true);
      await boxes.last().check();
      assert.equal(writes.length,0);
      await submit.click();
      await dialog.waitFor({state:"hidden"});
      assert.deepEqual(writes,[{provider:"kikoa",environment:"production",versionId,review:{previewId,cases:REVIEW_CASES.map(c=>c.id)}}]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();await server.close();}
});
