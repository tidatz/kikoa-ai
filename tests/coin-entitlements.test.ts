import { test } from "node:test";
import assert from "node:assert/strict";
import { entitlements, hasFeature, isPlanConfigured, type Plan } from "../server/billing/entitlements.ts";

const plan = (id: string, overrides: Partial<Plan> = {}) => ({
  id, priceTzs: id === "free" ? 0 : 15000, monthlyCredits: null, dailyCap: null,
  features: ["ai_builder"], graceDays: 0, ...overrides,
} as Plan);

test("checkout only needs a positive paid monthly grant, never a spending cap", () => {
  assert.equal(isPlanConfigured(plan("free")), true);
  assert.equal(isPlanConfigured(plan("starter", { dailyCap: 6 })), false);
  assert.equal(isPlanConfigured(plan("starter", { monthlyCredits: 0 })), false);
  assert.equal(isPlanConfigured(plan("starter", { monthlyCredits: 30 })), true);
});

test("paid monthly grants and legacy caps do not set usage ceilings or alter features", async () => {
  const free = plan("free");
  const starter = plan("starter", { monthlyCredits: 30, dailyCap: 6, features: ["ai_builder", "database"] });
  const sub = { planId: "starter", status: "active", currentPeriodEnd: new Date(Date.now() + 60_000) };
  const tx = { select: () => ({ from: () => {
    const selected = [free, starter];
    return Object.assign(Promise.resolve(selected), { where: () => Promise.resolve([sub]) });
  } }) };
  const current = await entitlements(tx, "fixture-account");
  assert.equal(current.plan.id, "starter");
  assert.equal(current.plan.monthlyCredits, 30);
  assert.equal(current.dailyCap, null);
  assert.equal(current.monthlyCap, null);
  assert.equal(hasFeature(current, "database"), true);
  assert.equal(hasFeature(current, "github_sync"), false);
});
