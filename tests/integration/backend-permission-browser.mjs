import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const {chromium}=tools("playwright");

test("workspace requests exact Development permission and verifies it without asking for a key", {timeout:60000}, async()=>{
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  const id="00000000-0000-4000-8000-000000000001", specId="00000000-0000-4000-8000-000000000002";
  const ident={id:"fixture",email:"fixture@example.test",app_metadata:{},user_metadata:{}};
  const token=["fixture",Buffer.from(JSON.stringify({sub:ident.id,email:ident.email,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"local"].join(".");
  const server=await createServer({server:{host:"127.0.0.1",port:5187},plugins:[{
    name:"isolated-auth",enforce:"pre",transform(code,id) {
      if(id.endsWith("/src/lib/auth.tsx")) return code.replace("await getUser().catch(() => null)","({id:'fixture'})");
    },
  }]});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  try {
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:890}});
      await context.addCookies([{name:"nf_jwt",value:token,url:origin}]);
      await context.addInitScript(()=>localStorage.setItem("kikoa.language","sw"));
      const page=await context.newPage(), writes=[], errors=[];
      let connected=false, authorized=width===390, viewer=false, staticOnly=false, loads=0;
      const ref="abcdefghijklmnopqrst";
      page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(9000);
      await page.route("**/*",route=>{
        const req=route.request(),{hostname,pathname:p}=new URL(req.url());
        if(new URL(req.url()).origin!==origin)return route.abort();
        if(p.endsWith("/identity/user"))return route.fulfill({json:ident});
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(p==="/api/me")return ok({user:{...ident,role:"user"},features:["database"],balance:30});
        if(p==="/api/projects/"+id)return ok({project:{id,name:"Mwangaza",status:"plan_ready",techProfile:staticOnly?"static-web":"static-supabase"},
          access:viewer?"read":"admin",files:[],jobs:[],versions:[],databases:connected?[{id:"dev",environment:"development",status:"active"}]:[],
          spec:{id:specId,status:"draft",version:1,brief:{entryMaxCoins:9},requirements:{summary:"Bookings",auth:{required:!staticOnly},data:{persistenceRequired:!staticOnly}},
            architecture:{techProfile:staticOnly?"static-web":"static-supabase",database:{required:!staticOnly}}}});
        if(p.endsWith("/supabase-oauth/status"))return ok({enabled:false});
        if(p==="/api/integrations")return ok(authorized?[{provider:"supabase",status:"connected"}]:[]);
        if(p.endsWith("/connectors/supabase/resources")){loads++;return ok({resources:[
          {id:"zyxwvutsrqponmlkjihg",name:"Other"}, {id:ref,name:"Mwangaza Dev"}]});}
        if(p.startsWith("/api/")&&req.method()==="POST"){
          writes.push({path:p,body:req.postDataJSON()});
          if(p.endsWith("/backend-permission")){
            connected=true;return ok({databaseId:"dev",environment:"development",connectionVerified:true});
          }
          assert.fail("Unexpected write "+p);
        }
        if(p.startsWith("/api/"))return ok([]);
        return route.continue();
      });
      const path=origin+"/app/projects/"+id;
      await page.goto(path);
      const card=page.getByRole("region",{name:"Ombi la kuunganisha backend"}).or(page.locator('[aria-label="Ombi la kuunganisha backend"]')).first();
      await card.getByText(/kuhifadhi data, akaunti za watumiaji/).waitFor();
      assert.equal(loads,0);assert.equal(writes.length,0);
      await card.getByRole("button",{name:"Chagua database ya kuunganisha"}).click();
      if(!authorized){
        await card.getByRole("link",{name:/Fungua mipangilio salama/}).waitFor();
        assert.equal(loads,0);assert.equal(writes.length,0);
        authorized=true;
        await card.getByRole("button",{name:"Kagua tena"}).click();
      }
      await card.locator('option[value="'+ref+'"]').waitFor({state:"attached"});
      assert.equal(await card.locator("input").count(),0);
      assert.equal(await card.getByRole("button",{name:/Idhinisha na unganisha/}).isDisabled(),true);
      await card.getByRole("combobox").selectOption(ref);
      assert.equal(writes.length,0,"choosing a target is not approval");
      await card.getByRole("button",{name:"Idhinisha na unganisha: Mwangaza Dev"}).click();
      await card.getByText("Database ya Development imeunganishwa.").waitFor();
      assert.deepEqual(writes,[{path:`/api/projects/${id}/backend-permission`,body:{specId,projectRef:ref,grant:"attach-existing-development"}}]);
      await page.reload();await card.getByText("Database ya Development imeunganishwa.").waitFor();
      connected=false;viewer=true;await page.reload();await card.getByText(/Mmiliki au admin/).waitFor();
      assert.equal(await card.getByRole("button").count(),0);
      staticOnly=true;await page.reload();await page.getByText("Project plan · v1").waitFor();
      assert.equal(await card.count(),0);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();await server.close();}
});
