import type { ImageMediaType } from "../attachment-format.ts";

export interface AiMedia {
  images?: { mediaType: ImageMediaType; base64: string }[];
  documents?: { mediaType: "application/pdf"; base64: string; name: string }[];
}

export function anthropicReferenceParts(call: AiMedia) {
  return [
    ...(call.images ?? []).map(i => ({
      type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.base64 },
    })),
    ...(call.documents ?? []).map(d => ({
      type: "document" as const, title: d.name,
      source: { type: "base64" as const, media_type: d.mediaType, data: d.base64 },
    })),
  ];
}

export function openAiReferenceParts(call: AiMedia) {
  return [
    ...(call.images ?? []).map(i => ({
      type: "image_url" as const, image_url: { url: `data:${i.mediaType};base64,${i.base64}` },
    })),
    ...(call.documents ?? []).map(d => ({
      type: "file" as const, file: { filename: d.name.toLowerCase().endsWith(".pdf") ? d.name : `${d.name}.pdf`, file_data: `data:${d.mediaType};base64,${d.base64}` },
    })),
  ];
}

export function geminiReferenceParts(call: AiMedia) {
  if (call.images?.some(i => i.mediaType === "image/gif")) {
    throw new Error("The configured Gemini model does not accept GIF references. Convert the image to PNG or JPEG and try again.");
  }
  return [...(call.images ?? []), ...(call.documents ?? [])]
    .map(r => ({ inlineData: { mimeType: r.mediaType, data: r.base64 } }));
}
