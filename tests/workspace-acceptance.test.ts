import test from "node:test";
import assert from "node:assert/strict";
import {resolveMode} from "../src/lib/message-mode.ts";
import {component,workflows} from "../src/lib/workflows.ts";
import {pieces,patchPiece} from "../src/lib/visual.ts";
import {schedule,chooseModel,conciseRequest} from "../server/ai/policy.ts";
import {transformWithOxc} from "vite";
const areas=["duka","booking","CRM","shule","billing","feed","chat","video","ripoti","hesabu"];
for(const area of areas)for(const [text,expected] of [
 ["Nieleze jinsi ya kufanya "+area,"ask"], ["How does "+area+" work?","ask"],
 ["Ongeza "+area+" lakini usibadilishe code","ask"], ["Do not deploy "+area,"ask"],
 ["Andaa mpango wa "+area,"plan"], ["Plan the "+area+" screen","plan"],
 ["Please add "+area+" filters","edit"],["Tafadhali rekebisha "+area,"edit"],
 ["Update "+area+" in the dashboard","edit"],["Weka "+area+" kwenye menyu","edit"]
])test("routing · "+text,()=>assert.equal(resolveMode(text),expected));

for(const w of workflows)for(const fmt of ["React","Next.js","Expo"] as const)test(w[0]+" · "+fmt,async()=>{
  const code=component(w,fmt);
  const check=await transformWithOxc(code,"App.jsx");
  assert.match(check.code,/function App/);
  assert.ok(code.includes(w[0])&&code.includes(w[1]));
  assert.equal(code.includes("react-native"),fmt==="Expo");
  assert.equal(code.startsWith('"use client"'),fmt==="Next.js");
});
test("visual edit escapes markup, ignores scripts, attributes and comments, targets a single occurrence",()=>{
  const src='<head><title>Demo</title></head><!-- <p>no</p> --><script>const x="<p>No</p>"</script><p>yes</p><p title="two > one" style="display:block">yes</p>';
  const list=pieces(src);assert.equal(list.length,2);
  const result=patchPiece(src,list[1],"<img>&","#aa00ff",16);
  assert.ok(result.endsWith('<p>yes</p><p title="two > one" style="display:block;color:#aa00ff;font-size:16px;">&lt;img&gt;&amp;</p>'));
  assert.throws(()=>patchPiece(src,list[0],null,"red;display:none",0));
  assert.throws(()=>patchPiece("other",list[0],"New","",18));
});
test("all steps preserved even at the configured task ceiling",()=>{
 const steps=Array.from({length:15},(_,i)=>({title:"Step "+i,files:[i+".js"]}));
 assert.deepEqual(schedule(steps,8).flatMap(s=>s.files),steps.flatMap(s=>s.files));
 assert.throws(()=>schedule([],2));
});
test("short responses use only price-bounded models from the same provider",()=>{
 const endpoints:any={review:{model:"a",provider:"anthropic",maxOutputTokens:3000},retrieval:{model:"b",provider:"anthropic",maxOutputTokens:600}};
 const rates={a:{input:3,output:5},b:{input:1,output:2}};
 const ask={route:"review" as const,shortAnswer:conciseRequest("Jibu kwa ufupi")};
 assert.equal(chooseModel(ask,endpoints,rates).model,"b");
 assert.equal(chooseModel({...ask,images:[1]},endpoints,rates).model,"a");
 assert.equal(chooseModel(ask,endpoints,{}).model,"a");
 endpoints.retrieval.provider="openai";
 assert.equal(chooseModel(ask,endpoints,rates).model,"a");
});
import {completeBlocks} from "../server/ai/policy.ts";
test("interrupted multi-file changes cannot apply the first file alone",()=>{
 const block='<<<FILE path="a.js">>>ok<<<END FILE>>>';
 assert.equal(completeBlocks(block),true);
 assert.equal(completeBlocks(block+'<<<FILE path="index.html">>>text'),false);
 assert.equal(completeBlocks(block+'<<<PATCH path="b.js">>><<<FIND>>>x<<<END PATCH>>>'),false);
});
