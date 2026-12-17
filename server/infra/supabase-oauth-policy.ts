import { unavailable } from "../http.ts";
const refPattern = /^[a-z0-9]{20}$/;
const tokenPattern = /^[A-Za-z0-9+_./=~-]{24,4096}$/;
const scopesAllowed = new Set(["projects:read","database:read","database:write","secrets:read","api_keys:read"]);
export type TokenGrant = { accessToken:string; refreshToken:string; expiresAt:number; projectRef:string };

export function readScopedToken(raw:unknown, expectedRef?:string):TokenGrant {
  const row=raw as {project_refs?:unknown;scope?:unknown;access_token?:unknown;refresh_token?:unknown;token_type?:unknown;expires_in?:unknown};
  if (!row || !Array.isArray(row.project_refs) || row.project_refs.length!==1 || typeof row.project_refs[0]!=="string"
    || !refPattern.test(row.project_refs[0]) || (expectedRef && row.project_refs[0]!==expectedRef)) {
    throw unavailable("In Supabase, authorize exactly one development project. Organization-wide or multi-project grants are not accepted.");
  }
  const scopes = typeof row.scope==="string" ? row.scope.trim().split(/\s+/) : [];
  if (!scopes.includes("projects:read") || !scopes.includes("database:write")
    || !scopes.some(s=>s==="secrets:read"||s==="api_keys:read") || scopes.some(s=>!scopesAllowed.has(s))) {
    throw unavailable("Supabase did not grant exactly the supported development permissions.");
  }
  if (typeof row.access_token!=="string" || !tokenPattern.test(row.access_token) || typeof row.refresh_token!=="string" || !tokenPattern.test(row.refresh_token)
    || typeof row.token_type!=="string" || row.token_type.toLowerCase()!=="bearer"
    || typeof row.expires_in!=="number" || !Number.isFinite(row.expires_in) || row.expires_in<=60 || row.expires_in>86_400*7) {
    throw unavailable("Supabase did not return a usable secure connection.");
  }
  return {accessToken:row.access_token,refreshToken:row.refresh_token,expiresAt:Date.now()+row.expires_in*1000,projectRef:row.project_refs[0]};
}
