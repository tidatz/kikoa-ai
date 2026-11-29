import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { bad } from "../http.ts";

/** SSRF protection: blocks loopback, private, link-local, unique-local and metadata addresses. */
function isPrivate(ip: string) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") ||
    v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.") || v.startsWith("::ffff:169.254.");
}

async function assertPublic(url: URL) {
  if (!["http:", "https:"].includes(url.protocol)) throw bad("Only http and https URLs are allowed.");
  if (url.username || url.password) throw bad("URLs with credentials are not allowed.");
  const addrs = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw bad(`Could not resolve ${url.hostname}.`);
  if (addrs.some((a) => isPrivate(a.address))) throw bad("That address is not reachable from KIKOA.");
}

/** Fetches a user-supplied URL (GET only), re-checking every redirect, returning at most maxBytes of text. */
export async function fetchPublicText(input: string, maxBytes = 200_000) {
  let url = new URL(input);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: { "user-agent": "KIKOA-Reference-Fetcher/1.0" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    if (!res.ok) throw bad(`Reference URL returned HTTP ${res.status}.`);
    const reader = res.body?.getReader();
    let received = 0; const chunks: Uint8Array[] = [];
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length; chunks.push(value);
      if (received >= maxBytes) { await reader.cancel(); break; }
    }
    return { url: url.toString(), contentType: res.headers.get("content-type") ?? "", text: Buffer.concat(chunks).toString("utf8").slice(0, maxBytes) };
  }
  throw bad("Too many redirects.");
}

export function htmlToText(html: string) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
