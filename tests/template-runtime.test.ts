import test from "node:test";
import assert from "node:assert/strict";
import { createTemplateRuntimeReceipt, templateRuntimeSource, verifyTemplateRuntime } from "../server/infra/template-runtime.ts";
import { deployProjectTemplateRuntime, runtimeDeploymentForm, verifyProjectTemplateRuntime } from "../server/infra/template-runtime-provider.ts";
import { runtimeFixture, metadata, clock, healthFor } from "./template-guard-fixtures.ts";

test("runtime fingerprint covers every local helper and the exact supported function config", () => {
  const f = runtimeFixture(), original = templateRuntimeSource(f.files);
  for (const path of ["supabase/functions/payline/index.ts", "supabase/functions/payline/handler.ts", "supabase/functions/_shared/helper.ts"]) {
    const changed = templateRuntimeSource({ ...f.files, [path]: (f.files[path] ?? "") + "\n// changed" });
    assert.notEqual(changed.sourceHash, original.sourceHash);
  }
  assert.notEqual(templateRuntimeSource({ ...f.files, "supabase/config.toml": f.files["supabase/config.toml"] + "\n# changed" }).configHash, original.configHash);
  for (const config of ["", "[functions.payline]\nverify_jwt = true", "[functions.payline]\nverify_jwt = false\nverify_jwt = true", "[functions.other]\nverify_jwt = false",
    "[functions.payline]\nverify_jwt = false\nentrypoint = './other.ts'", "[functions.payline]\nverify_jwt = false\nimport_map = './imports.json'",
    "[functions.payline]\nverify_jwt = false\nenabled = false"]) {
    assert.throws(() => templateRuntimeSource({ ...f.files, "supabase/config.toml": config }));
  }
  for (const path of ["supabase/functions/.env", "supabase/functions/../secret.ts", "supabase/functions/payline/.private"]) {
    assert.throws(() => templateRuntimeSource({ ...f.files, [path]: "secret" }));
  }
});

test("missing, edited or wrong-environment receipt fails before any provider request", async () => {
  const f = runtimeFixture(); let calls = 0;
  const adapters = { metadata: async () => { calls++; return metadata; }, health: async () => { calls++; return {}; } };
  for (const receipt of [null, {}, { ...f.receipt, databaseId: "other" }, { ...f.receipt, environment: "development" },
    { ...f.receipt, sourceHash: "0".repeat(64) }, { ...f.receipt, configHash: "0".repeat(64) }, { ...f.receipt, verifyJwt: true }]) {
    assert.equal((await verifyTemplateRuntime({ ...f.runtimeInput, receipt }, adapters)).evidence, null);
  }
  assert.equal((await verifyTemplateRuntime({ ...f.runtimeInput, files: { ...f.files, "supabase/functions/payline/handler.ts": "changed" } }, adapters)).evidence, null);
  assert.equal(calls, 0);
});

test("runtime verification binds two live metadata reads and nonce health to exact deployment", async () => {
  const f = runtimeFixture();
  const good = { metadata: async () => metadata, health: async (receipt: typeof f.receipt, probe: string) => healthFor(receipt, probe), now: () => clock, probe: () => "probe-fixture" };
  assert.deepEqual((await verifyTemplateRuntime(f.runtimeInput, good)).evidence, f.evidence);
  for (const badMetadata of [{ ...metadata, version: 8 }, { ...metadata, id: "another" }, { ...metadata, ezbr_sha256: "e".repeat(64) }, { ...metadata, verify_jwt: true }, { ...metadata, status: "REMOVED" }]) {
    assert.equal((await verifyTemplateRuntime(f.runtimeInput, { ...good, metadata: async () => badMetadata })).evidence, null);
  }
  let reads = 0;
  assert.equal((await verifyTemplateRuntime(f.runtimeInput, { ...good, metadata: async () => ++reads === 1 ? metadata : { ...metadata, version: 8 } })).evidence, null);
  for (const change of [{ probe: "stale" }, { projectRef: "other" }, { deploymentId: "wrong" }, { contractVersion: 2 }, { checks: { database: true, providerConfigured: false, webhookConfigured: true } }]) {
    assert.equal((await verifyTemplateRuntime(f.runtimeInput, { ...good, health: async (receipt, probe) => ({ ...healthFor(receipt, probe), ...change }) })).evidence, null);
  }
  const failed = await verifyTemplateRuntime(f.runtimeInput, { ...good, metadata: async () => { throw new Error("Payline leaked super-private-token"); } });
  assert.equal(failed.evidence, null); assert.doesNotMatch(failed.error!, /super-private-token/);
});

test("receipt constructor accepts only active identifiable exact function revisions", () => {
  const f = runtimeFixture();
  const input = { templateId: "payline" as const, actorId: "owner", databaseId: f.database.id, projectRef: f.database.externalRef!, environment: "production" as const, files: f.files };
  for (const change of [{ status: "FAILED" }, { slug: "other" }, { version: 0 }, { version: 1.1 }, { ezbr_sha256: "missing" }, { verify_jwt: true }]) {
    assert.throws(() => createTemplateRuntimeReceipt({ ...input, metadata: { ...metadata, ...change } }));
  }
});

