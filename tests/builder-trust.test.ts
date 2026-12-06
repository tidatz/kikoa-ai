import test from "node:test";
import assert from "node:assert/strict";
import { applyOps } from "../server/engine/files.ts";
import { summarize, type Check } from "../server/engine/qa.ts";

const limits = { maxFiles: 10, maxBytes: 1000 };
const fixture = () => {
  const calls: [string, unknown?][] = [];
  const tx = {
    select: () => ({ from: () => ({ where: () => ({
      orderBy: async () => [{ path: "original.html", content: "Original" }],
    }) }) }),
    delete: () => ({ where: async () => { calls.push(["delete"]); } }),
    insert: () => ({ values: (value: unknown) => ({ onConflictDoUpdate: async () => { calls.push(["write", value]); } }) }),
    update: () => ({ set: () => ({ where: async () => { calls.push(["update"]); } }) }),
  } as unknown as Parameters<typeof applyOps>[0];
  return { tx, calls };
};

test("failed generated file operations persist none of that step", async () => {
  const { tx, calls } = fixture();
  await assert.rejects(applyOps(tx, "project", [
    { op: "delete", path: "original.html" },
    { op: "write", path: "new.html", content: "New" },
    { op: "patch", path: "missing.html", edits: [{ find: "a", replace: "b" }] },
  ], limits, { requireAll: true }), /No changes from this step were saved/);
  assert.deepEqual(calls, []);
});

test("write followed by delete persists the final state only", async () => {
  const { tx, calls } = fixture();
  await applyOps(tx, "project", [
    { op: "write", path: "original.html", content: "New" },
    { op: "delete", path: "original.html" },
  ], limits, { requireAll: true });
  assert.deepEqual(calls, [["delete"], ["update"]]);
});

test("code passing does not mark a skipped browser workflow as verified", () => {
  const make = (id: string, status: Check["status"], critical: boolean): Check => ({ id, name: id, status, critical, detail: "" });
  const code = make("syntax", "passed", true), browser = make("browser_e2e", "skipped", false);
  assert.equal(summarize([code, browser]).status, "partial");
  assert.match(summarize([code, browser]).summary, /Browser workflows not tested/);
  assert.equal(summarize([code, { ...browser, status: "passed" }]).status, "passed");
  assert.equal(summarize([{ ...code, status: "failed" }, browser]).status, "failed");
});
