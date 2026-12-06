export const BUILDER_PROMPT_LIMIT = 30_000;
export const BUILDER_REFERENCE_LIMIT = 6;
export const BUILDER_IMAGE_LIMIT = 2;
export const BUILDER_PDF_LIMIT = 1;
export const BUILDER_MEDIA_BYTE_LIMIT = 4_000_000;
export const BUILDER_IMAGE_BYTE_LIMIT = 3_000_000;
export const BUILDER_DOCUMENT_BYTE_LIMIT = 1_000_000;
export const BUILDER_TOTAL_BYTE_LIMIT = 8_000_000;
export const BUILDER_FOLDER_SCAN_LIMIT = 1024;
export const BUILDER_ATTACHMENT_PATH_LIMIT = 220;

export const BUILDER_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const BUILDER_IMAGE_ACCEPT = BUILDER_IMAGE_TYPES.join(",");
export const BUILDER_FILE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", pdf: "application/pdf",
  txt: "text/plain", text: "text/plain", md: "text/markdown", mdx: "text/plain", csv: "text/csv", tsv: "text/plain",
  json: "application/json", jsonc: "text/plain", html: "text/html", htm: "text/html", css: "text/css",
  js: "text/plain", mjs: "text/plain", cjs: "text/plain", jsx: "text/plain", ts: "text/plain", tsx: "text/plain",
  mts: "text/plain", cts: "text/plain", vue: "text/plain", svelte: "text/plain", astro: "text/plain",
  scss: "text/plain", sass: "text/plain", less: "text/plain", xml: "text/plain",
  yml: "text/plain", yaml: "text/plain", toml: "text/plain", ini: "text/plain", sql: "text/plain",
  graphql: "text/plain", gql: "text/plain", py: "text/plain", rb: "text/plain", php: "text/plain",
  java: "text/plain", kt: "text/plain", go: "text/plain", rs: "text/plain", sh: "text/plain",
};

export const BUILDER_UPLOAD_ACCEPT = [BUILDER_IMAGE_ACCEPT, "application/pdf", ...Object.keys(BUILDER_FILE_TYPES).map(ext => `.${ext}`)].join(",");

const GENERATED_DIRECTORIES = new Set(["node_modules", "bower_components", "__pycache__", "dist", "build", "coverage", "vendor", "target"]);
const BLOCKED_NAMES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "composer.lock",
  "pipfile.lock", "uv.lock", "poetry.lock", "thumbs.db", "desktop.ini", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]);

export function attachmentPath(value: string): string | null {
  if (!value || value.length > BUILDER_ATTACHMENT_PATH_LIMIT || /[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)) return null;
  const parts = value.split("/");
  if (parts.length > 20 || parts.some(p => !p.trim() || p.trimStart().startsWith(".") || p.length > 120)) return null;
  if (parts.some(p => {
    const name = p.trim().toLowerCase();
    return BLOCKED_NAMES.has(name) || /^(?:env|secrets?|credentials?|private[-_.]?keys?|service[-_.]?account|firebase[-_.]?adminsdk)(?:[._-]|$)/i.test(name) ||
      /(?:^|[._-])(?:service[-_.]?account|firebase[-_.]?adminsdk|private[-_.]?key)(?:[._-]|$)/i.test(name) || /\.(?:pem|key|p12|pfx|kdbx)$/i.test(name);
  }) || parts.slice(0, -1).some(p => GENERATED_DIRECTORIES.has(p.trim().toLowerCase()))) return null;
  return parts.join("/");
}

export function builderAttachmentType(name: string, declared = "") {
  const base = name.split("/").at(-1) ?? "";
  const ext = /\.([a-z0-9]+)$/i.exec(base)?.[1].toLowerCase() ?? "";
  if (ext) return Object.hasOwn(BUILDER_FILE_TYPES, ext) ? BUILDER_FILE_TYPES[ext] : "";
  const mime = declared.split(";")[0].trim().toLowerCase();
  if ((BUILDER_IMAGE_TYPES as readonly string[]).includes(mime) || mime === "application/pdf") return mime;
  if (/^(?:readme|license|licence|makefile|dockerfile|gemfile|procfile|changelog)$/i.test(base)) return "text/plain";
  return "";
}
