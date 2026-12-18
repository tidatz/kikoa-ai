// Run after npm run build with CHROMIUM_PATH set to a local Chromium executable.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

for(const width of [360,1280])test("gallery describes each system template and preserves a guest prompt at width "+width,async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{
    const page=await browser.newPage({viewport:{width,height:850}});
    let available=false;
    const writes=[],errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route("**/*",async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(req.method()!=="GET")writes.push(path);
      if(url.host!=="app.test")return route.abort();
      if(path==="/api/public/entry-pricing")return available?
        route.fulfill({json:{ok:true,data:{plan:1,build:3}}}):route.fulfill({status:503,json:{ok:false}});
      if(req.resourceType()==="document")return route.fulfill({path:"dist/index.html"});
      if(path.startsWith("/assets/")||path.startsWith("/kikoa/")){
        const body=await readFile("dist"+path).catch(()=>null);
        if(body)return route.fulfill({body,contentType:path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":"image/webp"});
      }
      return route.fulfill({status:404,json:{}});
    });
    await page.goto("https://app.test/");
    await page.getByText("Bookings",{exact:true}).click();
    const text=await page.locator("textarea").inputValue();
    assert.match(text,/miadi/);
    available=true;
    await page.getByText("Try again",{exact:true}).click();
    await page.getByText(/first build use up to 4/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.locator(".k-template").first().waitFor();
    assert.equal(await page.locator(".k-showcase").count(),7);
    for(const card of await page.locator(".k-showcase").all()){
      const box=card.locator(".k-thumb");
      await box.scrollIntoViewIfNeeded();
      const rect=await box.boundingBox();
      await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
      await page.getByRole("heading",{name:"What the copy includes"}).waitFor();
      assert.equal(await page.locator("dialog[open] iframe").count(),0);
      await page.getByText(/connect Supabase and apply migrations/).waitFor();
      await page.locator("dialog[open] .k-close").click();
    }
    await page.getByLabel("Send first prompt").click();
    await page.getByText("Create an account to build your project.").waitFor();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("kikoa.entry.v1")).idea),text);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
});
