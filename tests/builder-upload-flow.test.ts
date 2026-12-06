import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { prepareBuilderAttachments, stageBuilderUploads } from "../src/lib/builder-attachments.ts";
import { attachmentPath } from "../src/lib/attachment-limits.ts";
// The route module initializes the DB driver without querying it in this suite.
process.env.NETLIFY_DB_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ siteID: "fixture", token: "not-a-real-token", edgeURL: "https://blobs.example.invalid" })).toString("base64");
const { projectRoutes } = await import("../server/routes/projects.ts");
const { resolveReferences } = await import("../server/attachments.ts");
const h = new Hono().use("*", async (c, next) => {
  (c as any).set("user", { id: "user-fixture", email: "test@example.invalid", role: "user" });
  await next();
}).route("/api", projectRoutes);
h.onError((error, c) => c.json({ message: error.message }, ((error as any).status || 500)));

const folderFile = (path: string, contents = "let label = 'Tanzania';") => {
  const file = new File([contents], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
};

test("folder picker excludes hidden, generated, secret-named and unsupported files; preserves safe relative paths", () => {
  const path = "demo/src/new/Screen.tsx";
  const result = prepareBuilderAttachments({ source: "folder", files: [
    folderFile(path), folderFile("demo/README"), folderFile("demo/.env"),
    folderFile("demo/node_modules/pkg/index.js"), folderFile("demo/data/credentials.json"),
    folderFile("demo/archive.zip"), folderFile("demo/../outside.ts"),
    folderFile("demo/src/new/" + "a".repeat(120) + ".txt"),
  ] }, []);
  assert.deepEqual(result.files.map(file => file.name), [path, "demo/README"]);
  assert.equal(structuredClone(result.files[0]).name, path);
  assert.equal(result.files[0].type, "text/plain");
  assert.match(result.notes.join(" "), /skipped/);
  assert.equal(attachmentPath("dir/notes.txt"), "dir/notes.txt");
  assert.equal(attachmentPath("dir\\notes.txt"), null);
});

test("staging respects six files and per-request media limits with visible notes", async () => {
  const files = Array.from({ length: 8 }, (_, i) => folderFile(`demo/notes-${i}.txt`));
  const qualified = prepareBuilderAttachments({ source: "folder", files }, []);
  assert.equal(qualified.files.length, 6);
  assert.match(qualified.notes.join(" "), /six files/);
  const png = (i: number) => new File([new Uint8Array(2_100_000)], `design-${i}.png`, { type: "image/png" });
  const result = await stageBuilderUploads({ source: "images", files: [png(1), png(2)] }, [], async (file, path) => ({
    key: "test", name: path, size: file.size, kind: "image", type: file.type,
  }));
  assert.deepEqual(result.attachments.map(file => file.name), ["design-1.png"]);
  assert.match(result.notes.join(" "), /4 MB/);
});

test("authenticated upload HTTP route round-trips a relative source file into the project reference resolver", async (t) => {
  const saved = new Map<string, { body: ArrayBuffer; metadata: string }>();
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.host, "blobs.example.invalid", "test must never contact a real remote service");
    if (init?.method?.toUpperCase() === "PUT") {
      saved.set(url.pathname, {
        body: await new Response(init.body).arrayBuffer(),
        metadata: new Headers(init.headers).get("x-amz-meta-user") ?? "",
      });
      return new Response("");
    }
    const item = saved.get(url.pathname);
    return item ? new Response(item.body, { headers: { "x-amz-meta-user": item.metadata } }) : new Response(null, { status: 404 });
  });
  const form = new FormData();
  form.append("file", new File(["export const Label = () => <h1>Zanzibar</h1>;"], "Screen.tsx"));
  form.append("relativePath", "site/src/Screen.tsx");
  const response = await h.request("/api/uploads", { method: "POST", body: form });
  const uploaded = await response.json();
  assert.equal(response.status, 201, JSON.stringify(uploaded));
  assert.equal(uploaded.data.name, "site/src/Screen.tsx");
  const refs = await resolveReferences("user-fixture", [{ key: uploaded.data.key }]);
  assert.deepEqual(refs.references, [{ name: "site/src/Screen.tsx", text: "export const Label = () => <h1>Zanzibar</h1>;" }]);
  await assert.rejects(() => resolveReferences("other-tenant", [{ key: uploaded.data.key }]), { status: 403 });

  for (const path of ["site/.git/Screen.tsx", "site/credentials/Screen.tsx", "site/../Screen.tsx", "site/src/Other.tsx"]) {
    form.set("relativePath", path);
    assert.equal((await h.request("/api/uploads", { method: "POST", body: form })).status, 400, path);
  }
  assert.equal(saved.size, 1);
});

test("upload HTTP route rejects oversized multipart requests without parsing their contents", async () => {
  const request = new Request("http://localhost/api/uploads", { method: "POST", body: new Uint8Array(3_100_000) });
  assert.equal((await h.request(request)).status, 413);
});
