const imageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type ImageMediaType = typeof imageTypes[number];
export const isImageType = (v: string): v is ImageMediaType => (imageTypes as readonly string[]).includes(v);
const typeByExt: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
  json: "application/json", html: "text/html", css: "text/css", js: "text/plain", ts: "text/plain",
  xml: "text/plain", yml: "text/plain", yaml: "text/plain", sql: "text/plain",
};
const textTypes = new Set(["text/plain", "text/markdown", "text/csv", "text/html", "application/json", "text/css",
  "text/javascript", "application/javascript", "text/typescript", "application/typescript", "text/xml", "application/xml",
  "text/yaml", "application/yaml", "application/x-yaml", "application/sql"]);
export const isTextType = (v: string) => textTypes.has(v);

export function attachmentType(name: string, declared: string) {
  const mime = declared.split(";")[0].trim().toLowerCase();
  if (mime === "application/vnd.ms-excel" && /\.csv$/i.test(name)) return "text/csv";
  if (mime && mime !== "application/octet-stream") return mime;
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
  return Object.hasOwn(typeByExt, ext) ? typeByExt[ext] : "";
}

export function validAttachmentBytes(bytes: Buffer, type: string): boolean {
  const header = bytes.subarray(0, 12);
  switch (type) {
    case "image/png": return header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/jpeg": return header.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/gif": return /^(GIF87a|GIF89a)$/.test(header.subarray(0, 6).toString("ascii"));
    case "image/webp": return header.subarray(0, 4).toString("ascii") === "RIFF" && header.subarray(8, 12).toString("ascii") === "WEBP";
    case "application/pdf": return /^%PDF-\d\.\d/.test(header.toString("ascii"));
    default:
      if (!isTextType(type)) return false;
      try { return bytes.length > 0 && !new TextDecoder("utf-8", {fatal: true}).decode(bytes).includes("\0"); }
      catch { return false; }
  }
}

export function attachmentName(name: string) {
  return name.replace(/[\x00-\x1f\x7f]/g, " ").split(/[\\/]/).at(-1)?.trim().slice(0, 120) || "reference";
}
