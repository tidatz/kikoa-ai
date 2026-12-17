import test from "node:test";
import assert from "node:assert/strict";
import { assessPlannedProfile, availableProfiles } from "../server/engine/registry.ts";
const profiles = availableProfiles([]);
test("unavailable stacks do not silently fall back to a frontend", () => {
  for (const stack of ["expo-mobile", "vite-react", "unrecognized"]) {
    assert.match(assessPlannedProfile(profiles, stack, {}, {}).reason ?? "", /No build was started/);
  }
});
test("frontend-only is refused for required authentication, database or payments", () => {
  for (const requirements of [{ auth: { required: true } }, { data: { persistenceRequired: true } }, { payments: { required: true } }]) {
    assert.match(assessPlannedProfile(profiles, "static-web", requirements, {}).reason ?? "", /needs a backend/);
  }
  assert.match(assessPlannedProfile(profiles, "static-web", {}, { database: { required: true } }).reason ?? "", /needs a backend/);
});
test("legitimate static and Supabase builds remain available", () => {
  assert.equal(assessPlannedProfile(profiles, "static-web", {}, {}).id, "static-web");
  assert.equal(assessPlannedProfile(profiles, "static-supabase", { auth: { required: true } }, {}).id, "static-supabase");
});
test("a React frontend sandbox is not represented as a full-stack runtime", () => {
  const sandboxProfiles = availableProfiles(["vercel_sandbox"]);
  assert.match(assessPlannedProfile(sandboxProfiles, "vite-react", {auth:{required:true}}, {}).reason ?? "", /Supabase web profile/);
  assert.equal(assessPlannedProfile(sandboxProfiles, "vite-react", {}, {}).id, "vite-react");
});
