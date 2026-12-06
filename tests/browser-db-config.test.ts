import test from "node:test";
import assert from "node:assert/strict";
import { browserDbModule, selectBrowserDbConfig, isPublicSupabaseKey } from "../server/infra/browser-db-config.ts";
const jwt = (role: string) => `e30.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature`;
const dev = { environment:"development", status:"active", apiUrl:"https://aaaaaaaaaaaaaaaaaaaa.supabase.co", anonKey:jwt("anon") };
const prod = { environment:"production", status:"active", apiUrl:"https://bbbbbbbbbbbbbbbbbbbb.supabase.co", anonKey:"sb_publishable_abcdefghijklmnopqrstuvwxyz" };
test("production never falls back to development, and preview never falls forward to production", () => {
  assert.equal(selectBrowserDbConfig([dev], "production"), null);
  assert.equal(selectBrowserDbConfig([prod], "development"), null);
  assert.equal(selectBrowserDbConfig([dev,prod], "production")?.url, prod.apiUrl);
  assert.equal(selectBrowserDbConfig([dev,prod], "development")?.url, dev.apiUrl);
});
test("only Supabase-hosted endpoints and public credentials reach the browser", () => {
  assert.equal(isPublicSupabaseKey(jwt("service_role")), false);
  assert.equal(isPublicSupabaseKey("sb_secret_fakeNeverAllowed"), false);
  assert.equal(selectBrowserDbConfig([{...prod,anonKey:jwt("service_role")}], "production"), null);
  assert.equal(selectBrowserDbConfig([{...prod,apiUrl:"https://foreign.example"}], "production"), null);
  assert.equal(selectBrowserDbConfig([{...prod,status:"pending"}], "production"), null);
  assert.match(browserDbModule(selectBrowserDbConfig([prod], "production")), /sb_publishable_/);
  assert.match(browserDbModule(null), /SUPABASE_ANON_KEY = null/);
});
