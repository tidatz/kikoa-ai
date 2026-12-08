import { createHash, randomUUID } from "node:crypto";
import { templateContract, type FullStackTemplateId } from "../engine/template-contracts.ts";
import type { DbEnvironment } from "./browser-db-config.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const HASH = /^[a-f0-9]{64}$/;
const REF = /^[a-z0-9]{20}$/;
class RuntimeVerificationError extends Error {}

export type RuntimeMetadata = {
  id: string; slug: string; status: string; version: number; verify_jwt: boolean; ezbr_sha256: string;
};
export type TemplateRuntimeReceipt = {
  schemaVersion: 1; templateId: "payline"; actorId: string; databaseId: string; projectRef: string; environment: DbEnvironment;
  functionSlug: "payline"; functionId: string; functionVersion: number; bundleSha256: string;
  sourceHash: string; configHash: string; verifyJwt: false; recordedAt: string;
};
export type TemplateRuntimeBinding = Pick<TemplateRuntimeReceipt,
  "functionSlug" | "functionId" | "functionVersion" | "bundleSha256" | "sourceHash" | "configHash" | "verifyJwt">;
export type TemplateRuntimeEvidence = {
  templateId: "payline"; databaseId: string; projectRef: string; environment: DbEnvironment;
  verified: true; checkedAt: string; binding: TemplateRuntimeBinding;
};
export type RuntimeInput = {
  templateId: FullStackTemplateId; databaseId: string; projectRef: string; environment: DbEnvironment;
  publicKey: string; files: Record<string, string>; receipt: unknown;
};

