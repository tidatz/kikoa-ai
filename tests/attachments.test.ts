import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentName, attachmentType, validAttachmentBytes } from "../server/attachment-format.ts";
import { anthropicReferenceParts, geminiReferenceParts, openAiReferenceParts, type AiMedia } from "../server/ai/attachment-parts.ts";
import { referenceText } from "../server/attachments.ts";
import { BUILDER_PROMPT_LIMIT } from "../src/lib/attachment-limits.ts";

const pdf = Buffer.from("%PDF-1.7\n1 0 obj\nendobj\n%%EOF");
const png = Buffer.from("89504e470d0a1a0a0000000d", "hex");
const media: AiMedia = {
  images: [{ mediaType: "image/png", base64: png.toString("base64") }],
  documents: [{ mediaType: "application/pdf", name: "brief.pdf", base64: pdf.toString("base64") }],
};

test("known upload types are identified without treating arbitrary files as text", () => {
  assert.equal(attachmentType("slides.pdf", "application/octet-stream"), "application/pdf");
  assert.equal(attachmentType("design.ts", ""), "text/plain");
  assert.equal(attachmentType("records.csv", "application/vnd.ms-excel"), "text/csv");
  assert.equal(attachmentType("programme.exe", ""), "");
  assert.equal(attachmentName("../private/brief\r\n.pdf"), "brief  .pdf");
});

test("format checks reject mislabelled media and binary text", () => {
  assert(validAttachmentBytes(png, "image/png"));
  assert(!validAttachmentBytes(png, "image/jpeg"));
  assert(validAttachmentBytes(pdf, "application/pdf"));
  assert(!validAttachmentBytes(Buffer.from("%PDF not valid"), "application/pdf"));
  assert(validAttachmentBytes(Buffer.from("Kiswahili: mradi wa Zanzibar"), "text/plain"));
  assert(!validAttachmentBytes(Buffer.from([0x61, 0, 0xff]), "text/plain"));
});

test("the providers receive actual image and PDF bytes as native media parts", () => {
  const anthropic = anthropicReferenceParts(media);
  assert.equal(anthropic[1].type, "document");
  if (anthropic[1].type !== "document") throw Error("Missing PDF block");
  assert.equal(anthropic[1].source.data, media.documents![0].base64);
  const openai = openAiReferenceParts(media);
  assert.equal(openai[0].type, "image_url");
  assert.equal(openai[1].type, "file");
  if (openai[1].type !== "file") throw Error("Missing PDF block");
  assert(openai[1].file.file_data.startsWith("data:application/pdf;base64,"));
  assert.equal(geminiReferenceParts(media)[1].inlineData.mimeType, "application/pdf");
  assert.throws(() => geminiReferenceParts({images:[{mediaType:"image/gif",base64:"AA=="}]}), /Convert the image/);
});

test("each reference is represented with a bounded and labeled excerpt", () => {
  const refs = Array.from({length:6}, (_, n) => ({name:`reference-${n}`, text:"x".repeat(12_000)}));
  const payload = referenceText(refs);
  refs.forEach(r => assert(payload.includes(r.name)));
  assert.equal(payload.match(/\[Excerpt:/g)?.length, 6);
  assert(payload.length < 19_000);
  assert.equal(BUILDER_PROMPT_LIMIT, 30_000);
});
