import assert from "node:assert/strict";
import test from "node:test";
import { rememberCheckoutNext, takeCheckoutNext, trustedCheckoutNext } from "../src/lib/checkout-intent.ts";

test("only an exact, same-site checkout plan is eligible to resume", () => {
  const path = "/app/billing?plan=starter";
  assert.equal(trustedCheckoutNext(path), path);
  for (const bad of ["https://kikoa.dev/app/billing?plan=starter", "//evil.example/app/billing?plan=starter",
    "/app/billing?plan=starter&next=https://evil.example", "/app/billing?payment=123", "/app/billing?plan=../starter",
    "/app/billing?plan=starter#other", "/app/billing?plan=starter%26bad", "/app/billing?plan=", "/app/billing?plan=a".repeat(5)]) {
    assert.equal(trustedCheckoutNext(bad), null);
  }
});

test("Starter returns to checkout once and only for the same verified account", () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => { memory.set(k, v); },
    removeItem: (k: string) => { memory.delete(k); },
  };
  const path = "/app/billing?plan=starter";
  rememberCheckoutNext(storage, path, "signup-owner", 1000);
  assert.equal(takeCheckoutNext(storage, "different-user", 1100), null);
  assert.equal(takeCheckoutNext(storage, "signup-owner", 1200), path);
  assert.equal(takeCheckoutNext(storage, "signup-owner", 1300), null);
  rememberCheckoutNext(storage, path, "signup-owner", 1000);
  assert.equal(takeCheckoutNext(storage, "signup-owner", 1001 + 24 * 60 * 60_000), null);
});
