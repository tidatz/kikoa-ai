import test from "node:test";
import assert from "node:assert/strict";
import {
  configuredPublishBase, HOST_KIND_HEADER, HOST_PROJECT_HEADER, isHostOrChild, isProviderHostname,
  normalHostname, publishedHostForSlug, publishedSlugForHost, verifyPublishedSite,
} from "../server/infra/hosted-domains.ts";

test("wildcard addresses are opt-in, one level only, and don't claim provider namespaces", () => {
  for (const flag of [undefined, "false", "TRUE"]) assert.equal(configuredPublishBase("sites.kikoa.example", flag), null);
  for (const base of ["*.sites.kikoa.example", "netlify.app", "team.vercel.app", "kikoa.example", "https://sites.kikoa.example"]) {
    assert.equal(configuredPublishBase(base, "true"), null);
  }
  const base = configuredPublishBase(" Sites.Kikoa.Example. ", "true");
  assert.equal(base, "sites.kikoa.example");
  assert.equal(publishedHostForSlug("mama-ntilie", base), "mama-ntilie.sites.kikoa.example");
  assert.equal(publishedHostForSlug("bad.multipart", base), null);
  assert.equal(publishedSlugForHost("mama-ntilie.sites.kikoa.example", base), "mama-ntilie");
  assert.equal(publishedSlugForHost("extra.mama-ntilie.sites.kikoa.example", base), null);
  assert.equal(publishedSlugForHost("sites.kikoa.example", base), null);
  assert.equal(isHostOrChild("mysites.kikoa.example", base), false);
  assert.equal(isHostOrChild("one.sites.kikoa.example", base), true);
  assert.equal(isProviderHostname("project.netlify.app"), true);
  assert.equal(isProviderHostname("notnetlify.app"), false);
  assert.equal(normalHostname("www.-example.co.tz"), null);
  assert.equal(normalHostname("example.co.tz"), "example.co.tz");
});

test("published URL verification demands HTTPS and an exact KIKOA project marker", async () => {
  const expected = { kind: "wildcard", projectId: "known-project" } as const;
  const goodUrl = "https://mama-ntilie.sites.kikoa.example/";
  const good = (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), goodUrl);
    assert.equal(init?.method, "HEAD");
    assert.equal(init?.redirect, "manual");
    return new Response(null, { status: 200, headers: { [HOST_KIND_HEADER]: "wildcard", [HOST_PROJECT_HEADER]: expected.projectId } });
  }) as typeof fetch;
  assert.deepEqual(await verifyPublishedSite(goodUrl, expected, good), { ok: true, status: 200 });
  const wrong = (async () => new Response(null, { status: 200, headers: { [HOST_KIND_HEADER]: "wildcard", [HOST_PROJECT_HEADER]: "wrong-project" } })) as typeof fetch;
  assert.equal((await verifyPublishedSite(goodUrl, expected, wrong)).ok, false);
  const redirect = (async () => new Response(null, { status: 302, headers: { location: goodUrl, [HOST_KIND_HEADER]: "wildcard", [HOST_PROJECT_HEADER]: expected.projectId } })) as typeof fetch;
  assert.equal((await verifyPublishedSite(goodUrl, expected, redirect)).ok, false);
  assert.equal((await verifyPublishedSite("http://mama-ntilie.sites.kikoa.example", expected, good)).status, 0);
});
