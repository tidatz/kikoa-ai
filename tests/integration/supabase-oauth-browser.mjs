import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const {chromium}=tools("playwright");

test("first connection navigates only to Supabase, then requires explicit Development attach after returning", {timeout:50000},async()=>{
  const id="00000000-0000-4000-8000-000000000001",specId="00000000-0000-4000-8000-000000000002",ref="abcdefghijklmnopqrst";
  const server=await createServer({server:{host:"127.0.0.1",port:5191},plugins:[{
    name:"isolated-auth",enforce:"pre",transform(code,id) {
      if(id.endsWith("/src/lib/auth.tsx"))return code.replace("await getUser().catch(() => null)","({id:'fixture'})");
    },
  }]});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin, workspace=origin+"/app/projects/"+id;
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  try {
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:880}});
      if(width===390) await context.addInitScript(()=>{if(window===window.top)localStorage.setItem("kikoa.language","sw");});
      const page=await context.newPage(), writes=[], errors=[];
      let grant=false, invalid=true, authorized=0, attached=false, patReads=0;
      page.on("pageerror",e=>errors.push(e.message));
      await context.route("**/*",route=>{
        const req=route.request(),u=new URL(req.url()),p=u.pathname;
        if(u.origin==="https://api.supabase.com"&&p==="/v1/oauth/authorize"){
          authorized++;grant=true;
          return route.fulfill({status:303,headers:{location:workspace+"?supabaseOAuth=granted"}});
        }
        if(u.origin!==origin)return route.abort();
        if(!p.startsWith("/api/"))return route.continue();
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(p==="/api/me")return ok({user:{id:"fixture",role:"user"},features:["database"],balance:30});
        if(p==="/api/projects/"+id)return ok({project:{id,name:"Booking",status:"plan_ready",techProfile:"static-supabase"},
          access:"admin",files:[],jobs:[],versions:[],databases:attached?[{environment:"development",status:"active"}]:[],
          spec:{id:specId,status:"draft",version:1,requirements:{data:{persistenceRequired:true}}, architecture:{techProfile:"static-supabase"}}});
        if(p.endsWith("/supabase-oauth/status"))return ok({enabled:true,...(grant?{grant:{projectRef:ref,name:"Mwangaza Development"}}:{})});
        if(p.endsWith("/integrations")||p.includes("/resources")){patReads++;return ok([]);}
        if(p.endsWith("/supabase-oauth/start")){writes.push([p,req.postDataJSON()]);return ok({authorizationUrl:invalid
          ?"https://api.supabase.com.lookalike.example/v1/oauth/authorize":"https://api.supabase.com/v1/oauth/authorize?state=synthetic"});}
        if(p.endsWith("/backend-permission")){writes.push([p,req.postDataJSON()]);attached=true;return ok({connectionVerified:true,environment:"development"});}
        return ok([]);
      });
      await page.goto(workspace);
      const card=page.getByRole("region",{name:width===390?"Ombi la kuunganisha backend":"Backend connection request"});
      await card.getByRole("button",{name:width===390?"Chagua database ya kuunganisha":"Choose a database to connect"}).click();
      const connect=card.getByRole("button",{name:width===390?"Unganisha Supabase":"Connect Supabase",exact:true});
      await connect.click();
      await card.getByText(width===390?"Kiungo cha idhini si cha Supabase.":"The authorization link is not a Supabase link.").waitFor();
      assert.equal(authorized,0);assert.equal(writes.length,1);
      invalid=false;
      await connect.click();
      await card.getByText(/Mwangaza Development/).waitFor();
      assert.equal(authorized,1);
      assert.equal(writes.length,2,"consent callback does not attach the database");
      assert.equal(await card.locator("input").count(),0);
      assert.equal(patReads,0);
      await card.getByRole("button",{name:width===390?"Idhinisha na unganisha Development":"Allow & connect Development"}).click();
      await card.getByText(width===390?"Database ya Development imeunganishwa.":"Development database connected.").waitFor();
      assert.deepEqual(writes,[
        [`/api/projects/${id}/supabase-oauth/start`,{specId}],
        [`/api/projects/${id}/supabase-oauth/start`,{specId}],
        [`/api/projects/${id}/backend-permission`,{specId,projectRef:ref,grant:"attach-existing-development"}],
      ]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();await server.close();}
});
