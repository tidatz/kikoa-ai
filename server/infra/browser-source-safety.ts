// Never include matched values or filenames' contents in the error response.
const SECRETS = [
  /sb_secret_[A-Za-z0-9_-]{16,}/,
  /sk-(?:proj-|svcacct-)[A-Za-z0-9_-]{16,}/,
  /sk_(?:live|test)_[A-Za-z0-9_-]{16,}/,
  /(?:snp_|whsec_)[A-Za-z0-9_-]{16,}/,
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
];
export function hasBrowserCredential(source: string) {
  if (SECRETS.some(pattern => pattern.test(source))) return true;
  for (const match of source.matchAll(/\beyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+\b/g)) {
    if (match[1].length > 8192) continue;
    try {
      const role = JSON.parse(Buffer.from(match[1], "base64url").toString()).role;
      if (role === "service_role" || role === "authenticated") return true;
    } catch { /* not a valid JWT */ }
  }
  return false;
}
