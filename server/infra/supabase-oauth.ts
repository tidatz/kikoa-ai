import { and,eq,sql } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { integrations } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { decryptSecret, encryptSecret } from "../crypto.ts";
import { unavailable } from "../http.ts";
import { readScopedToken,type TokenGrant } from "./supabase-oauth-policy.ts";

export const OAUTH_CALLBACK = "/api/supabase-oauth/callback";
export const OAUTH_COOKIE = "__Host-kikoa-supabase-oauth";
export const OAUTH_TTL = 600;
const API = "https://api.supabase.com";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const refPattern = /^[a-z0-9]{20}$/;
type OAuthConfig = { clientId:string; clientSecret:string; origin:string; redirectUri:string };
type OAuthState = { userId:string; projectId:string; specId:string; verifier:string; state:string; origin:string; expiresAt:number };
type SavedGrant = { projectRef:string; name:string; specId:string; oauthClientId:string };

export function oauthConfig():OAuthConfig|null {
  if (process.env.KIKOA_SUPABASE_OAUTH_ENABLED !== "true") return null;
  const clientId = process.env.KIKOA_SUPABASE_OAUTH_CLIENT_ID ?? "";
  const clientSecret = process.env.KIKOA_SUPABASE_OAUTH_CLIENT_SECRET ?? "";
  const value = process.env.KIKOA_SUPABASE_OAUTH_ORIGIN ?? "";
  if (!uuid.test(clientId) || !clientSecret || /[\r\n]/.test(clientSecret)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || value !== url.origin || url.username || url.password) return null;
    // A production configuration inherited by another Netlify deploy must not open the vault there.
    if (process.env.DEPLOY_PRIME_URL && new URL(process.env.DEPLOY_PRIME_URL).origin !== url.origin) return null;
    return {clientId,clientSecret,origin:url.origin,redirectUri:url.origin+OAUTH_CALLBACK};
  } catch { return null; }
}
export async function beginSupabaseConsent(config:OAuthConfig, input:{userId:string;projectId:string;specId:string}) {
  const payload:OAuthState = {...input,origin:config.origin,expiresAt:Date.now()+OAUTH_TTL*1000,
    state:randomBytes(32).toString("base64url"),verifier:randomBytes(48).toString("base64url")};
  const u = new URL("/v1/oauth/authorize", API);
  u.searchParams.set("client_id",config.clientId);
  u.searchParams.set("response_type","code");
  u.searchParams.set("redirect_uri",config.redirectUri);
  u.searchParams.set("state",payload.state);
  u.searchParams.set("code_challenge",createHash("sha256").update(payload.verifier).digest("base64url"));
  u.searchParams.set("code_challenge_method","S256");
  return {authorizationUrl:u.href,cookie:await encryptSecret(JSON.stringify(payload))};
}
export async function verifySupabaseConsent(cookie:string|undefined,state:string|undefined,userId:string,origin:string) {
  if (!cookie || cookie.length>3800 || !state || !/^[\w-]{43}$/.test(state)) return null;
  try {
    const p=JSON.parse(await decryptSecret(cookie)) as OAuthState;
    if (p.userId!==userId || p.origin!==origin || !uuid.test(p.projectId) || !uuid.test(p.specId)
      || typeof p.expiresAt!=="number" || !Number.isFinite(p.expiresAt) || p.expiresAt<=Date.now()
      || !/^[\w-]{43}$/.test(p.state) || !/^[\w-]{64}$/.test(p.verifier)
      || !timingSafeEqual(Buffer.from(p.state),Buffer.from(state))) return null;
    return p;
  } catch { return null; }
}

