import { hasBrowserCredential } from "../infra/browser-source-safety.ts";
import * as acorn from "acorn";
import { backendSourceCheck, requiresPersistence } from "./backend-source-check.ts";
import { RESERVED_CONFIG, RESERVED_ROUTER } from "./registry.ts";
import { templateBootstrapCodes } from "./template-export.ts";
import { isPublicProjectFile } from "../infra/public-project-files.ts";

export interface Check { id: string; name: string; status: "passed" | "failed" | "warning" | "skipped"; critical: boolean; detail: string; files?: string[] }

const SECRET_PATTERNS: [RegExp, string][] = [
  [/sb_secret_[0-9a-zA-Z_-]{16,}/, "Supabase secret key"],
  [/whsec_[0-9a-zA-Z_-]{16,}/, "webhook signing secret"],
  [/sk-(?:proj-|svcacct-)[A-Za-z0-9_-]{16,}/, "private OpenAI key"],
  [/sk_live_[0-9a-zA-Z]{10,}/, "live secret key"],
  [/snp_[0-9a-zA-Z]{16,}/, "Snippe API key"],
  [/-----BEGIN (RSA |EC )?PRIVATE KEY-----/, "private key"],
  [/eyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}/, "hard-coded JWT"],
];

function localRefs(html: string) {
  const refs: string[] = [];
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const v = m[1].trim();
    if (/^(https?:|\/\/|#|mailto:|tel:|data:|javascript:|sms:|whatsapp:)/i.test(v) || v.includes("${") || v === "") continue;
    refs.push(v.split("#")[0].split("?")[0]);
  }
  return refs.filter(Boolean);
}

function resolveRef(from: string, ref: string) {
  const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const parts = (ref.startsWith("/") ? ref.slice(1) : base + ref).split("/");
  const out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== "." && p !== "") out.push(p); }
  let path = out.join("/");
  if (path === "" || ref.endsWith("/")) path = (path ? path + "/" : "") + "index.html";
  return path;
}

/**
 * Deterministic quality checks — no AI tokens are spent. Generated code is parsed, never executed.
 */
