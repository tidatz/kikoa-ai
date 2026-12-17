import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import path from "node:path";
import {createProjectImage} from "../../server/ai/project-image.ts";
const requireTools=createRequire(path.resolve(process.env.ZURI_TEST_TOOLS_DIR || "tests/fixtures/zuri-tools","package.json"));
const {chromium}=requireTools("playwright");
const {default:binary}=await import(pathToFileURL(requireTools.resolve("@sparticuz/chromium")).href);

test("mobile and desktop project image flow: opt-in, one job, saved preview and downloadable WebP",async()=>{
  const origin="https://kikoa-image.test", id="00000000-0000-4000-8000-000000000001";
  const key="assets/kikoa-image-12345678-abcd-ef12-3456-789abcdef012.svg";
  const webp="UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoMAAwAAUAmJaACdLoB+AADsAD+8MQL/yC5YXXI1/7Kx9Kx9Kx+vQAA";
  const raster=Buffer.from(webp,"base64"), wrapper=await createProjectImage(async()=>({data:[{b64_json:webp}]}),"Synthetic image","landscape");
  const user={id:"synthetic",email:"owner@example.invalid",user_metadata:{},app_metadata:{}};
  const token=["fixture",Buffer.from(JSON.stringify({sub:user.id,email:user.email,exp:Math.floor(Date.now()/1000)+3600})).toString("base64url"),"local"].join(".");
  const browser=await chromium.launch({executablePath:await binary.executablePath(),args:["--no-sandbox"]});
  try {
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:860},acceptDownloads:true});
      await context.addCookies([{name:"nf_jwt",value:token,url:origin}]);
      let pilot=false,posts=0,downloadReads=0;const errors=[];
      const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(10000);
      await context.route("**/*",route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        if(url.origin!==origin)return route.abort();
        const ok=data=>route.fulfill({json:{ok:true,data}});
        if(p.endsWith("/identity/user"))return route.fulfill({json:user});
        if(p==="/api/me")return ok({user:{...user,role:"user"},features:[],balance:0});
        if(p==="/api/projects/"+id)return ok({project:{id,name:"Fictional coffee shop",techProfile:"static-web",status:"ready_for_review"},access:"admin",imagePilot:pilot, spec:null,
          files:posts?[{path:"index.html"},{path:key}]:[{path:"index.html"}],versions:[],tasks:[],jobs:posts?[{kind:"project_image",status:"succeeded"}]:[],latestTest:null});
        if(p==="/api/projects/"+id+"/images"&&req.method()==="POST"){
          assert.deepEqual(req.postDataJSON(),{prompt:"Kikombe cha kahawa kwenye meza",shape:"landscape",confirm:true});posts++;return ok({jobId:"fixture",duplicate:false});
        }
        if(p==="/api/projects/"+id+"/images/content"){
          assert.equal(url.searchParams.get("path"),key);
          if(url.searchParams.get("download")==="1")downloadReads++;
          return route.fulfill({status:200,contentType:"image/webp",body:raster,headers:url.searchParams.get("download")==="1"?{"Content-Disposition":'attachment; filename="coffee.webp"'}:{}});
        }
        if(p.endsWith("/preview-url"))return ok({url:origin+"/local-preview",expiresAt:"2090-01-01T00:00:00Z"});
        if(p==="/local-preview")return route.fulfill({contentType:"text/html",body:'<title>Fictional preview</title><img id="asset" src="/'+key+'">'});
        if(p==="/"+key)return route.fulfill({contentType:"image/svg+xml",body:wrapper});
        if(p.startsWith("/api/"))return ok([]);
        if(p.startsWith("/assets/")&&/^[\/\w.-]+$/.test(p)&&existsSync("dist"+p))return route.fulfill({path:"dist"+p});
        if(req.resourceType()==="document")return route.fulfill({contentType:"text/html",body:readFileSync("dist/index.html","utf8")});
        return route.abort();
      });
      await page.goto(origin+"/app/projects/"+id);
      await page.getByRole("heading",{name:"Fictional coffee shop",exact:true}).waitFor();
      assert.equal(await page.getByRole("button",{name:"Picha za AI",exact:true}).count(),0);
      pilot=true;await page.reload();
      if(width===390)await page.getByRole("tab",{name:"Files",exact:true}).click();
      await page.getByRole("button",{name:"Picha za AI",exact:true}).click();
      const dialog=page.getByRole("dialog");
      const action=dialog.getByRole("button",{name:"Tengeneza picha"});
      await dialog.getByRole("textbox",{name:"Eleza picha unayotaka"}).fill("Kikombe cha kahawa kwenye meza");
      assert.equal(await action.isDisabled(),true);
      await dialog.getByRole("checkbox",{name:"Nakubali kutengeneza picha moja."}).check();
      await action.click();
      await dialog.getByText(key,{exact:true}).waitFor();
      await page.waitForFunction(()=>[...document.images].some(img=>img.alt==="Picha iliyotengenezwa kwa project hii"&&img.naturalWidth===12));
      assert.equal(posts,1);
      assert.equal(await action.count(),0);
      const save=page.waitForEvent("download");
      await dialog.getByRole("button",{name:"Pakua WebP"}).click();
      const downloaded=await save;
      assert.equal(downloaded.suggestedFilename(),key.split("/").at(-1).replace(".svg",".webp"));
      assert.deepEqual(readFileSync(await downloaded.path()),raster);
      assert.equal(downloadReads,1);
      const preview=await context.newPage();await preview.goto(origin+"/local-preview");
      await preview.waitForFunction(()=>document.getElementById("asset")?.naturalWidth===1536);
      const [red,green,blue,alpha]=await preview.locator("#asset").evaluate(img=>{
        const canvas=document.createElement("canvas");canvas.width=1;canvas.height=1;
        const ctx=canvas.getContext("2d");ctx.drawImage(img,768,512,1,1,0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data);
      });
      assert.ok(red>100&&green<90&&blue<90&&alpha===255,"embedded raster must render in the browser, not just its SVG box: "+[red,green,blue,alpha]);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally { await browser.close(); }
});