async function tokenRequest(cfg:OAuthConfig, params:URLSearchParams, expectedRef?:string) {
  const r = await fetch(API+"/v1/oauth/token", {
    method:"POST", redirect:"error",signal:AbortSignal.timeout(7000),
    headers:{authorization:"Basic "+Buffer.from(cfg.clientId+":"+cfg.clientSecret).toString("base64"),"content-type":"application/x-www-form-urlencoded"},
    body:params,
  }).catch(()=>{throw unavailable("Could not reach Supabase authorization. Try again.");});
  if (!r.ok) { await r.body?.cancel(); throw unavailable("Supabase authorization expired, was refused or was revoked. Reconnect from the workspace."); }
  return readScopedToken(await r.json().catch(()=>null),expectedRef);
}
export function exchangeSupabaseConsent(cfg:OAuthConfig,code:string,verifier:string) {
  if (!/^[\w.~-]{8,2048}$/.test(code)) throw unavailable("Supabase authorization code was not valid.");
  return tokenRequest(cfg,new URLSearchParams({grant_type:"authorization_code",code,code_verifier:verifier,redirect_uri:cfg.redirectUri}));
}
export function scopedProvider(projectId:string) {
  if (!uuid.test(projectId)) throw unavailable("Invalid KIKOA project for this grant.");
  return "supabase-oauth-dev:"+projectId;
}
export async function saveOAuthDevelopmentGrant(userId:string,projectId:string,grant:TokenGrant,meta:SavedGrant) {
  if (grant.projectRef !== meta.projectRef) throw unavailable("Supabase returned the wrong development project.");
  const secretEnc=await encryptSecret(JSON.stringify(grant));
  const provider=scopedProvider(projectId);
  await asSystem(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId+":"+provider},0))`);
    const [existing]=await tx.select({id:integrations.id,config:integrations.config}).from(integrations)
      .where(and(eq(integrations.ownerId,userId),eq(integrations.provider,provider),eq(integrations.scope,"user"))).for("update");
    if (existing && (existing.config as SavedGrant)?.projectRef!==meta.projectRef)
      throw unavailable("This workspace already authorized a different development project. The previous connection was not replaced.");
    const update={secretEnc,config:meta,label:"Scoped Supabase Development",status:"connected",lastVerifiedAt:new Date(),lastError:null};
    if(existing)await tx.update(integrations).set(update).where(eq(integrations.id,existing.id));
    else await tx.insert(integrations).values({...update,scope:"user",ownerId:userId,provider});
  });
}
export async function oauthDevelopmentGrant(userId:string,projectId:string):Promise<SavedGrant|null> {
  const cfg=oauthConfig();
  if(!cfg)return null;
  const [row]=await asSystem(tx=>tx.select({config:integrations.config}).from(integrations).where(and(eq(integrations.scope,"user"),
    eq(integrations.ownerId,userId),eq(integrations.provider,scopedProvider(projectId)),eq(integrations.status,"connected"))));
  const grant=row?.config as SavedGrant|undefined;
  return grant && grant.oauthClientId===cfg.clientId && refPattern.test(grant.projectRef) ? grant : null;
}
export async function oauthDevelopmentToken(userId:string,projectId:string,projectRef:string):Promise<string|null> {
  const cfg=oauthConfig();
  if(!cfg)return null;
  return asSystem(async tx=>{
    const [row]=await tx.select().from(integrations).where(and(eq(integrations.scope,"user"),eq(integrations.ownerId,userId),
      eq(integrations.provider,scopedProvider(projectId)),eq(integrations.status,"connected"))).for("update");
    if(!row)return null;
    const meta=row.config as SavedGrant;
    if(meta.projectRef!==projectRef || meta.oauthClientId!==cfg.clientId)
      throw unavailable("This authorization does not match the selected development project. No database was changed.");
    const stored=JSON.parse(await decryptSecret(row.secretEnc)) as TokenGrant;
    if(stored.projectRef!==projectRef)throw unavailable("The saved development grant no longer matches the selected database.");
    if(stored.expiresAt-Date.now()>60_000)return stored.accessToken;
    // The row lock keeps concurrent callers from reusing a rotating refresh token.
    const refreshed=await tokenRequest(cfg,new URLSearchParams({grant_type:"refresh_token",refresh_token:stored.refreshToken}),projectRef);
    await tx.update(integrations).set({secretEnc:await encryptSecret(JSON.stringify(refreshed)),lastVerifiedAt:new Date()})
      .where(eq(integrations.id,row.id));
    return refreshed.accessToken;
  });
}
