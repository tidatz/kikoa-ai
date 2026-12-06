import https from "node:https";
import { isIPv4 } from "node:net";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import { HOST_KIND_HEADER, HOST_PROJECT_HEADER, matchesPublishedSite, normalHostname } from "./hosted-domains.ts";

type Result = { status: "active" | "pending"; validTo?: string; error?: string };

export function isPublicHostingAddress(address: string) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) &&
    !(a === 192 && b === 0 && (c === 0 || c === 2)) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

/**
 * Verify the customer's certificate and the actual KIKOA-served project on the known hosting IP.
 * This must be called with a previously verified provider address, never with a customer-supplied URL
 * or as a general outbound fetch. Pinning avoids re-resolving the customer hostname after DNS checks.
 */
export function probeCustomProject(hostname: string, address: string, projectId: string): Promise<Result> {
  if (normalHostname(hostname) !== hostname || !isPublicHostingAddress(address)) {
    return Promise.resolve({ status: "pending", error: "KIKOA's public hosting address could not be verified." });
  }
  return new Promise((resolve) => {
    const request = https.request({
      protocol: "https:", hostname: address, port: 443, servername: hostname,
      path: "/", method: "HEAD", agent: false, headers: { host: hostname }, rejectUnauthorized: true,
      checkServerIdentity: (_name, cert) => checkServerIdentity(hostname, cert),
      signal: AbortSignal.timeout(7000),
    }, (response) => {
      const certificate = (response.socket as TLSSocket).getPeerCertificate();
      const code = response.statusCode ?? 0;
      const matched = code >= 200 && code < 300 && matchesPublishedSite(response.headers[HOST_KIND_HEADER], response.headers[HOST_PROJECT_HEADER], { kind: "custom", projectId });
      response.resume();
      resolve(matched
        ? { status: "active", validTo: certificate?.valid_to }
        : { status: "pending", error: "HTTPS did not serve this KIKOA project yet." });
    });
    request.on("error", () => resolve({ status: "pending", error: "The domain's HTTPS certificate is not ready yet." }));
    request.end();
  });
}
