import { builderAttachmentType, BUILDER_IMAGE_TYPES } from "../src/lib/attachment-limits.ts";

const imageTypes = BUILDER_IMAGE_TYPES;
export type ImageMediaType = typeof imageTypes[number];
export const isImageType = (v: string): v is ImageMediaType => (imageTypes as readonly string[]).includes(v);
const textTypes = new Set(["text/plain", "text/markdown", "text/csv", "text/html", "application/json", "text/css",
  "text/javascript", "application/javascript", "text/typescript", "application/typescript", "text/xml", "application/xml",
  "text/yaml", "application/yaml", "application/x-yaml", "application/sql"]);
export const isTextType = (v: string) => textTypes.has(v);

export const attachmentType = builderAttachmentType;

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
