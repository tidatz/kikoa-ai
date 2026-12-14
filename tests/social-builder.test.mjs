import test from "node:test";
import assert from "node:assert/strict";
import { socialFeatures, socialGuidance, requireSocialBackend } from "../server/engine/social.ts";
import { assessPlannedProfile } from "../server/engine/registry.ts";
import { runStaticChecks } from "../server/engine/qa.ts";

for (const [idea, expected] of [
  ["Nitengenezee app kama WhatsApp", ["chat"]],
  ["application kama Telegram", ["chat"]],
  ["build an app like Twitter", ["feed"]],
  ["app kama Twiter", ["feed"]],
  ["app kama Instagram", ["feed","media"]],
  ["app ya mawasiliano, kutuma picha", ["chat","media"]],
  ["shop with WhatsApp link", []], ["Instagram landing page", []],
  ["chat app UI only", []], ["app kama Telegram bila database", []], [null, []]
]) test(String(idea), () => {
  const features = socialFeatures(idea);
  assert.deepEqual(features, expected);
  const req = {data:{entities:["profile"]}};
  requireSocialBackend(req, features);
  assert.deepEqual(req.data.entities, ["profile"]);
  assert.equal(!!req.auth?.required, !!expected.length);
  assert.equal(!!socialGuidance(features), !!expected.length);
  const profiles = ["static-web","static-supabase"].map(id => ({id,usable:true}));
  assert.equal(!!assessPlannedProfile(profiles,"static-web",req,{}).reason, !!expected.length);
  assert.equal(assessPlannedProfile(profiles,"static-supabase",req,{}).id, "static-supabase");
});

const sql = "create table posts(id int); alter table posts enable row level security; create policy own on posts for select using(false);";
const js = "db.auth.getUser(); db.from('posts').insert({});";
function checks(social, source=js, migration=sql) {
  return runStaticChecks({"index.html":"<!doctype html><html><body></body></html>","app.js":source,"supabase/migrations/0001_app.sql":migration}, {profile:"static-supabase",social});
}
const signal = (...args) => checks(...args).find(c=>c.id==="social_backend");
test("ordinary project unaffected",()=>assert.equal(signal([]),undefined));
test("empty migration and mock client fail",()=>assert.match(signal(["feed"],"","select 1;").detail,/tables.*\n.*Auth.*\n.*write/));
test("feed signals",()=>assert.equal(signal(["feed"]).status,"passed"));
test("chat needs incoming messages",()=>assert.match(signal(["chat"]).detail,/incoming/));
test("subscription detected",()=>assert.equal(signal(["chat"],js+" channel.subscribe();").status,"passed"));
test("media requires storage",()=>assert.match(signal(["media"]).detail,/uploads/));
test("storage detected",()=>assert.equal(signal(["media"],js+" bucket.upload(path,file);").status,"passed"));
test("posts policy cannot cover post",()=>assert.equal(checks([],js,sql+" create table post(id int); alter table post enable row level security;").find(c=>c.id==="sql_rls").status,"failed"));
