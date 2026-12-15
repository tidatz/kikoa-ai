import {chromium} from "playwright-core";
import {serveProjectFiles} from "../../server/infra/serve-project.ts";
import {fileContext} from "../../server/engine/context.ts";
import test from "node:test";
import assert from "node:assert/strict";

test("isolated preview flags overflow, errors and unnamed buttons without disclosing page content",async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const files={"index.html":'<!doctype html><html><head></head><body><button></button><div style="width:920px">private text</div><script>throw Error("private error")</script></body></html>'};
 const normal=await serveProjectFiles(files,"",{sandboxed:true,cache:"no-store"}).text();
 assert.ok(!normal.includes("kikoa.preview.v1"));
 await page.route("**/*",async route=>{
   if(route.request().url()==="https://app.test/")return route.fulfill({contentType:"text/html",body:'<script>window.addEventListener("message",e=>window.result=e.data)</script><iframe sandbox="allow-scripts" src="/preview/"></iframe>'});
   const response=serveProjectFiles(files,"",{sandboxed:true,cache:"no-store",observe:true,frameAncestors:"'self'"});
   await route.fulfill({body:await response.text(),headers:Object.fromEntries(response.headers)});
 });
 await page.goto("https://app.test/");
 await page.waitForFunction(()=>window.result,undefined,{timeout:4000});
 assert.deepEqual(await page.evaluate(()=>window.result),{type:"kikoa.preview.v1",flags:11});
});

test("oversized file retrieval stays within budget and prioritises the requested section",()=>{
 const ctx=fileContext({"a.js":"x".repeat(22000)+"reservation"+"y".repeat(4000)},["a.js"],"Change reservation",4000);
 assert.ok(ctx.partial.has("a.js"));
 assert.ok(ctx.included[0].includes("reservation"));
 assert.ok(ctx.included[0].length<=4000);
});

import {ensureViewport} from "../../server/engine/context.ts";
test("mobile viewport repair preserves existing viewport decisions",()=>{
 const input="<html><head><title>Store</title></head></html>";
 const output=ensureViewport(input);
 assert.match(output,/width=device-width/);
 assert.equal(ensureViewport(output),output);
 const custom="<head><meta name='viewport' content='width=640'></head>";
 assert.equal(ensureViewport(custom),custom);
});
