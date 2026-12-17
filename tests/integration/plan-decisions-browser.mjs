import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const {chromium}=tools("playwright");

test("the workspace waits for both explicit choices and separates replanning from building", {timeout:60000}, async()=>{
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  const id="00000000-0000-4000-8000-000000000001",specId="00000000-0000-4000-8000-000000000002";
  const ident={id:"fixture",email:"fixture@example.test",app_metadata:{},user_metadata:{}};
  const token=["fixture",Buffer.from(JSON.stringify({sub:ident.id,email:ident.email,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"local"].join(".");
  const server=await createServer({server:{host:"127.0.0.1",port:5197},plugins:[{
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
      await context.addInitScript(()=>localStorage.setItem("kikoa.language","sw"));
      const page=await context.newPage(), writes=[], errors=[];
      page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(9000);
      await page.route("**/*",route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(url.origin!==origin)return route.abort();
        if(p.endsWith("/identity/user"))return route.fulfill({json:ident});
        if(p==="/api/me")return ok({user:{...ident,role:"user"},features:[],balance:30});
        if(p==="/api/projects/"+id)return ok({project:{id,name:"Mwangaza",status:"plan_ready",techProfile:"static-web"},
          access:"admin",files:[],jobs:[],versions:[],databases:[],spec:{id:specId,status:"draft",version:1,brief:{entryMaxCoins:9},
            requirements:{summary:"Event page",clarifications:[
              {question:"Lugha gani?",why:"Hii huamua lugha ya ukurasa.",options:["Kiswahili","English"],defaultAssumption:"Kiswahili"},
              {question:"Wageni gani?",why:"Hii huamua maelezo ya ukurasa.",options:["Watu wazima","Familia"],defaultAssumption:"Watu wazima"},
            ]},architecture:{techProfile:"static-web"}}});
        if(p.startsWith("/api/")&&req.method()==="POST"){
          writes.push({path:p,body:req.postDataJSON()});
          return ok({jobId:"fixture-job"});
        }
        if(p.startsWith("/api/"))return ok([]);
        return route.continue();
      });
      await page.goto(origin+"/app/projects/"+id);
      const card=page.getByRole("region",{name:"Maamuzi ya mpango"});
      await card.getByRole("heading",{name:"Chagua kabla ya kujenga"}).waitFor();
      const build=page.getByRole("button",{name:"Idhinisha na anza kujenga"});
      assert.equal(await card.locator("input:checked").count(),0);
      assert.equal(await build.isDisabled(),true);
      await card.getByRole("radio",{name:/Kiswahili/}).check();
      assert.equal(await build.isDisabled(),true);
      assert.equal(writes.length,0);
      if(width===390){
        const customGroup=card.getByRole("group",{name:/Wageni gani/});
        await customGroup.getByRole("radio",{name:"Jibu jingine"}).check();
        assert.equal(await build.isDisabled(),true);
        await customGroup.getByRole("textbox",{name:"Wageni gani?"}).fill("Shule na walimu");
        const planResponse=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/replan")&&r.request().method()==="POST");
        await page.getByRole("button",{name:"Panga upya kwa majibu haya"}).click();await planResponse;
        assert.deepEqual(writes,[{
          path:`/api/projects/${id}/specs/${specId}/replan`,body:{answers:["Kiswahili","Shule na walimu"],maxCoins:1},
        }]);
      }else{
        await card.getByRole("radio",{name:/Watu wazima/}).check();
        assert.equal(writes.length,0);
        assert.equal(await build.isDisabled(),false);
        const buildResponse=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/build")&&r.request().method()==="POST");
        await build.click();await buildResponse;
        assert.deepEqual(writes,[
          {path:`/api/projects/${id}/specs/${specId}/approve`,body:{answers:["Kiswahili","Watu wazima"]}},
          {path:`/api/projects/${id}/build`,body:{}},
        ]);
      }
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();await server.close();}
});