export function runStaticChecks(files: Record<string, string>, opts: { profile: string; social?: string[]; requiredPages?: { name: string; path?: string }[]; requirements?: Parameters<typeof backendSourceCheck>[3]; workflow?: unknown }): Check[] {
  const checks: Check[] = [];
  const paths = Object.keys(files);
  const html = paths.filter((p) => p.endsWith(".html"));
  const js = paths.filter((p) => /\.(m?js)$/.test(p) && p !== RESERVED_CONFIG);
  const css = paths.filter((p) => p.endsWith(".css"));

  checks.push({ id: "structure", name: "Entry page present", critical: true,
    status: files["index.html"] ? "passed" : "failed", detail: files["index.html"] ? "index.html found." : "index.html is missing." });

  const structural: string[] = [];
  for (const p of html) {
    const c = files[p];
    if (!/<!doctype html>/i.test(c)) structural.push(`${p}: missing <!DOCTYPE html>`);
    if (!/<title>[^<]+<\/title>/i.test(c)) structural.push(`${p}: missing <title>`);
    if (!/<html[^>]*\slang=/i.test(c)) structural.push(`${p}: <html> has no lang attribute`);
  }
  checks.push({ id: "html", name: "HTML document structure", critical: false, status: structural.length ? "warning" : "passed",
    detail: structural.length ? structural.slice(0, 10).join("\n") : `${html.length} HTML documents are well-structured.` });

  const broken: string[] = [];
  for (const p of html) for (const ref of localRefs(files[p])) {
    const target = resolveRef(p, ref);
    if (!(target in files) && target !== RESERVED_CONFIG && target !== RESERVED_ROUTER) broken.push(`${p} → ${ref}`);
  }
  for (const p of js) {
    const re = /import\s+(?:[^'"]+from\s+)?["'](\.{1,2}\/[^"']+)["']/g; let m: RegExpExecArray | null;
    while ((m = re.exec(files[p]))) { const t = resolveRef(p, m[1]); if (!(t in files) && t !== RESERVED_CONFIG && t !== RESERVED_ROUTER) broken.push(`${p} → ${m[1]}`); }
  }
  checks.push({ id: "references", name: "Links and asset references resolve", critical: true, status: broken.length ? "failed" : "passed",
    detail: broken.length ? `Missing targets:\n${broken.slice(0, 15).join("\n")}` : "All local links, scripts, styles and imports resolve.", files: [...new Set(broken.map((b) => b.split(" → ")[0]))] });

  const syntax: string[] = []; const syntaxFiles: string[] = [];
  const parse = (code: string, where: string, file: string) => {
    try { acorn.parse(code, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true }); }
    catch (e) { syntax.push(`${where}: ${(e as Error).message}`); syntaxFiles.push(file); }
  };
  for (const p of js) parse(files[p], p, p);
  for (const p of html) {
    const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi; let m: RegExpExecArray | null; let i = 0;
    while ((m = re.exec(files[p]))) { i++; if (/type=["'](?!module|text\/javascript)/i.test(m[1])) continue; if (m[2].trim()) parse(m[2], `${p} inline script #${i}`, p); }
  }
  checks.push({ id: "js_syntax", name: "JavaScript parses without errors", critical: true, status: syntax.length ? "failed" : "passed",
    detail: syntax.length ? syntax.slice(0, 10).join("\n") : `${js.length} script files parsed successfully.`, files: [...new Set(syntaxFiles)] });

  const cssIssues: string[] = [];
  for (const p of css) {
    const stripped = files[p].replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'/g, "");
    let depth = 0; for (const ch of stripped) { if (ch === "{") depth++; else if (ch === "}") depth--; if (depth < 0) break; }
    if (depth !== 0) cssIssues.push(`${p}: unbalanced braces`);
  }
  checks.push({ id: "css_syntax", name: "Stylesheets are balanced", critical: true, status: cssIssues.length ? "failed" : "passed",
    detail: cssIssues.length ? cssIssues.join("\n") : `${css.length} stylesheets checked.`, files: cssIssues.map((c) => c.split(":")[0]) });

  const noViewport = html.filter((p) => !/<meta[^>]+name=["']viewport["']/i.test(files[p]));
  const allCss = css.map((p) => files[p]).join("\n") + html.map((p) => files[p]).join("\n");
  const hasResponsive = /@media|clamp\(|minmax\(|flex-wrap|auto-fit|auto-fill|container-type/.test(allCss);
  checks.push({ id: "responsive", name: "Responsive layout signals", critical: false,
    status: noViewport.length || !hasResponsive ? "warning" : "passed",
    detail: noViewport.length ? `No viewport meta tag in: ${noViewport.join(", ")}` : hasResponsive ? "Viewport meta and responsive CSS present. Visual checks on real devices are still recommended." : "No media queries or fluid layout rules found." });

  // Advisory only. Source markup cannot establish the appearance of a rendered SPA.
  const review = html.flatMap(path => {
    const markup = files[path].replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
    const issues:string[]=[];
    if (/<img\b/i.test(markup) && (markup.match(/<img\b[^>]*>/gi) ?? []).some(tag=>! /\salt\s*=/i.test(tag))) issues.push("image missing alt attribute");
    if (/<a\b[^>]*\shref\s*=\s*["']#?["']/i.test(markup)) issues.push("verify empty link targets");
    if (/\blorem ipsum\b|\bplacehold(?:er)?\.(?:co|com)\b/i.test(markup)) issues.push("replace placeholder content");
    if (/<main\b/i.test(markup) && /<(section|article)\b/i.test(markup) && !/<h1\b/i.test(markup)) issues.push("review heading hierarchy");
    return issues.length ? [{path, detail:path+" — "+issues.join(", ")}] : [];
  });
  if (html.length) checks.push({id:"presentation",name:"Content and visual markup review",critical:false,
    status:review.length?"warning":"passed",files:review.map(r=>r.path),
    detail:review.length?review.map(r=>r.detail).join(". ").slice(0,900):"No obvious markup issues detected. Inspect the rendered layout separately."});

  const sec: string[] = [];
  const bootstrapCodes = templateBootstrapCodes(files);
  for (const p of paths) {
    // A SQL role grant or an Edge Function environment lookup is not an exposed key.
    // These exact private source directories are excluded from both static publishers.
    // Literal credentials above are still rejected in every source file.
    const privateBackend = !p.split("/").some(part => !part || part.startsWith("."))
      && /^supabase\/(?:(?:migrations|optional)\/[^/]+\.sql|functions\/[a-zA-Z0-9_./-]+\.[cm]?[jt]s)$/.test(p);
    const browserSource = isPublicProjectFile(p) || (!privateBackend && /\.(?:[cm]?[jt]sx?|html?|vue|svelte)$/i.test(p));
    if (browserSource && (/PRIVATE\s+OWNER\s+SETUP\s+CODE/i.test(files[p])
      || bootstrapCodes.some(code => files[p].toLowerCase().includes(code)))) {
      sec.push(`${p}: private owner setup material in browser source`);
    }
    if (browserSource && hasBrowserCredential(files[p])) sec.push(`${p}: private credential in browser asset`);
    if (p === RESERVED_CONFIG) continue;
    for (const [re, label] of SECRET_PATTERNS) if (re.test(files[p])) sec.push(`${p}: ${label}`);
    if (browserSource && /\b(?:OPENAI_API_KEY|SUPABASE_SECRET_KEY|SNIPPE_API_KEY|STRIPE_SECRET_KEY|DATABASE_URL)\b/.test(files[p]))
      sec.push(`${p}: server-only credential reference in browser source`);
    if (/service_role/i.test(files[p]) && !privateBackend) sec.push(`${p}: Supabase service-role reference in public or unsupported source`);
    if (/\beval\s*\(|new Function\s*\(/.test(files[p]) && /\.(m?js|html)$/.test(p)) sec.push(`${p}: dynamic code evaluation`);
    if (/<script[^>]+src=["']http:\/\//i.test(files[p])) sec.push(`${p}: script loaded over insecure http`);
  }
  checks.push({ id: "security", name: "No exposed secrets or unsafe code", critical: true, status: sec.length ? "failed" : "passed",
    detail: sec.length ? sec.join("\n") : "No secrets, eval or insecure script sources detected.", files: [...new Set(sec.map((s) => s.split(":")[0]))] });

  if (opts.requiredPages?.length) {
    const missing = opts.requiredPages.filter((pg) => pg.path && !(normalizePage(pg.path) in files));
    checks.push({ id: "requirements", name: "Required pages implemented", critical: true, status: missing.length ? "failed" : "passed",
      detail: missing.length ? `Missing: ${missing.map((m) => `${m.name} (${m.path})`).join(", ")}` : `${opts.requiredPages.length} planned pages exist.` });
  }

  if (opts.profile === "static-supabase") {
    const entryPages = [...new Set(["index.html", ...(opts.requiredPages ?? []).flatMap(page => page.path ? [normalizePage(page.path)] : [])])].filter(path => html.includes(path));
    const wiring = backendSourceCheck(files, entryPages, resolveRef, opts.requirements, opts.workflow);
    if (wiring) checks.push({ id: "backend_wiring", name: "Approved workflow has backend wiring in linked source", critical: true,
      status: wiring.missing.length ? "failed" : "passed", files: wiring.files,
      detail: wiring.missing.join(" ") || "Config and relevant backend calls found in linked code. Sign-in, saved records and permissions still require browser verification." });
    const migrations = paths.filter((p) => p.startsWith("supabase/migrations/") && p.endsWith(".sql"));
    const sqlAll = migrations.map((p) => files[p]).join("\n");
    const tables = [...sqlAll.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi)].map((m) => m[1]);
    const noRls = tables.filter((t) => !new RegExp(`alter\\s+table\\s+(?:public\\.)?"?${t}\\b"?\\s+enable\\s+row\\s+level\\s+security`, "i").test(sqlAll));
    const noPolicy = tables.filter((t) => !new RegExp(`create\\s+policy[^;]*?\\son\\s+(?:public\\.)?"?${t}\\b"?`, "i").test(sqlAll));
    const issues = [...noRls.map((t) => `${t}: RLS not enabled`), ...noPolicy.map((t) => `${t}: no access policy`)];
    if (opts.social?.length) {
      const client = paths.filter(p => /\.(?:m?js|html)$/i.test(p) && p !== RESERVED_CONFIG);
      const source = client.map(p => files[p]).join("\n");
      const missing: string[] = [];
      if (!tables.length) missing.push("Create application tables in supabase/migrations/ with RLS and access policies.");
      if (!/\.auth\s*\.|\/auth\/v1\//.test(source)) missing.push("Connect the app to Supabase Auth.");
      if (!/\.\s*(?:insert|upsert|rpc)\s*\(|\/rest\/v1\//.test(source)) missing.push("Persist user content through a database write.");
      if (opts.social.includes("chat") && !/\.subscribe\s*\(|new\s+WebSocket\s*\(|setInterval\s*\(|new\s+EventSource\s*\(/.test(source)) missing.push("Connect incoming messages to a live subscription or polling.");
      if (opts.social.includes("media") && !/\.upload(?:ToSignedUrl)?\s*\(|\/storage\/v1\//.test(source)) missing.push("Connect media uploads to storage.");
      checks.push({ id: "social_backend", name: "Social backend integration signals", critical: true,
        status: missing.length ? "failed" : "passed", files: [...migrations, ...client],
        detail: missing.join("\n") || "Static signals present. Verify with separate users before publishing." });
    }
    const missingTables = requiresPersistence(opts.requirements) && !tables.length;
    checks.push({ id: "sql_rls", name: "SQL contains RLS declarations and access policies", critical: true,
      status: !migrations.length || missingTables || issues.length ? "failed" : "passed",
      detail: !migrations.length ? "No SQL migrations in supabase/migrations/." : missingTables ? "The plan requires stored data, but no application table was found in the migrations." : issues.length ? issues.join("\n") : `${tables.length} tables, all with RLS and policies.`, files: migrations });
  }

  checks.push({ id: "browser_e2e", name: "Browser workflow tests", critical: false, status: "skipped",
    detail: "Browser workflows were not tested in this run. Check sign-in, saved data and user permissions in a browser." });
  return checks;
}

function normalizePage(p: string) {
  let x = p.replace(/^\//, "");
  if (x === "" || x.endsWith("/")) x += "index.html";
  if (!/\.[a-z0-9]+$/i.test(x)) x += ".html";
  return x;
}

/** React is checked by its build, but its source still passes the same credential gate before execution/publishing. */
export function deploymentChecks(files: Record<string, string>, profile: string,
  plan?: { pages?: {name:string;path?:string}[] } & Parameters<typeof backendSourceCheck>[3], workflow?: unknown): Check[] {
  const checks = runStaticChecks(files, { profile, requiredPages: plan?.pages, requirements: plan, workflow });
  return profile === "vite-react" ? checks.filter(check => check.id === "security") : checks;
}

export function manualAcceptanceChecks(spec?: { status?: string; requirements?: unknown } | null): Check[] {
  const requirements = spec?.status === "approved" ? spec.requirements as { acceptanceCriteria?: unknown } | null : null;
  const criteria = requirements?.acceptanceCriteria;
  if (!Array.isArray(criteria)) return [];
  return criteria.slice(0, 30).flatMap((item, index): Check[] => typeof item === "string" && item.trim()
    ? [{ id: "acceptance_" + index, name: "Verify requirement " + (index + 1), status: "skipped", critical: false, detail: item.trim().slice(0, 600) }]
    : []);
}

export function summarize(checks: Check[]) {
  const failedCritical = checks.filter((c) => c.status === "failed" && c.critical);
  const status = failedCritical.length ? "failed" : checks.some((c) => c.status !== "passed") ? "partial" : "passed";
  const passed = checks.filter((c) => c.status === "passed").length;
  const skipped = checks.filter((c) => c.status === "skipped").length;
  const browserSkipped = checks.some(c => c.id === "browser_e2e" && c.status === "skipped");
  const manual=checks.filter(c=>c.id.startsWith("acceptance_")&&c.status==="skipped").length;
  return { status, failedCritical, summary: `${passed}/${checks.length - skipped} checks run passed${failedCritical.length ? `, ${failedCritical.length} critical failing` : ""}.${browserSkipped ? ` Browser workflows not tested.${manual?' '+manual+' requirements await review.':''}` : skipped ? ` ${skipped} skipped.` : ""}` };
}
