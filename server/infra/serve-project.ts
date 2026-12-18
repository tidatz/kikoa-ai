import { hasBrowserCredential } from "./browser-source-safety.ts";
import {previewObserver} from "./preview-observer.ts";
import { isPublicProjectFile } from "./public-project-files.ts";
import { RESERVED_CONFIG } from "../engine/registry.ts";
import { templateBootstrapCodes } from "../engine/template-export.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json", svg: "image/svg+xml", txt: "text/plain; charset=utf-8", xml: "application/xml", webmanifest: "application/manifest+json",
  ico: "image/x-icon", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", map: "application/json", md: "text/plain; charset=utf-8",
};

// Sandboxed origins (CSP sandbox without allow-same-origin) cannot use localStorage; give generated apps an in-memory fallback.
const STORAGE_SHIM = `<script>(function(){function m(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}["localStorage","sessionStorage"].forEach(function(n){try{window[n].getItem("x")}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})();</script>`;

const SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-popups-to-escape-sandbox";

export function serveProjectFiles(files: Record<string, string>, subpath: string, opts: { sandboxed: boolean; cache: string; frameAncestors?: string; observe?:boolean }) {
  let path: string;
  try { path = decodeURIComponent(subpath).replace(/^\/+/, ""); }
  catch { return new Response("Invalid path", { status: 400 }); }
  // Older generated projects were instructed to import this extension.
  // Always serve the generated, environment-scoped JavaScript instead.
  if (path === "kikoa.config.ts") path = RESERVED_CONFIG;
  if (path && !path.endsWith("/") && !isPublicProjectFile(path) && !/^[a-zA-Z0-9_/-]+$/.test(path)) return new Response("Not found", { status: 404 });
  const candidates = path === "" || path.endsWith("/") ? [`${path}index.html`] : [path, `${path}.html`, `${path}/index.html`];
  let found = candidates.find((p) => isPublicProjectFile(p) && p in files);
  let status = 200;
  if (!found) { found = "404.html" in files ? "404.html" : undefined; status = 404; }
  const headers: Record<string, string> = { "cache-control": opts.cache, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
  if (opts.sandboxed) headers["content-security-policy"] = `${SANDBOX_CSP}${opts.frameAncestors ? `; frame-ancestors ${opts.frameAncestors}` : ""}`;
  if (!found) return new Response("Not found", { status: 404, headers: { ...headers, "content-type": "text/plain" } });
  const ext = found.split(".").pop()!.toLowerCase();
  // A sandbox has an opaque origin; its own ES modules must load without credentials.
  if (opts.sandboxed && status === 200 && ext !== "html") headers["access-control-allow-origin"] = "*";
  let content = files[found];
  if (hasBrowserCredential(content)) {
    return new Response("A private credential was blocked in this browser asset. Remove it and use your server-side environment.", {
      status: 503, headers: { ...headers, "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (/PRIVATE\s+OWNER\s+SETUP\s+CODE/i.test(content)
    || templateBootstrapCodes(files).some(code => content.toLowerCase().includes(code) || found!.toLowerCase().includes(code))) {
    return new Response("Private owner setup material must be removed from browser assets before previewing or publishing.",
      { status: 503, headers: { ...headers, "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });
  }
  if (ext === "html" && opts.sandboxed) content = content.replace(/<head([^>]*)>/i, (m) => `${m}${STORAGE_SHIM}${opts.observe?previewObserver:""}`);
  return new Response(content, { status, headers: { ...headers, "content-type": TYPES[ext] ?? "application/octet-stream" } });
}
