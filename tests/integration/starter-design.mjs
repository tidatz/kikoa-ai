import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {starterSource} from "../../src/lib/starter-source.ts";
import {ENTRY_TEMPLATES} from "../../src/lib/entry-templates.ts";
import {runStaticChecks} from "../../server/engine/qa.ts";
import {starterBlueprint} from "../../server/engine/starter-blueprint.ts";

test("presentation audit flags missing image descriptions, empty links and filler",()=>{
 const page='<main><section><a href="#">Lorem ipsum</a><img src="pic.svg"></section></main>';
 const review=runStaticChecks({"index.html":page},{profile:"static-web"}).find(r=>r.id==="presentation");
 assert.equal(review.status,"warning");
 for(const text of ["alt attribute","empty link","placeholder content","heading hierarchy"])assert.ok(review.detail.includes(text));
});

test("seven standalone previews and backend layouts fit phone, tablet and desktop without external assets",async t=>{
 const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
 const binary=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
 const {chromium}=tools("playwright");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||await binary.executablePath(),args:["--no-sandbox"]});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 page.setDefaultTimeout(5000);
 const errors=[],requests=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",r=>{requests.push(r.request().url());return r.abort()});
 for(const {id} of ENTRY_TEMPLATES){
   const template=ENTRY_TEMPLATES.find(v=>v.id===id);
   const backend=starterBlueprint(template,["database"],"owner@example.invalid");
   for(const source of [backend.files["index.html"].replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,""),starterSource(id)]){
     await page.goto("about:blank");
     await page.setContent(source);
     assert.equal(await page.locator("h1").count(),1,id);
     for(const width of [320,390,768,1280]){
       await page.setViewportSize({width,height:840});
       assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,id+" at "+width);
     }
   }
   await page.setViewportSize({width:360,height:800});
   if(id==="soko"||id==="zuri"){
     await page.evaluate(()=>{location.hash="keep-retry"});
     await page.click("#explore");
     assert.equal(await page.evaluate(()=>location.hash),"#keep-retry");
     assert.ok(await page.evaluate(()=>window.scrollY>0));
   }
   if(id==="soko"){
     await page.locator("[data-add]").first().click();
     assert.match(await page.innerText("#result"),/690/);
     await page.locator("[data-add]").first().click();
     assert.match((await page.innerText("#result")).replace(/\D/g,""),/1380000/);
     await page.click("#basket button");
     assert.match(await page.innerText("#result"),/690/);
     await page.click("#clear");assert.match(await page.innerText("#result"),/empty/);
   }else if(id==="zuri"){
     await page.fill("[name=arrival]","2030-04-01");await page.fill("[name=departure]","2030-04-03");
     await page.click("#rooms button");assert.match(await page.innerText("#result"),/380.*No booking/);
     await page.fill("[name=departure]","2030-03-31");
     await page.click("#rooms button");assert.match(await page.innerText("#result"),/must be after/);
   }else if(id==="stockroom"){
     await page.locator("[data-stock]").last().click();assert.equal(await page.innerText("#units"),"371");
   }else if(id==="flowdesk"){
     await page.selectOption("#stage","Won");assert.equal(await page.locator("[data-stage]:visible").count(),1);
   }else if(id==="relay"){
     await page.click("#run");assert.match(await page.innerText("#result"),/No messages/);
   }else if(id==="payline"){
     await page.selectOption("#checkout select","Mobile money");await page.click("#checkout button");
     assert.match(await page.innerText("#result"),/No money/);
   }else{
     await page.fill("textarea","Habari");await page.click("#send button");await page.getByText("Habari",{exact:true}).waitFor();
   }
 }
 assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);
});
