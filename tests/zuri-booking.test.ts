import test from "node:test";
import assert from "node:assert/strict";
import { zuriBookingFiles, ZURI_MIGRATION } from "../server/engine/zuri-booking.ts";
import { runStaticChecks } from "../server/engine/qa.ts";
import { starterSource } from "../src/lib/starter-source.ts";

test("gallery remains non-submitting while copied Zuri starter includes backend files", () => {
  const preview = starterSource("zuri"), copy = zuriBookingFiles();
  assert.doesNotMatch(preview, /booking\.js|Send booking request/);
  assert.match(copy["index.html"], /Send booking request/);
  assert.match(copy["booking.js"], /\.\/kikoa\.config\.js/);
  assert.match(copy[ZURI_MIGRATION], /enable row level security/i);
  assert.match(copy[ZURI_MIGRATION], /revoke all on public\.zuri_booking_requests from public, anon, authenticated/i);
  assert.deepEqual(runStaticChecks(copy, { profile: "static-supabase" }).filter(c => c.critical && c.status === "failed"), []);
});
