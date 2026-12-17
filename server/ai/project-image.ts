const MAX_BYTES = 240_000;
export const imagePath = (jobId: string) => "assets/kikoa-image-" + jobId + ".svg";
export const imagePathValid = (path: string) => /^assets\/kikoa-image-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.svg$/.test(path);
export const IMAGE_FORMATS = { square: ["1024x1024", 1024, 1024], landscape: ["1536x1024", 1536, 1024], portrait: ["1024x1536", 1024, 1536] } as const;
export type ImageShape = keyof typeof IMAGE_FORMATS;

export function imagePilotSlot(userId: string, projectId: string, requestOrigin: string, env: NodeJS.ProcessEnv = process.env) {
  const slot = env.KIKOA_IMAGE_PILOT_SLOT;
  return env.KIKOA_IMAGE_PILOT_ENABLED === "true" && slot && /^[a-zA-Z0-9_-]{8,50}$/.test(slot)
    && /^https:\/\/deploy-preview-[1-9][0-9]*--[a-z0-9-]+\.netlify\.app$/.test(requestOrigin)
    && env.KIKOA_IMAGE_PILOT_ORIGIN === requestOrigin
    && env.KIKOA_IMAGE_PILOT_USER_ID === userId && env.KIKOA_IMAGE_PILOT_PROJECT_ID === projectId
    && env.KIKOA_IMAGE_OPENAI_KEY ? slot : null;
}

export function supportedImageProject(profile: string | null) {
  return profile === "static-web" || profile === "static-supabase";
}

export type GenerateImage = (body: {
  model: "gpt-image-2.6-flare"; prompt: string; size: typeof IMAGE_FORMATS[ImageShape][0]; quality: "low";
  n: 1; output_format: "webp"; output_compression: 65; moderation: "auto";
}) => Promise<{ data?: { b64_json?: string }[] }>;

function webpBytes(base64: string): Buffer {
  if (!base64 || base64.length > Math.ceil(MAX_BYTES / 3) * 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64))
    throw new Error("The returned image is missing, invalid, or too large.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.toString("base64") !== base64 || bytes.length < 20 || bytes.length > MAX_BYTES
    || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) + 8 !== bytes.length
    || bytes.toString("ascii", 8, 12) !== "WEBP"
    || !["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16)))
    throw new Error("The returned image is not a valid WebP asset.");
  return bytes;
}
const svg = (b64: string, width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/webp;base64,${b64}"/></svg>`;

export async function createProjectImage(generate: GenerateImage, prompt: string, shape: ImageShape) {
  const [size, width, height] = IMAGE_FORMATS[shape];
  let output;
  try {
    output = await generate({ model: "gpt-image-2.6-flare", prompt, n: 1, size, quality: "low",
      output_format: "webp", output_compression: 65, moderation: "auto" });
  } catch {
    // Never log the prompt or upstream failure payload.
    throw new Error("Image generation did not return a result. The pilot will not retry automatically.");
  }
  if (output.data?.length !== 1) throw new Error("The image service did not return exactly one image.");
  const b64 = output.data[0].b64_json ?? "";
  webpBytes(b64);
  return svg(b64, width, height);
}

/** Decode only our deterministic raster wrapper. Never return an arbitrary SVG from the private image endpoint. */
export function imageDownload(content: string): Buffer | null {
  if (content.length > Math.ceil(MAX_BYTES / 3) * 4 + 256) return null;
  const match = content.match(/href="data:image\/webp;base64,([a-zA-Z0-9+/=]+)"\/><\/svg>$/);
  if (!match || !Object.values(IMAGE_FORMATS).some(([, w, h]) => svg(match[1], w, h) === content)) return null;
  try { return webpBytes(match[1]); } catch { return null; }
}
