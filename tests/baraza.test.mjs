import test from "node:test";
import assert from "node:assert/strict";
import { barazaFiles } from "../server/engine/baraza.ts";
import { starterSource } from "../src/lib/starter-source.ts";
import { ENTRY_TEMPLATES } from "../src/lib/entry-templates.ts";
import { socialFeatures } from "../server/engine/social.ts";
import { runStaticChecks } from "../server/engine/qa.ts";

test("copied project contains a working set of file references and social signals",()=>{
  const social = socialFeatures(ENTRY_TEMPLATES.find(t=>t.id==="baraza").idea);
  assert.deepEqual(social.sort(),["chat","feed"]);
  const files = barazaFiles();
  assert.doesNotMatch(files["baraza.js"],/const demo=true/);
  const failures = runStaticChecks(files,{profile:"static-supabase",social}).filter(c=>c.critical && c.status!=="passed");
  assert.deepEqual(failures,[]);
});
test("gallery keeps demo credentials and writes offline",()=>{
  const preview = starterSource("baraza");
  assert.match(preview,/demo=true/);
  assert.doesNotMatch(preview,/https:|kikoa.config.js/);
});
test("all gallery templates still render standalone HTML",()=>{
  for(const t of ENTRY_TEMPLATES) assert.match(starterSource(t.id),/<!doctype html>/i);
});

test("offline gallery code does not require a production database binding", async()=>{
  const {projectTemplateContracts}=await import("../server/engine/template-contracts.ts");
  const project={id:"visual",settings:{starter:{id:"baraza",backend:"none"}}};
  assert.deepEqual(projectTemplateContracts(project,{"index.html":starterSource("baraza")}),[]);
  assert.equal(projectTemplateContracts(project,barazaFiles())[0]?.id,"baraza");
});
