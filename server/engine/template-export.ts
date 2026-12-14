import { createHash } from "node:crypto";

const setupBanner = /\bPRIVATE OWNER SETUP CODE:\s*([a-f0-9]{48})\b/gi;
const setupLine = /^[\t ]*--[\t ]*PRIVATE OWNER SETUP CODE:[^\r\n]*(?:\r?\n|$)/gim;
const omittedLine = /^[\t ]*-- Owner setup code omitted from exports\. Retrieve it from the private KIKOA project\.[\t ]*(?:\r?\n|$)/gm;
const redacted = "OWNER_SETUP_CODE_REDACTED";

/** Identify bootstrap credentials from their private migration, without logging them. */
export function templateBootstrapCodes(files: Record<string, string>): string[] {
  const codes = new Set<string>();
  for (const [path, source] of Object.entries(files)) {
    if (path.includes("\\") || path.split("/").some(part => !part || part.startsWith("."))
      || !/^supabase\/migrations\/.+\.sql$/i.test(path)) continue;
    for (const match of source.matchAll(setupBanner)) codes.add(match[1].toLowerCase());
  }
  return [...codes];
}

/**
 * GitHub source exports retain migrations and server code but never the one-time
 * bootstrap credential. Always use a new map: internal checkpoints and applied
 * migration checksums must continue referring to the exact original SQL.
 */
export function templateExportFiles(files: Record<string, string>): Record<string, string> {
  const codes = templateBootstrapCodes(files);
  const patterns = codes.map(code => new RegExp(code, "gi"));
  const output: Record<string, string> = Object.create(null);
  for (const [path, source] of Object.entries(files)) {
    if (codes.some(code => path.toLowerCase().includes(code))) {
      throw new Error("A private owner setup code appears in an export filename. Rename that file before syncing.");
    }
    let content = source.replace(setupLine, "-- Owner setup code omitted from exports. Retrieve it from the private KIKOA project.\n");
    for (const pattern of patterns) content = content.replace(pattern, redacted);
    output[path] = content;
  }
  return output;
}

/** Only a project administrator can retrieve the original bootstrap credential. */
export function templateFileContent(files: Record<string, string>, path: string, access: "read" | "write" | "admin") {
  return access === "admin" ? files[path] : templateExportFiles(files)[path];
}

/** Ignore comments and function bodies when locating the immutable initial owner seed. */
function bootstrapSql(source: string) {
  let output = "", i = 0;
  while (i < source.length) {
    if (source.startsWith("--", i)) {
      const end = source.indexOf("\n", i); i = end < 0 ? source.length : end; output += " "; continue;
    }
    if (source.startsWith("/*", i)) {
      let depth = 1; i += 2;
      while (i < source.length && depth) {
        if (source.startsWith("/*", i)) { depth++; i += 2; }
        else if (source.startsWith("*/", i)) { depth--; i += 2; }
        else i++;
      }
      output += " "; continue;
    }
    const dollar = source[i] === "$" ? source.slice(i).match(/^\$(?:[a-z_][a-z_0-9]*)?\$/i)?.[0] : null;
    if (dollar) { const end = source.indexOf(dollar, i + dollar.length); i = end < 0 ? source.length : end + dollar.length; output += " "; continue; }
    if (source[i] === "'") {
      const start = i++;
      while (i < source.length) {
        if (source[i++] !== "'") continue;
        if (source[i] === "'") { i++; continue; }
        break;
      }
      output += source.slice(start, i); continue;
    }
    output += source[i++];
  }
  return output;
}

const seedStatement = /\binsert\s+into\s+public\.kikoa_template_owner\s*\(\s*singleton\s*,\s*email\s*,\s*setup_token_hash\s*\)\s*values\s*\(\s*true\s*,\s*'((?:[^']|'')*)'\s*,\s*'([a-f0-9]{64})'\s*\)\s*on\s+conflict\s*\(\s*singleton\s*\)\s*do\s+nothing\s*;/gi;

/** Restore only the private comment when a writer edits its redacted source view. */
export function preserveTemplateBootstrap(path: string, previous: string | undefined, incoming: string) {
  if (previous === undefined) return incoming;
  const codes = templateBootstrapCodes({ [path]: previous });
  if (!codes.length) return incoming;
  const before = [...bootstrapSql(previous).matchAll(seedStatement)];
  const after = [...bootstrapSql(incoming).matchAll(seedStatement)];
  const unchangedSeed = codes.every(code => {
    const digest = createHash("sha256").update(code).digest("hex");
    const seed = before.find(match => match[2] === digest);
    return seed && after.some(match => match[1] === seed[1] && match[2] === digest);
  });
  if (!unchangedSeed) throw new Error("The initial owner setup seed is protected. Keep it unchanged and use a separate administrator-reviewed migration for ownership changes.");
  const originalLines = [...previous.matchAll(setupLine)].map(match => match[0]);
  if (originalLines.every(line => incoming.includes(line))) return incoming;
  const omitted = [...incoming.matchAll(omittedLine)];
  if (omitted.length === originalLines.length) {
    let index = 0; return incoming.replace(omittedLine, () => originalLines[index++]);
  }
  return originalLines.join("") + incoming.replace(setupLine, "").replace(omittedLine, "");
}
