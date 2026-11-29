import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getStore } from "@netlify/blobs";

let cachedKey: Buffer | null = null;

/**
 * Master key for encrypting stored third-party credentials and signing internal tokens.
 * A random key is generated once and kept in a private, site-wide Netlify Blobs store, so every
 * deploy context (production, previews with copied data) decrypts the same records. Never exposed.
 */
export async function masterKey(): Promise<Buffer> {
  if (cachedKey) return cachedKey;
  const store = getStore({ name: "kikoa-keyring", consistency: "strong" });
  let hex: string | null = await store.get("master-key", { type: "text" });
  if (!hex) {
    await store.set("master-key", randomBytes(32).toString("hex") as string, { onlyIfNew: true } as any);
    hex = await store.get("master-key", { type: "text" });
  }
  if (!hex) throw new Error("Unable to initialise encryption key");
  return (cachedKey = Buffer.from(hex, "hex"));
}

export async function encryptSecret(plain: string): Promise<string> {
  const key = await masterKey();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
}

export async function decryptSecret(payload: string): Promise<string> {
  const [v, iv, tag, data] = payload.split(".");
  if (v !== "v1") throw new Error("Unknown secret format");
  const d = createDecipheriv("aes-256-gcm", await masterKey(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

async function subKey(purpose: string) {
  return createHmac("sha256", await masterKey()).update(`kikoa:${purpose}`).digest();
}

export async function sign(purpose: string, data: string): Promise<string> {
  return createHmac("sha256", await subKey(purpose)).update(data).digest("base64url");
}

export async function verifySignature(purpose: string, data: string, sig: string): Promise<boolean> {
  const expected = Buffer.from(await sign(purpose, data));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const sha1 = (s: string | Buffer) => createHash("sha1").update(s).digest("hex");
export const randomToken = (bytes = 16) => randomBytes(bytes).toString("hex");
export function safeEqualHex(a: string, b: string) {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
