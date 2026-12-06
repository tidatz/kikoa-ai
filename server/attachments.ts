import { getStore } from "@netlify/blobs";
import { AppError, bad, forbidden } from "./http.ts";
import { fetchPublicText, htmlToText } from "./infra/safe-fetch.ts";
import { attachmentPath, BUILDER_REFERENCE_LIMIT, BUILDER_TOTAL_BYTE_LIMIT, BUILDER_IMAGE_LIMIT, BUILDER_PDF_LIMIT, BUILDER_MEDIA_BYTE_LIMIT, BUILDER_IMAGE_BYTE_LIMIT, BUILDER_DOCUMENT_BYTE_LIMIT } from "../src/lib/attachment-limits.ts";
import { attachmentName, isImageType, isTextType, validAttachmentBytes, type ImageMediaType } from "./attachment-format.ts";

export type MediaReferences = {
  references: { name: string; text?: string; note?: string }[];
  images: { mediaType: ImageMediaType; base64: string }[];
  documents: { mediaType: "application/pdf"; base64: string; name: string }[];
  mediaKeys: string[];
};

export async function resolveReferences(userId: string, refs: { key?: string; url?: string }[]): Promise<MediaReferences> {
  const references: MediaReferences["references"] = [];
  const images: MediaReferences["images"] = [];
  const documents: MediaReferences["documents"] = [];
  const mediaKeys: string[] = [];
  if (refs.length > BUILDER_REFERENCE_LIMIT) throw bad("Attach at most six files or reference links per request.");
  let mediaBytes = 0;
  let totalBytes = 0;
  const seen = new Set<string>();
  for (const r of refs) {
    if (r.key) {
      if (!r.key.startsWith(`${userId}/`) || !/^[0-9a-f]{24}$/.test(r.key.slice(userId.length + 1))) throw forbidden();
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      const res = await getStore("kikoa-uploads").getWithMetadata(r.key, { type: "arrayBuffer" });
      if (!res?.data) throw bad("A reference file is no longer available. Attach it again.");
      const storedName = String(res.metadata?.name ?? "");
      const name = storedName ? attachmentPath(storedName) : attachmentName(storedName);
      if (!name) throw bad("An attachment has an invalid or excluded path. Remove it and attach a supported file.");

      const type = String(res.metadata?.type ?? "");
      const bytes = Buffer.from(res.data as ArrayBuffer);
      if (bytes.length > (isImageType(type) ? BUILDER_IMAGE_BYTE_LIMIT : BUILDER_DOCUMENT_BYTE_LIMIT) || !validAttachmentBytes(bytes, type)) {
        throw bad(`“${name}” does not match its format or is too large. Attach it again as a supported file.`);
      }
      totalBytes += bytes.length;
      if (totalBytes > BUILDER_TOTAL_BYTE_LIMIT) throw bad("Attachments must total 8 MB or less.");
      if (isImageType(type) || type === "application/pdf") {
        mediaKeys.push(r.key);
        mediaBytes += bytes.length;
        if (mediaBytes > BUILDER_MEDIA_BYTE_LIMIT) throw bad("Images and PDFs together must be 4 MB or less.");
        if (isImageType(type)) {
          if (images.length >= BUILDER_IMAGE_LIMIT) throw bad("Attach no more than two images per request.");
          images.push({ mediaType: type, base64: bytes.toString("base64") });
        } else {
          if (documents.length >= BUILDER_PDF_LIMIT) throw bad("Attach no more than one PDF per request.");
          documents.push({ mediaType: type, base64: bytes.toString("base64"), name });
        }
      } else if (isTextType(type)) {
        const content = bytes.toString("utf8");
        references.push({ name, text: content.slice(0, 12_000) });
      }
    } else if (r.url) {
      if (seen.has(r.url)) continue;
      seen.add(r.url);
      const page = await fetchPublicText(r.url, 300_000).catch(e => {
        if (e instanceof AppError) throw e;
        throw bad("One of the reference links could not be opened. Check the URL and try again.");
      });
      references.push({ name: page.url, text: (page.contentType.includes("html") ? htmlToText(page.text) : page.text).slice(0, 12_000) });
    }
  }
  return { references, images, documents, mediaKeys };
}

export function referenceText(refs: MediaReferences["references"] = []) {
  const material = refs.filter(r => r.text);
  const perFile = Math.min(6_000, Math.floor(18_000 / Math.max(1, material.length)));
  return material.map(r => {
    const input = String(r.text);
    return `--- Reference: ${r.name.replace(/[\r\n]/g, " ").slice(0, 220)} ---\n${input.slice(0, perFile)}${input.length >= perFile ? "\n[Excerpt: the remainder was not sent to the model.]" : ""}`;
  }).join("\n\n");
}

/** Rehydrate binary references from private Blob storage only when the worker needs them. */
export async function loadReferenceMedia(userId: string, keys: string[] = []) {
  const { images, documents } = await resolveReferences(userId, keys.map(key => ({ key })));
  return { images, documents };
}
