import assert from "node:assert/strict";
import {preview} from "vite";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const tools=createRequire(new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const {chromium}=tools("playwright");
const bin=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const app=await preview({preview:{host:"127.0.0.1",port:5209,strictPort:true}});
const origin=new URL(app.resolvedUrls.local[0]).origin;
const browser=await chromium.launch({executablePath:await bin.executablePath(),args:bin.args});
try{
 for(const width of [320,390,1440]){
  const ctx=await browser.newContext({viewport:{width,height:850},locale:"en-US"});
  const page=await ctx.newPage(), writes=[],errors=[];
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
   const r=route.request(),url=new URL(r.url());
   if(url.origin!==origin)return route.abort();
   if(r.method()!=="GET")writes.push([r.method(),url.pathname]);
   if(url.pathname==="/api/public/entry-pricing")return route.fulfill({json:{ok:true,data:{plan:1,build:3}}});
   if(url.pathname.startsWith("/api/"))return route.fulfill({json:{ok:true,data:null}});
   return route.continue();
  });
  await page.goto(origin);
  const proof=page.getByRole("link",{name:/Try Zuri Stays/});
  const composer=page.getByRole("textbox",{name:"Describe your website or app"});
  await proof.waitFor();await composer.waitFor();
  const first=await proof.boundingBox(),second=await composer.boundingBox();
  assert.ok(first&&second&&first.y+first.height<=second.y&&first.y<850);
  await composer.fill("Retain this unrelated website draft when opening the example.");
  await proof.click();await page.getByRole("heading",{name:"Zuri Stays."}).waitFor();
  await page.reload();await page.getByRole("heading",{name:"Zuri Stays."}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByLabel("Room",{exact:true}).selectOption("ocean");
  await page.getByRole("button",{name:"Check availability"}).click();
  await page.getByRole("alert").filter({hasText:"This room is unavailable"}).waitFor();
  await page.getByLabel("Room",{exact:true}).selectOption("garden");
  await page.getByRole("button",{name:"Check availability"}).click();
  await page.getByRole("status").filter({hasText:"TSh 380,000"}).waitFor();
  await page.getByRole("button",{name:"Send sample request"}).click();
  await page.getByRole("status").filter({hasText:"awaiting reception approval"}).waitFor();
  await page.getByRole("button",{name:"Approve request"}).click();
  await page.getByRole("status").filter({hasText:"Dates are reserved"}).waitFor();
  if(width===390){
   await page.getByRole("link",{name:"Soma kwa Kiswahili"}).click();
   await page.getByRole("heading",{name:"Dhibiti maombi"}).waitFor();
   await page.getByRole("status").filter({hasText:"Ombi limeidhinishwa"}).waitFor();
   await page.getByRole("button",{name:"Anza mfano upya"}).click();
   await page.getByText("Tuma ombi la majaribio upande wa mgeni",{exact:false}).waitFor();
   await page.getByRole("link",{name:"Tumia Zuri Stays"}).click();
  }else await page.getByRole("link",{name:"Use Zuri Stays"}).click();
  await page.getByRole("dialog").getByRole("heading",{name:"Zuri Stays",exact:true}).waitFor();
  await page.getByRole("button",{name:"Close",exact:true}).click();
  assert.match(await composer.inputValue(),/Retain this unrelated/);
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  await ctx.close();
  console.log("PASS",width,"public entry, direct reload, unavailable room, approval, copy preview and no writes");
 }
}catch(error){console.error(error);process.exitCode=1;}finally{await browser.close();await app.close();}
