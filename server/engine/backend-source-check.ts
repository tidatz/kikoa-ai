import { parse } from "acorn";
import { normalizePath } from "./files.ts";
import { RESERVED_CONFIG, RESERVED_ROUTER } from "./registry.ts";

type Node = {type?: string; [key: string]: any};
type Resolve = (from: string, ref: string) => string;
type Need = {auth?: {required?: boolean}; data?: {persistenceRequired?: boolean}};

export const requiresPersistence = (requirements: unknown) => (requirements as Need | undefined)?.data?.persistenceRequired === true;

const authMethods = new Set(["signInWithPassword","signInWithOtp","signInWithOAuth","signInWithIdToken","signUp","verifyOtp","exchangeCodeForSession"]);
const writeMethods = new Set(["insert","upsert","update","delete","rpc"]);

function findText(node: unknown, predicate: (text: string) => boolean): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as Node;
  if (n.type === "Literal" && typeof n.value === "string") return predicate(n.value);
  if (n.type === "TemplateElement") return predicate(n.value?.cooked ?? "");
  return Object.values(n).some(v => findText(v, predicate));
}
const prop = (n: Node | undefined) => n?.type === "MemberExpression" ? (n.computed ? n.property?.value : n.property?.name) : undefined;

/** Source evidence only. Read linked application scripts. Do not execute customer code. */
export function backendSourceCheck(files: Record<string, string>, html: string[], resolve: Resolve, approvedRequirements?: unknown, approvedWorkflow?: unknown) {
  const workflow = approvedWorkflow as {page?:string; table?:string; operation?:{kind?:string;name?:string;source?:string}} | null | undefined;
  const expected = workflow?.operation;
  const requirements = approvedRequirements as Need | undefined;
  const needAuth = requirements?.auth?.required === true;
  const needData = requiresPersistence(requirements);
  const visited = new Set<string>(), evidence = new Set<string>();
  const routeIssues = new Set<string>();
  const migrations = new Map(Object.entries(files).filter(([p]) => /^supabase\/migrations\/[^/]+\.sql$/.test(p)).map(([p,c]) =>
    [p,c.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "")]));
  const sql = [...migrations.values()].join("\n");
  const declarations = (source: string) => new Set([...source.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public\s*\.\s*)?"?([a-z][a-z0-9_]{0,62})"?\s*\(/gi)].map(match=>match[1].toLowerCase()));
  const declared = declarations(sql);
  let approvedPage: string | undefined, approvedSource: string | undefined;
  if (workflow) {
    try {
      if (typeof workflow.page === "string") approvedPage = normalizePath(workflow.page);
      if (typeof expected?.source === "string") approvedSource = normalizePath(expected.source);
    } catch { /* Invalid persisted paths are reported below. */ }
  }
  let fromApprovedPage = false, matched = false;
  let config = false, auth = false, writes = false, usedRouter = false;
  function inspect(path: string, source: string) {
    let ast: Node;
    try { ast = parse(source, {ecmaVersion:"latest", sourceType:"module"}); } catch { return; }
    const routing = new Map<string, string>();
    for (const statement of ast.body ?? []) {
      const source = statement.source?.value;
      if (statement.type !== "ImportDeclaration" || typeof source !== "string"
        || !/^\.{1,2}\//.test(source) || resolve(path, source) !== RESERVED_ROUTER) continue;
      config = true; usedRouter = true; evidence.add(path);
      for (const value of statement.specifiers ?? []) {
        if (["callRpc", "callEdgeFunction"].includes(value.imported?.name)) routing.set(value.local.name, value.imported.name);
      }
    }
    const walk = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach(walk); return; }
      const n = value as Node;
      if (n.type === "ImportDeclaration" || n.type === "ImportExpression" || n.type === "ExportNamedDeclaration" || n.type === "ExportAllDeclaration") {
        const src = n.source?.value;
        if (typeof src === "string" && /^(?:\.\.?\/|\/(?!\/))/.test(src)) {
          const target = resolve(path, src);
          if (/^(?:server|supabase\/functions)\//.test(target)) {
            routeIssues.add(`${path}: don't import server code into the browser. Call a deployed backend action through the router.`);
          }
          if (target === RESERVED_CONFIG) { config = true; evidence.add(path); }
          else if (/\.(?:m?js)$/.test(target) && !visited.has(target) && Object.hasOwn(files,target)) {
            visited.add(target);
            inspect(target, files[target]);
          }
        }
      }
      if (n.type === "CallExpression") {
        const callee = n.callee;
        const method = prop(callee);
        if (prop(callee?.object) === "auth" && (authMethods.has(method) || findText(callee.property, s=>authMethods.has(s)))) { auth = true; evidence.add(path); }
        const route = routing.get(callee?.name);
        if (route) {
          const name = n.arguments[0]?.value;
          const nameMatch = typeof name === "string" && (route === "callRpc" ? /^[a-z][a-z0-9_]{0,62}$/ : /^[a-z][a-z0-9-]{0,62}$/).test(name);
          const linked = nameMatch && (route === "callRpc" ? declared.has(name) : [
            `supabase/functions/${name}/index.ts`, `supabase/functions/${name}/index.js`,
          ].some(file => Object.hasOwn(files, file)));
          if (!linked) routeIssues.add(`${path}: ${route} must name a function present in this project's migrations or Edge Function source.`);
          else {
            writes = true; evidence.add(path);
            if (fromApprovedPage && route === "callRpc" && name === expected?.name) matched = true;
          }
        }
        if (fromApprovedPage && method === "rpc" && n.arguments[0]?.value === expected?.name) matched = true;
        if (method === "rpc" || (writeMethods.has(method) && callee?.object?.type === "CallExpression" && prop(callee.object.callee) === "from")) { writes = true; evidence.add(path); }
        if (method === "fetch" || callee?.name === "fetch") {
          const [url, options] = n.arguments;
          const literalUrl = url?.type === "NewExpression" && url.callee?.name === "URL" ? url.arguments[0]?.value : url?.value;
          const posts = options?.type === "ObjectExpression" && options.properties.some((p: Node) =>
            (p.key?.name ?? p.key?.value) === "method" && typeof p.value?.value === "string" && p.value.value.toUpperCase() === "POST");
          if (fromApprovedPage && expected?.name && literalUrl === "/rest/v1/rpc/" + expected.name && posts) matched = true;
          if (callee?.name === "fetch" && findText(url, s=>/^\/api(?:\/|$)/.test(s)))
            routeIssues.add(`${path}: static hosting does not run a project /api handler. Use kikoa.router.js with a real Supabase action.`);
          if (findText(url, s=>/\/auth\/v1\/(?:token|signup|otp|verify)(?:[/?]|$)/.test(s))) { auth = true; evidence.add(path); }
          if (findText(url, s=>/\/rest\/v1\//.test(s)) && findText(options,s=>/^(POST|PATCH|PUT|DELETE)$/i.test(s))) { writes = true; evidence.add(path); }
        }
      }
      Object.values(n).forEach(walk);
    };
    walk(ast);
  }
  for (const path of [...new Set([...html, ...(approvedPage && Object.hasOwn(files,approvedPage) && approvedPage.endsWith(".html") ? [approvedPage] : [])])]) {
    fromApprovedPage = path === approvedPage;
    // Each entry has its own dependency graph; a shared script may be reachable from more than one entry.
    visited.clear();
    visited.add(path);
    const markup = files[path].replace(/<!--[\s\S]*?-->/g,"");
    for (const [,attrs,body] of markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      const type = attrs.match(/\btype\s*=\s*["']?([^\s"']+)/i)?.[1]?.toLowerCase();
      if (type && !["module","text/javascript","application/javascript"].includes(type)) continue;
      const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
      if (!src) { if (body.trim()) inspect(path, body); continue; }
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) continue;
      const target = resolve(path, src.split(/[?#]/)[0]);
      if (!visited.has(target) && Object.hasOwn(files,target)) { visited.add(target); inspect(target, files[target]); }
    }
  }
  if (workflow) {
    if (expected?.kind !== "rpc") routeIssues.add("The approved workflow needs a verified runtime; replan its primary action as SQL/RPC.");
    else {
      if (!approvedPage?.endsWith(".html") || !Object.hasOwn(files,approvedPage)) routeIssues.add("The approved workflow page is missing.");
      else if (!matched) routeIssues.add(`The approved workflow page must link a call to RPC ${expected.name}.`);
      if (!approvedSource || !expected.name || !declarations(migrations.get(approvedSource) ?? "").has(expected.name))
        routeIssues.add(`The approved migration must define RPC ${expected.name}.`);
      const tables = new Set([...sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\s*\.\s*)?"?([a-z][a-z0-9_]{0,62})"?\s*\(/gi)].map(m=>m[1].toLowerCase()));
      if (!workflow.table || !tables.has(workflow.table)) routeIssues.add(`The approved table ${workflow.table ?? "(missing)"} is not declared in project migrations.`);
    }
  }
  const missing = [
    (needAuth || needData) && !config && "Import the reserved database config from a script linked by an application page.",
    needAuth && !auth && "Wire a Supabase sign-in operation in a linked script.",
    needData && !writes && "Wire the primary write to Supabase in a linked script. Local storage, comments and mock requests do not satisfy persistence.",
    ...routeIssues,
  ].filter(Boolean);
  if (!needAuth && !needData && !usedRouter && !routeIssues.size) return null;
  return {missing, files:[...new Set([...html,...evidence,...(approvedPage ? [approvedPage] : []),...(approvedSource ? [approvedSource] : [])])]};
}