/** Includes every function source/helper, so changing an imported local file invalidates the receipt too. */
export function templateRuntimeSource(files: Record<string, string>, templateId: FullStackTemplateId = "payline") {
  const runtime = templateContract(templateId)?.runtime;
  if (!runtime) throw new Error("This template has no server runtime contract.");
  for (const path of [...runtime.requiredSources, runtime.configPath]) if (!files[path]?.trim()) throw new Error(`Required runtime file ${path} is missing.`);
  const config = files[runtime.configPath];
  const parsedConfig = config.replace(/\r\n/g, "\n");
  const sections = [...parsedConfig.matchAll(/^[\t ]*\[functions\.payline\][\t ]*(?:#.*)?$/gm)];
  if (sections.length !== 1) throw new Error("Payline needs one explicit function configuration section.");
  const section = parsedConfig.slice(sections[0].index! + sections[0][0].length).split(/^[\t ]*\[/m)[0];
  const flags = [...section.matchAll(/^[\t ]*verify_jwt[\t ]*=[\t ]*(true|false)[\t ]*(?:#.*)?$/gm)];
  if (flags.length !== 1 || flags[0][1] !== "false") throw new Error("Payline must handle webhook signatures and checkout authorization in its verified server function.");
  const entrypoints = [...section.matchAll(/^[\t ]*entrypoint[\t ]*=[\t ]*(["'])(?:\.\/)?functions\/payline\/index\.ts\1[\t ]*(?:#.*)?$/gm)];
  if (entrypoints.length > 1 || section.split(/\r?\n/).some(line => line.trim() && !line.trim().startsWith("#")
    && !/^[\t ]*verify_jwt[\t ]*=[\t ]*false[\t ]*(?:#.*)?$/.test(line)
    && !/^[\t ]*entrypoint[\t ]*=[\t ]*(["'])(?:\.\/)?functions\/payline\/index\.ts\1[\t ]*(?:#.*)?$/.test(line))) {
    throw new Error("Payline function configuration must use its checkpoint entrypoint and verify_jwt=false; other runtime options are not supported by this deployment route.");
  }
  const sources = Object.entries(files).filter(([path]) => path.startsWith("supabase/functions/"));
  if (sources.some(([path, content]) => typeof content !== "string" || !/^[A-Za-z0-9_./-]+$/.test(path)
    || path.split("/").some(part => !part || part.startsWith(".")))) {
    throw new Error("Payline function source contains a hidden or invalid file path. Keep secrets in Supabase Secrets.");
  }
  const sourceFiles = Object.fromEntries(sources.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  const manifest = Object.entries(sourceFiles).map(([path, content]) => ({ path, checksum: digest(content) }));
  return { sourceFiles, manifest, sourceHash: digest(JSON.stringify(manifest)), configHash: digest(config), entrypoint: runtime.entrypoint, configPath: runtime.configPath };
}

function validMetadata(metadata: unknown): metadata is RuntimeMetadata {
  const value = metadata as RuntimeMetadata | null;
  return !!value && typeof value.id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value.id)
    && value.slug === "payline" && value.status === "ACTIVE" && Number.isSafeInteger(value.version) && value.version > 0
    && value.verify_jwt === false && HASH.test(value.ezbr_sha256);
}

/** Call only after the server uploads these exact files successfully; never accept a receipt from the browser. */
export function createTemplateRuntimeReceipt(input: {
  templateId: "payline"; actorId: string; databaseId: string; projectRef: string; environment: DbEnvironment;
  files: Record<string, string>; metadata: unknown; now?: number;
}): TemplateRuntimeReceipt {
  if (!input.actorId || !input.databaseId || !REF.test(input.projectRef) || !["development", "production"].includes(input.environment)
    || !validMetadata(input.metadata)) throw new Error("Supabase did not confirm an active, identifiable Payline function deployment.");
  const source = templateRuntimeSource(input.files, input.templateId);
  const metadata = input.metadata;
  return { schemaVersion: 1, templateId: "payline", actorId: input.actorId, databaseId: input.databaseId,
    projectRef: input.projectRef, environment: input.environment, functionSlug: "payline", functionId: metadata.id,
    functionVersion: metadata.version, bundleSha256: metadata.ezbr_sha256, sourceHash: source.sourceHash, configHash: source.configHash,
    verifyJwt: false, recordedAt: new Date(input.now ?? Date.now()).toISOString() };
}

export function readTemplateRuntimeReceipt(settings: unknown, templateId: FullStackTemplateId, environment: DbEnvironment): unknown {
  return (settings as { templateRuntimes?: Record<string, Partial<Record<DbEnvironment, unknown>>> } | null)?.templateRuntimes?.[templateId]?.[environment] ?? null;
}

function checkedReceipt(input: RuntimeInput): TemplateRuntimeReceipt {
  const receipt = input.receipt as TemplateRuntimeReceipt | null;
  const source = templateRuntimeSource(input.files, input.templateId);
  if (!receipt || receipt.schemaVersion !== 1 || receipt.templateId !== "payline" || input.templateId !== "payline"
    || typeof receipt.actorId !== "string" || !receipt.actorId || receipt.databaseId !== input.databaseId
    || receipt.projectRef !== input.projectRef || !REF.test(receipt.projectRef) || receipt.environment !== input.environment
    || receipt.functionSlug !== "payline" || !/^[a-zA-Z0-9_-]{1,128}$/.test(receipt.functionId)
    || !Number.isSafeInteger(receipt.functionVersion) || receipt.functionVersion < 1 || !HASH.test(receipt.bundleSha256)
    || receipt.verifyJwt !== false || receipt.sourceHash !== source.sourceHash || receipt.configHash !== source.configHash
    || !Number.isFinite(new Date(receipt.recordedAt).getTime())) {
    throw new Error("Deploy the exact Payline server files and configuration to this database, then verify the backend before publishing.");
  }
  return receipt;
}

export function runtimeReceiptMatches(input: RuntimeInput) {
  try { return { receipt: checkedReceipt(input), error: null } as const; }
  catch (error) { return { receipt: null, error: (error as Error).message } as const; }
}

function metadataMatches(receipt: TemplateRuntimeReceipt, metadata: unknown) {
  return validMetadata(metadata) && metadata.id === receipt.functionId && metadata.version === receipt.functionVersion
    && metadata.ezbr_sha256 === receipt.bundleSha256;
}

export async function verifyTemplateRuntime(input: RuntimeInput, adapters: {
  metadata: (receipt: TemplateRuntimeReceipt) => Promise<unknown>;
  health: (receipt: TemplateRuntimeReceipt, probe: string) => Promise<unknown>;
  now?: () => number; probe?: () => string;
}): Promise<{ evidence: TemplateRuntimeEvidence | null; error: string | null }> {
  const verified = runtimeReceiptMatches(input);
  if (!verified.receipt) return { evidence: null, error: verified.error };
  const receipt = verified.receipt;
  try {
    if (!metadataMatches(receipt, await adapters.metadata(receipt))) throw new RuntimeVerificationError("Payline's deployed function version or configuration no longer matches its trusted deployment receipt.");
    const probe = (adapters.probe ?? randomUUID)();
    const health = await adapters.health(receipt, probe) as any;
    const deploymentId = `${receipt.projectRef}_${receipt.functionId}_${receipt.functionVersion}`;
    if (health?.ok !== true || health.template !== "payline" || health.contractVersion !== 1 || health.projectRef !== receipt.projectRef
      || health.deploymentId !== deploymentId || health.probe !== probe || health.checks?.database !== true
      || health.checks?.providerConfigured !== true || health.checks?.webhookConfigured !== true) {
      throw new RuntimeVerificationError("Payline's database, payment provider or signed-webhook configuration is not ready.");
    }
    // A redeploy between the first metadata read and health request invalidates the proof.
    if (!metadataMatches(receipt, await adapters.metadata(receipt))) throw new RuntimeVerificationError("Payline changed during backend verification. Verify the deployed function again.");
    const { functionSlug, functionId, functionVersion, bundleSha256, sourceHash, configHash, verifyJwt } = receipt;
    return { error: null, evidence: { templateId: "payline", databaseId: input.databaseId, projectRef: input.projectRef,
      environment: input.environment, verified: true, checkedAt: new Date((adapters.now ?? Date.now)()).toISOString(),
      binding: { functionSlug, functionId, functionVersion, bundleSha256, sourceHash, configHash, verifyJwt } } };
  } catch (error) {
    // Return our own messages only; provider bodies or credential-bearing errors never enter project responses.
    const message = error instanceof RuntimeVerificationError ? error.message : "Payline backend verification could not complete. Check the function deployment and Supabase connection.";
    return { evidence: null, error: message };
  }
}

export function runtimeEvidenceMatches(input: Omit<RuntimeInput, "receipt" | "publicKey">, evidence: TemplateRuntimeEvidence | null | undefined, now = Date.now()) {
  try {
    const source = templateRuntimeSource(input.files, input.templateId);
    const checkedAt = new Date(evidence?.checkedAt ?? "").getTime();
    const binding = evidence?.binding;
    return !!evidence && evidence.verified === true && evidence.templateId === input.templateId
      && evidence.databaseId === input.databaseId && evidence.projectRef === input.projectRef && evidence.environment === input.environment
      && Number.isFinite(checkedAt) && checkedAt <= now + 5000 && checkedAt >= now - 60_000
      && !!binding && binding.functionSlug === "payline" && /^[a-zA-Z0-9_-]{1,128}$/.test(binding.functionId)
      && Number.isSafeInteger(binding.functionVersion) && binding.functionVersion > 0 && HASH.test(binding.bundleSha256)
      && binding.sourceHash === source.sourceHash && binding.configHash === source.configHash && binding.verifyJwt === false;
  } catch { return false; }
}