test("read-only runtime provider separates PAT from public health key and force-refreshes cached proof", async () => {
  const f = runtimeFixture(); const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const target = new URL(String(url)); calls.push(target.href);
    assert.equal(init?.method, "GET"); assert.equal(init?.redirect, "error"); assert.equal(init?.cache, "no-store");
    const headers = new Headers(init?.headers);
    if (target.hostname === "api.supabase.com") {
      assert.equal(target.pathname, `/v1/projects/${f.receipt.projectRef}/functions/payline`);
      assert.equal(headers.get("authorization"), "Bearer fixture-pat"); assert.equal(headers.has("apikey"), false);
      return Response.json(metadata);
    }
    assert.equal(target.hostname, `${f.receipt.projectRef}.supabase.co`);
    assert.equal(headers.get("apikey"), f.runtimeInput.publicKey); assert.equal(headers.has("authorization"), false);
    return Response.json(healthFor(f.receipt, target.searchParams.get("probe")!));
  };
  const options = { fetcher, credential: async () => "fixture-pat", now: () => clock };
  assert.ok((await verifyProjectTemplateRuntime(f.runtimeInput, options)).evidence); assert.equal(calls.length, 3);
  assert.ok((await verifyProjectTemplateRuntime(f.runtimeInput, options)).evidence); assert.equal(calls.length, 3);
  assert.ok((await verifyProjectTemplateRuntime(f.runtimeInput, { ...options, fresh: true })).evidence); assert.equal(calls.length, 6);
  const failure = await verifyProjectTemplateRuntime(f.runtimeInput, { ...options, fresh: true, fetcher: async () => Response.json({ message: "fixture-pat" }, { status: 403 }) });
  assert.equal(failure.evidence, null); assert.doesNotMatch(failure.error!, /fixture-pat/);
});

test("explicit runtime upload uses exact multipart sources and confirms the returned deployed revision", async () => {
  const f = runtimeFixture(); const form = runtimeDeploymentForm(f.files);
  assert.deepEqual(JSON.parse(String(form.get("metadata"))), { name: "payline", entrypoint_path: "supabase/functions/payline/index.ts", verify_jwt: false });
  for (const file of form.getAll("file") as File[]) assert.equal(await file.text(), f.files[file.name]);
  assert.equal(form.getAll("file").length, templateRuntimeSource(f.files).manifest.length);
  let calls = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls++; assert.equal(new URL(String(url)).hostname, "api.supabase.com"); assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-pat");
    if (calls === 1) {
      assert.equal(init?.method, "POST"); assert.ok(init?.body instanceof FormData);
      assert.equal(new Headers(init?.headers).has("content-type"), false, "fetch must generate the multipart boundary");
      assert.equal(String(url).endsWith("/functions/deploy?slug=payline"), true);
    } else assert.equal(init?.method, "GET");
    return Response.json(metadata);
  };
  const input = { actorId: "owner", projectRef: f.receipt.projectRef, files: f.files };
  assert.deepEqual(await deployProjectTemplateRuntime(input, { fetcher, credential: async () => "fixture-pat" }), metadata); assert.equal(calls, 2);
  let changedCalls = 0;
  await assert.rejects(deployProjectTemplateRuntime(input, { credential: async () => "fixture-pat", fetcher: async () => Response.json(++changedCalls === 1 ? metadata : { ...metadata, version: 8 }) }), /could not be verified/);
  await assert.rejects(deployProjectTemplateRuntime(input, { credential: async () => "fixture-pat", fetcher: async () => Response.json({ message: "fixture-pat PRIVATE" }, { status: 400 }) }), error => !String(error).includes("PRIVATE"));
});

test("runtime metadata and health share one deadline and stop immediately when it expires", async () => {
  const f = runtimeFixture(), controller = new AbortController(); const signals: AbortSignal[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    signals.push(init!.signal!);
    const target = new URL(String(url));
    return Response.json(target.hostname === "api.supabase.com" ? metadata : healthFor(f.receipt, target.searchParams.get("probe")!));
  };
  const verified = await verifyProjectTemplateRuntime(f.runtimeInput, { fresh: true, signal: controller.signal,
    credential: async () => "fixture-pat", fetcher, now: () => clock });
  assert.ok(verified.evidence); assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal === controller.signal));
  controller.abort(); let calls = 0;
  const expired = await verifyProjectTemplateRuntime(f.runtimeInput, { fresh: true, signal: controller.signal,
    credential: async () => { calls++; return "fixture-pat"; }, fetcher: async () => { calls++; return Response.json(metadata); } });
  assert.equal(expired.evidence, null); assert.equal(calls, 0);
  const inFlight = new AbortController();
  const timedOut = await verifyProjectTemplateRuntime(f.runtimeInput, { fresh: true, signal: inFlight.signal,
    credential: async () => "fixture-pat", fetcher: async (_url, init) => {
      calls++; assert.equal(init!.signal, inFlight.signal); inFlight.abort(); return new Promise<Response>(() => {});
    } });
  assert.equal(timedOut.evidence, null); assert.equal(calls, 1, "No health request starts after metadata exhausts the deadline");
});
