import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const {chromium}=tools("playwright");

test("mobile and desktop send a full-stack plan from the existing Zuri workspace", {timeout:60000}, async()=>{
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  const id="00000000-0000-4000-8000-000000000001";
  const ident={id:"fixture",email:"fixture@example.test",app_metadata:{},user_metadata:{}};
  const token=["fixture",Buffer.from(JSON.stringify({sub:ident.id,email:ident.email,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"local"].join(".");
  const server=await createServer({server:{host:"127.0.0.1",port:5198},plugins:[{
    name:"isolated-auth",enforce:"pre",transform(code,id) {
      if(id.endsWith("/src/lib/auth.tsx"))return code.replace("await getUser().catch(() => null)","({id:'fixture'})");
    },
  }]});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  try {
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:900}});
      await context.addCookies([{name:"nf_jwt",value:token,url:origin}]);
      await context.addInitScript(()=>{if(window===window.top)localStorage.setItem("kikoa.language","sw");});
      const page=await context.newPage(), writes=[], errors=[];
      let planned=false;
      page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(9000);
      await page.route("**/*",route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(url.origin!==origin)return route.abort();
        if(p.endsWith("/identity/user"))return route.fulfill({json:ident});
        if(p==="/api/me")return ok({user:{...ident,role:"user"},features:["database"],balance:30});

        if(p==="/api/estimate")return ok({plan:2,modify:1,build:3});
        if(p.endsWith("/preview-url"))return ok({url:origin+"/fixture-preview",expiresAt:new Date(Date.now()+60000).toISOString()});
        if(p==="/api/projects/"+id)return ok({
          project:{id,name:"Zuri Stays",status:planned ? "plan_ready" : "ready_for_review",techProfile:"static-web"},
          access:"admin",files:[{path:"index.html",sizeBytes:19}],jobs:[],versions:[],databases:[],
          spec:planned ? {id:"draft",status:"draft",version:2,brief:{systemUpgradeRequest:"request"},
            requirements:{summary:"Zuri Stays",data:{persistenceRequired:true}},
            architecture:{techProfile:"static-supabase",database:{required:true,tables:[{name:"bookings"}]},
              workflow:{action:"Hifadhi booking",page:"index.html",operation:{name:"create_booking"},table:"bookings",verification:"Fungua tena mapokezi."}}} : null});
        if(p.startsWith("/api/")&&req.method()==="POST"){
          writes.push({path:p,body:req.postDataJSON()});
          if(p.endsWith("/messages"))planned=true;
          return ok({jobId:"fixture-plan"});
        }
        if(p.startsWith("/api/"))return ok([]);
        return route.continue();
      });
      await page.goto(origin+"/app/projects/"+id);
      const input=page.getByRole("textbox",{name:"Message Kikoa"});
      const content=width===390 ? "Zuri ihifadhi booking na mapokezi yaingie kuyaona." : "Tengeneza mfumo wa hoteli unaohifadhi maombi ya nafasi, na mapokezi yaingie kuyaona.";
      await input.fill(content);
      await page.getByText(/Full-stack · Andaa mpango wa mfumo/).waitFor();
      await page.getByText("2 AI Coins kwa mpango tu").waitFor();
      assert.equal(writes.length,0);
      const sent=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/messages")&&r.request().method()==="POST");
      await page.getByRole("button",{name:"Send system-plan request"}).click();
      assert.equal((await sent).status(),200);
      await page.getByRole("region",{name:"Ombi la kuunganisha backend"}).getByRole("button",{name:"Chagua database ya kuunganisha"}).waitFor();
      await page.getByText("index.html → create_booking → bookings").waitFor();
      await page.getByText("Jaribio linalohitajika: Fungua tena mapokezi.").waitFor();
      assert.deepEqual(writes,[{path:"/api/projects/"+id+"/messages",body:{content, mode:"auto", expectedAction:"system-plan", maxCoins:2,references:[]}}]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();await server.close();}
});
