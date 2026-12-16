import { parse } from "acorn";
import { RESERVED_CONFIG } from "./registry.ts";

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
export function backendSourceCheck(files: Record<string, string>, html: string[], resolve: Resolve, approvedRequirements?: unknown) {
  const requirements = approvedRequirements as Need | undefined;
  const needAuth = requirements?.auth?.required === true;
  const needData = requiresPersistence(requirements);
  if (!needAuth && !needData) return null;
  const visited = new Set<string>(), evidence = new Set<string>();
  let config = false, auth = false, writes = false;
  function inspect(path: string, source: string) {
    let ast: Node;
    try { ast = parse(source, {ecmaVersion:"latest", sourceType:"module"}); } catch { return; }
    const walk = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach(walk); return; }
      const n = value as Node;
      if (n.type === "ImportDeclaration" || n.type === "ImportExpression" || n.type === "ExportNamedDeclaration" || n.type === "ExportAllDeclaration") {
        const src = n.source?.value;
        if (typeof src === "string" && /^(?:\.\.?\/|\/(?!\/))/.test(src)) {
          const target = resolve(path, src);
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
        if (method === "rpc" || (writeMethods.has(method) && callee?.object?.type === "CallExpression" && prop(callee.object.callee) === "from")) { writes = true; evidence.add(path); }
        if (method === "fetch" || callee?.name === "fetch") {
          const [url, options] = n.arguments;
          if (findText(url, s=>/\/auth\/v1\/(?:token|signup|otp|verify)(?:[/?]|$)/.test(s))) { auth = true; evidence.add(path); }
          if (findText(url, s=>/\/rest\/v1\//.test(s)) && findText(options,s=>/^(POST|PATCH|PUT|DELETE)$/i.test(s))) { writes = true; evidence.add(path); }
        }
      }
      Object.values(n).forEach(walk);
    };
    walk(ast);
  }
  for (const path of html) {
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
  const missing = [
    !config && "Import the reserved database config from a script linked by an application page.",
    needAuth && !auth && "Wire a Supabase sign-in operation in a linked script.",
    needData && !writes && "Wire the primary write to Supabase in a linked script. Local storage, comments and mock requests do not satisfy persistence.",
  ].filter(Boolean);
  return {missing, files:[...new Set([...html,...evidence])]};
}
