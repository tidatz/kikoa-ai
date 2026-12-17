import { test } from "node:test";
import assert from "node:assert/strict";
import { netlifyCandidateUrl, releaseStagedNetlify, verifyExternalArtifact } from "../server/infra/external-release.ts";

const id = "6b212fb9800b36997acbba32";
test("only the unique provider permalink is accepted, not the observed mutable branch URL", () => {
  assert.equal(netlifyCandidateUrl(id,`https://${id}--kikoa-ai.netlify.app/`),`https://${id}--kikoa-ai.netlify.app`);
  for (const url of ["https://main--kikoa-ai.netlify.app","https://kikoa.site",`https://${id}--kikoa-ai.netlify.app.attacker.invalid`, `http://${id}--kikoa-ai.netlify.app`])
    assert.throws(()=>netlifyCandidateUrl(id,url),/immutable/);
});
test("successful neighboring site or stale alias fails content verification",async()=>{
  const called:string[]=[];
  await assert.rejects(verifyExternalArtifact("https://preview.example","new",async(url,init)=>{
    called.push(String(url));assert.equal(init?.redirect,"error");
    return new Response("old artifact",{status:200});
  }),/exact staged artifact/);
  assert.deepEqual(called,["https://preview.example/","https://preview.example/kikoa-release-new.txt"]);
});
test("candidate exact marker and root have to pass",async()=>{
  await verifyExternalArtifact("https://preview.example","new",async url=>new Response(String(url).endsWith(".txt")?"new":"ok"));
  await assert.rejects(verifyExternalArtifact("https://preview.example","new",async()=>new Response("absent",{status:404})),/404/);
});
function fixture(initial:string|null="old"){
  let current=initial;
  const log:string[]=[];
  const live=()=>current?{id:current,url:"https://live.example"}:null;
  const deps={
    siteId:"site",
    readCurrent:async()=>{log.push("current:"+current);return live();},
    stage:async()=>{log.push("stage");return {id:"new",siteId:"site",url:"https://preview.example",logs:[]};},
    recordStage:async()=>{log.push("record");},
    verify:async(url:string)=>{log.push("verify:"+url);},
    reauthorize:async()=>{log.push("reauthorize");},
    promote:async(id:string)=>{log.push("promote:"+id);current=id;},
    waitFor:async(id:string)=>{log.push("wait:"+id);assert.equal(current,id);return live()!;},
  };
  return {deps,log,setCurrent:(id:string)=>current=id,live};
}
test("check exact staged revision, reauthorize, then promote and verify the public alias",async()=>{
  const {deps,log}=fixture();
  assert.equal((await releaseStagedNetlify(deps)).url,"https://live.example");
  assert.deepEqual(log,["current:old","stage","record","verify:https://preview.example","reauthorize","current:old","promote:new","wait:new","verify:https://live.example"]);
});
test("no previous public revision: no staging or writes",async()=>{
  const {deps,log}=fixture(null);
  await assert.rejects(releaseStagedNetlify(deps),/published revision/);
  assert.deepEqual(log,["current:null"]);
});
test("failed candidate check or withdrawn authorization cannot publish",async()=>{
  for (const phase of ["verify","reauthorize"] as const){
    const {deps,log}=fixture();
    deps[phase]=async()=>{throw new Error("stop");};
    await assert.rejects(releaseStagedNetlify(deps),/stop/);
    assert.equal(log.some(l=>l.startsWith("promote:")),false);
  }
});
test("concurrent provider release before promotion prevents any promotion",async()=>{
  const {deps,log,setCurrent}=fixture();
  deps.reauthorize=async()=>{setCurrent("concurrent");};
  await assert.rejects(releaseStagedNetlify(deps),/production changed/);
  assert.equal(log.some(l=>l.startsWith("promote:")),false);
});
test("failed public verification restores the previous verified provider state",async()=>{
  const {deps,log,live}=fixture();
  deps.verify=async url=>{if(url.includes("live"))throw Error("bad live content");};
  await assert.rejects(releaseStagedNetlify(deps),/previous revision was restored/);
  assert.deepEqual(log.filter(l=>l.startsWith("promote:")),["promote:new","promote:old"]);
  assert.equal(live()?.id,"old");
});
test("failed confirmation never rolls over an unrelated release",async()=>{
  const {deps,log,setCurrent}=fixture();
  deps.waitFor=async()=>{setCurrent("outside");throw Error("unexpected publish");};
  await assert.rejects(releaseStagedNetlify(deps),/Check the published revision/);
  assert.deepEqual(log.filter(l=>l.startsWith("promote:")),["promote:new"]);
});
test("a candidate outside the approved provider site cannot be published",async()=>{
  const {deps,log}=fixture();
  deps.stage=async()=>({id:"new",siteId:"other-site",url:"https://preview.example",logs:[]});
  await assert.rejects(releaseStagedNetlify(deps),/approved Netlify site/);
  assert.deepEqual(log,["current:old"]);
});
test("published pointer proof uses the provider permalink without fetching the customer’s custom domain",async()=>{
  const {deps,log}=fixture();
  deps.waitFor=async id=>({id,url:"https://customer.example",verificationUrl:"https://immutable.netlify.app"});
  assert.equal((await releaseStagedNetlify(deps)).url,"https://customer.example");
  assert.ok(log.includes("verify:https://immutable.netlify.app"));
  assert.ok(!log.includes("verify:https://customer.example"));
});
