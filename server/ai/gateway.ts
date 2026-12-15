import { chooseModel } from "./policy.ts";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { getStore } from "@netlify/blobs";
import { agentRuns, usageLedger } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { getSetting, type ModelRoute, type RouteKey } from "../settings.ts";
import { platformSecret } from "../infra/integrations.ts";
import { sha256 } from "../crypto.ts";
import { anthropicReferenceParts, geminiReferenceParts, openAiReferenceParts, type AiMedia } from "./attachment-parts.ts";

/**
 * Provider-independent AI gateway. Callers ask for a *route* (requirements, codegen, ...);
 * the Super Admin routing table decides provider + model. Anthropic, OpenAI and Gemini run
 * through Netlify AI Gateway (no keys in code); OpenRouter uses an admin-supplied key.
 */
let anthropic: Anthropic | null = null;
let openai: OpenAI | null = null;
let gemini: GoogleGenAI | null = null;

export interface AiCall extends AiMedia {
  route: RouteKey; agentRole: string; system: string; prompt: string;
  ctx: { jobId?: string; projectId?: string; userId?: string; chargeable?: boolean };
  cacheable?: boolean; shortAnswer?: boolean;
}

export interface AiResult { text: string; inputTokens: number; outputTokens: number; model: string; provider: string; cacheHit: boolean }

async function invoke(route: ModelRoute, call: AiCall, timeoutMs: number): Promise<Omit<AiResult, "cacheHit">> {
  const signal = AbortSignal.timeout(timeoutMs);
  if (route.provider === "anthropic") {
    anthropic ??= new Anthropic();
    const content: any[] = [
      ...anthropicReferenceParts(call),
      { type: "text", text: call.prompt },
    ];
    const stream = anthropic.messages.stream({
      model: route.model, max_tokens: route.maxOutputTokens, system: call.system,
      messages: [{ role: "user", content }],
    }, { signal });
    const msg = await stream.finalMessage();
    const text = msg.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    if (msg.stop_reason === "max_tokens") throw new Error("Model output hit the token limit before finishing.");
    return { text, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens, model: route.model, provider: "anthropic" };
  }
  if (route.provider === "openai" || route.provider === "openrouter") {
    let client: OpenAI;
    if (route.provider === "openrouter") {
      const s = await platformSecret("openrouter");
      if (!s) throw new Error("OpenRouter is selected in model routing but no OpenRouter key is configured.");
      client = new OpenAI({ apiKey: s.secret.apiKey, baseURL: "https://openrouter.ai/api/v1" });
    } else client = openai ??= new OpenAI();
    const parts = openAiReferenceParts(call);
    const res = await client.chat.completions.create({
      model: route.model, max_completion_tokens: route.maxOutputTokens,
      messages: [{ role: "system", content: call.system }, { role: "user", content: parts.length ? [{ type: "text", text: call.prompt }, ...parts] : call.prompt }],
    }, { signal });
    if (res.choices[0]?.finish_reason === "length") throw new Error("Model output hit the token limit before finishing.");
    return { text: res.choices[0]?.message?.content ?? "", inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0, model: route.model, provider: route.provider };
  }
  gemini ??= new GoogleGenAI({});
  const parts = geminiReferenceParts(call);
  const res = await gemini.models.generateContent({
    model: route.model, contents: parts.length ? [{ role: "user", parts: [{ text: call.prompt }, ...parts] }] : call.prompt,
    config: { systemInstruction: call.system, maxOutputTokens: route.maxOutputTokens, abortSignal: signal },
  });
  if (res.candidates?.[0]?.finishReason === "MAX_TOKENS") throw new Error("Model output hit the token limit before finishing.");
  return { text: res.text ?? "", inputTokens: res.usageMetadata?.promptTokenCount ?? 0, outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0, model: route.model, provider: "gemini" };
}

export async function runAi(call: AiCall): Promise<AiResult> {
  const [routing,limits,costs] = await Promise.all([getSetting("ai.routing"),getSetting("ai.limits"),getSetting("ai.costs")]);
  const route = chooseModel(call,routing,costs);
  const cacheKey = sha256(JSON.stringify([call.ctx.userId,call.ctx.projectId,call.route,route.provider,route.model,route.maxOutputTokens,call.system,call.prompt]));
  const cache = call.cacheable !== false && !call.images?.length && !call.documents?.length ? getStore("kikoa-ai-cache") : null;
  if (cache) {
    const hit = await cache.get(cacheKey, { type: "json" }).catch(() => null) as any;
    if (hit?.text) {
      await record(call, route, { ...hit, inputTokens: 0, outputTokens: 0 }, 0, true, null, costs);
      return { ...hit, cacheHit: true };
    }
  }
  const started = Date.now();
  try {
    const out = await invoke(route, call, limits.providerTimeoutMs);
    await record(call, route, out, Date.now() - started, false, null, costs);
    if (cache) await cache.setJSON(cacheKey, { text: out.text, model: out.model, provider: out.provider }).catch(() => {});
    return { ...out, cacheHit: false };
  } catch (e) {
    await record(call, route, { inputTokens: 0, outputTokens: 0, model: route.model, provider: route.provider }, Date.now() - started, false, (e as Error).message, costs);
    throw e;
  }
}

async function record(call: AiCall, route: ModelRoute, out: { inputTokens: number; outputTokens: number; model: string; provider: string },
  durationMs: number, cacheHit: boolean, error: string | null, costs: Record<string, { input: number; output: number }>) {
  const price = costs[out.model];
  const micro = price ? Math.round(out.inputTokens * price.input + out.outputTokens * price.output) : 0;
  await asSystem(async (tx) => {
    const [run] = await tx.insert(agentRuns).values({
      jobId: call.ctx.jobId ?? null, projectId: call.ctx.projectId ?? null, userId: call.ctx.userId ?? null,
      agentRole: call.agentRole, routeKey: call.route, provider: route.provider, model: out.model,
      inputTokens: out.inputTokens, outputTokens: out.outputTokens, durationMs, cacheHit,
      status: error ? "failed" : "succeeded", error: error?.slice(0, 500) ?? null,
    }).returning();
    await tx.insert(usageLedger).values({
      userId: call.ctx.userId ?? null, projectId: call.ctx.projectId ?? null, jobId: call.ctx.jobId ?? null, agentRunId: run.id,
      routeKey: call.route, provider: route.provider, model: out.model, inputTokens: out.inputTokens, outputTokens: out.outputTokens,
      estimatedCostMicroUsd: micro, chargeable: call.ctx.chargeable !== false,
    });
  }).catch((e) => console.error("usage record failed", e.message));
}

/** Extracts the first JSON object from model output (tolerates code fences). */
export function parseJson<T = any>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Model did not return JSON.");
  return JSON.parse(candidate.slice(start, end + 1));
}
