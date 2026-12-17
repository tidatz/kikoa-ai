import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deploymentChecks, summarize } from "../server/engine/qa.ts";
import { requiresReleaseReview, REVIEW_CASES } from "../src/lib/release-review.ts";
import { releaseContentFingerprint, readyReleaseDatabase, reviewForPreview, previewMarker, reviewMarker,
  readManualReview, manualReviewFingerprint, productionMarker, productionFingerprint } from "../server/infra/application-release.ts";
import { migrationFiles } from "../server/infra/migration-guard.ts";

const projectId = randomUUID(), versionId = randomUUID(), previewId = randomUUID();
const devId = randomUUID(), prodId = randomUUID(), reviewer = "owner-example";
const db = (id:string, environment:string, externalRef:string) => ({id, projectId, environment, externalRef, provider:"supabase", status:"active",
  apiUrl:`https://${externalRef}.supabase.co`, anonKey:"sb_publishable_localfixture00000000", verifiedAt:new Date()});
const development = db(devId,"development","abcdefghijklmnopqrst"), production = db(prodId,"production","zyxwvutsrqponmlkjihg");
const migrations = {"supabase/migrations/0001_records.sql":"create table records(id int primary key); alter table records enable row level security; create policy member_read on records for select to authenticated using (false);"};
const files = {...migrations, "index.html":'<html lang="sw"><title>Records</title><p>Read only</p></html>'};
const rows = [development, production];
const ledger = [devId,prodId].flatMap(databaseId=>migrationFiles(files).map(({name,checksum})=>({databaseId,name,checksum,status:"applied"})));
const candidate = {projectId,versionId,profile:"static-supabase",spec:{id:randomUUID(),requirements:{data:{persistenceRequired:true}}},files};
const content = releaseContentFingerprint(candidate), cases = REVIEW_CASES.map(c=>c.id);
const preview = {id:previewId,projectId,versionId,status:"live",provider:"kikoa",environment:"preview",verifiedAt:new Date(),url:"https://example.invalid/preview",
  logs:[previewMarker(content,"a".repeat(64))]};
const expected = {actorId:reviewer,projectId,versionId,content,provider:"kikoa"};

test("no backend release restriction for ordinary websites", () => {
  assert.equal(requiresReleaseReview("static-web",{status:"approved",architecture:{techProfile:"static-web"}},["index.html"]),false);
  assert.equal(requiresReleaseReview("static-web",{status:"approved",architecture:{techProfile:"static-web"}},Object.keys(files)),true);
  assert.equal(requiresReleaseReview("vite-react",{status:"approved",requirements:{auth:{required:true}},architecture:{techProfile:"vite-react"}}),true);
});
test("publish applies linked backend and required-page checks from the approved spec", () => {
  const result = summarize(deploymentChecks(files,"static-supabase",{data:{persistenceRequired:true},auth:{required:true},pages:[{name:"Reception",path:"reception.html"}]}));
  assert.deepEqual(result.failedCritical.map(x=>x.id),["requirements","backend_wiring"]);
});
test("requires a complete manual review on the exact prepared preview, not HTTP alone", () => {
  for (const p of [{...preview,logs:[]},{...preview,versionId:randomUUID()},{...preview,projectId:randomUUID()},
    {...preview,environment:"production"},{...preview,provider:"netlify"},{...preview,verifiedAt:null},{...preview,status:"failed"}])
    assert.throws(()=>reviewForPreview(p,expected,cases),/fresh backend preview/);
  assert.throws(()=>reviewForPreview(preview,expected,cases.slice(1)),/every manual/);
  assert.throws(()=>reviewForPreview(preview,expected,Array(cases.length).fill("write")),/every manual/);
  assert.throws(()=>reviewForPreview(preview,expected,cases,"b".repeat(64)),/fresh backend preview/);
  assert.throws(()=>reviewForPreview(preview,{...expected,content:releaseContentFingerprint({...candidate,spec:{}})},cases),/fresh backend preview/);
  const receipt=reviewForPreview(preview,expected,cases);
  assert.deepEqual(readManualReview([reviewMarker(receipt)]),receipt);
  assert.equal(manualReviewFingerprint(["HTTP 200"]),null);
  assert.equal(productionFingerprint([productionMarker("a".repeat(64))]),"a".repeat(64));
});
test("a separate verified database and exact migration history are mandatory, even outside templates", () => {
  assert.throws(()=>readyReleaseDatabase([development],ledger,projectId,files,"production"),/separate production database/);
  assert.throws(()=>readyReleaseDatabase([production],ledger,projectId,files,"production"),/separate development database/);
  assert.throws(()=>readyReleaseDatabase([development,{...production,externalRef:development.externalRef,apiUrl:development.apiUrl}],ledger,projectId,files,"production"),/separate production database/);
  assert.throws(()=>readyReleaseDatabase(rows,ledger.filter(row=>row.databaseId!==prodId),projectId,files,"production"),/exact checkpoint migrations/);
  assert.throws(()=>readyReleaseDatabase(rows,[...ledger,{...ledger[0],databaseId:prodId,name:"extra.sql"}],projectId,files,"production"),/exact checkpoint migrations/);
  const before=readyReleaseDatabase(rows,ledger,projectId,files,"production");
  const after=readyReleaseDatabase([development,{...production,anonKey:"sb_publishable_otherpublickey00000000"}],ledger,projectId,files,"production");
  assert.notEqual(before.fingerprint,after.fingerprint);
  assert.equal(before.config.url,production.apiUrl);
});
