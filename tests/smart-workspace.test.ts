import test from "node:test";
import assert from "node:assert/strict";
import { resolveMode } from "../src/lib/message-mode.ts";
import { socialFeatures } from "../server/engine/social.ts";
import { rankPaths, limitedOutput } from "../server/engine/context.ts";

for(const [request,expected] of [
  ["Je, ninaweza kuongeza malipo?", "ask"], ["Hii project imefikia wapi", "ask"],
  ["Nipe mpango wa malipo","plan"], ["Plan a new dashboard","plan"],
  ["Tafadhali ongeza button ya malipo","edit"], ["Please update my logo","edit"],
  ["Change the logo?","ask"], ["Show me what is missing","ask"],
  ["Rekebisha menu lakini usibadilishe chochote bado","ask"],
  ["Do not change the project","ask"]
]) test(request,()=>assert.equal(resolveMode(request),expected));
test("manual modes cannot override a direct read-only instruction",()=>{
  assert.equal(resolveMode("Usibadilishe code","edit"),"ask");
  assert.equal(resolveMode("Add payment","ask"),"ask");
  assert.equal(resolveMode("Change theme","plan"),"plan");
});
test("multi-feature brief",()=>assert.deepEqual(socialFeatures("Nataka app kama WhatsApp au Telegram au Twitter au Instagram"),["chat","feed","media"]));
test("negative brief",()=>assert.deepEqual(socialFeatures("Sitaki app kama WhatsApp, ninataka duka"),[]));
test("negative English brief",()=>assert.deepEqual(socialFeatures("Build a shop, not an app like Instagram"),[]));
test("Swahili instant messages",()=>assert.deepEqual(socialFeatures("Nijengee programu ya kutuma ujumbe wa papo kwa papo"),["chat"]));
test("local retrieval prioritises named files",()=>{
  assert.equal(rankPaths({"index.html":"home","orders.js":"orders"},"Fix orders.js")[0],"orders.js");
});
test("only output limits qualify for compact retry",()=>{
  assert.ok(limitedOutput(new Error("Model output hit the token limit before finishing.")));
  assert.ok(!limitedOutput(new Error("quota exceeded")));
});
