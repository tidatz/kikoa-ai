// Run after npm run build. Uses only synthetic auth and API responses.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {chromium} from "../fixtures/zuri-tools/node_modules/playwright/index.mjs";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools = createRequire(new URL("../fixtures/zuri-tools/package.json", import.meta.url));
const {default:chromiumBinary}=await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href);

test("Zuri workspace guides the owner from files to a dedicated development database and an explicit schema check", async () => {
  const id="00000000-0000-4000-8000-000000000001", dbId="dev-db";
  const workspace="https://kikoa.test/app/projects/"+id;
  const user={id:"synthetic",email:"owner@example.test",user_metadata:{},app_metadata:{}};
  const fakeToken=["fixture",Buffer.from(JSON.stringify({sub:user.id,email:user.email,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"local"].join(".");
  const browser=await chromium.launch({executablePath:await chromiumBinary.executablePath(),args:["--no-sandbox"]});
  try {
    for (const width of [390,1440]) {
      const context=await browser.newContext({viewport:{width,height:880}});
      await context.addCookies([{name:"nf_jwt",value:fakeToken,url:"https://kikoa.test"}]);
      await context.addInitScript(()=>{ if (window === window.top) localStorage.setItem("kikoa.language","sw"); });
      let connected=false, access="admin", checks=0;
      const writes=[], errors=[];
      const project={id,name:"Zuri properties",status:"ready_for_review",techProfile:"static-supabase",settings:{starter:{id:"zuri"}}};
      const db=()=>({id:dbId,projectId:id,projectName:project.name,environment:"development",status:"active",name:"Isolated Zuri"});
      const page=await context.newPage(); page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(10000);
      await context.route("**/*",route=>{
        const req=route.request(),url=new URL(req.url()), p=url.pathname;
        if(url.host!=="kikoa.test")return route.abort();
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if (p.endsWith("/identity/user")) return route.fulfill({json:user});
        if (p==="/api/me")return ok({user:{...user,role:"user"},features:["database"],balance:0});
        if (p==="/api/estimate")return ok({});
        if (p==="/api/capabilities")return ok({databaseProviders:[{available:true}]});
        if (p==="/api/projects/"+id)return ok({project,access,spec:null,files:[{path:"index.html"},{path:"booking.js"}],versions:[{id:"rev-1",number:1}],activeJob:null,jobs:[],tasks:[],databases:connected?[db()]:[],latestTest:null,profile:{name:"Supabase"}});
        if (p==="/api/projects/"+id+"/messages")return ok([]);
        if (p==="/api/projects/"+id+"/preview-url")return ok({url:"https://kikoa.test/local-preview",expiresAt:"2090-01-01T00:00:00Z"});
        if (p==="/local-preview")return route.fulfill({contentType:"text/html",body:"<h1>Zuri local preview</h1>"});
        if (p==="/api/projects")return ok([project]);
        if (p==="/api/databases")return ok(connected?[db(),{...db(),id:"prod-db",environment:"production",name:"Production record"}]:[]);
        if (p==="/api/databases/"+dbId)return ok({database:db(),migrations:[],schema:{tables:[]},connection:null});
        if (p==="/api/projects/"+id+"/databases"&&req.method()==="POST"){
          writes.push(req.postDataJSON());connected=true;return ok({database:db(),approvalId:null});
        }
        if (p==="/api/projects/"+id+"/zuri-development-readiness") {
          assert.equal(req.method(),"GET");
          checks++;
          return ok(checks===1?{stage:"configuration",detail:"Apply the exact checkpoint migration.",schemaVerified:false,browserVerified:false}
            :{stage:"schema",schemaVerified:true,browserVerified:false,checks:{guestRequest:true,staffDesk:true,tablePrivacy:true}});
        }
        if (p.startsWith("/api/"))return ok([]);
        if (p.startsWith("/assets/")&&/^[\/\w.-]+$/.test(p)&&existsSync("dist"+p))
          return route.fulfill({path:"dist"+p});
        if (req.resourceType()==="document")return route.fulfill({contentType:"text/html",body:readFileSync("dist/index.html","utf8")});
        return route.abort();
      });
      await page.goto(workspace);
      if(width===390)await page.getByRole("tab",{name:"Preview",exact:true}).click();
      const setup=page.getByRole("link",{name:"Unganisha database iliyopo ya majaribio"});
      await setup.click();
      await page.getByRole("button",{name:"Connect existing database"}).click();
      const form=page.getByRole("dialog");
      assert.equal(await form.locator("select").count(),0,'"guided flow never offers production or new project"');
      await form.locator("input").fill("abcdefghijklmnopqrst");
      await form.getByRole("button",{name:"Continue",exact:true}).click();
      assert.deepEqual(writes,[{environment:"development",mode:"existing",region:"eu-central-1",projectRef:"abcdefghijklmnopqrst"}]);
      await page.getByText("Isolated Zuri",{exact:false}).first().waitFor();
      assert.equal(await page.getByText("Production record",{exact:false}).count(),0);
      await page.getByRole("link",{name:"Back to workspace"}).click();
      if(width===390)await page.getByRole("tab",{name:"Preview",exact:true}).click();
      const check=page.getByRole("button",{name:"Hakiki database ya booking"});
      assert.equal(checks,0);
      await check.click();await page.getByText("Apply the exact checkpoint migration.").waitFor();
      await check.click();await page.getByText(/bado vinahitaji jaribio kwenye browser/).waitFor();
      assert.equal(checks,2);
      access="read";await page.goto(workspace);
      if(width===390)await page.getByRole("tab",{name:"Preview",exact:true}).click();
      await page.getByRole("region",{name:"Project preview"}).getByText("Backend ya majaribio",{exact:true}).waitFor();
      assert.equal(await check.count(),0);
      assert.equal(await setup.count(),0);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();}
});
