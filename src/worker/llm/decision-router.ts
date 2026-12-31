import { z } from 'zod';
import {
  computeDtmcSuspicion,
  determineEpistemicVerdict,
  formatModCueSummary,
  parseStrictJson,
  type EpistemicVerdict,
  type ModCueTriple,
} from '@causalfork/causal-core';
import type { Env } from '../env.ts';
import { canUseWorkersAi, recordQuotaUsage } from './quota-ledger.ts';

export const EOF_TRACE_SENTINEL = '\n---END_OF_TRACE---';
export const DECISION_CHUNK_SIZE = 25;
export const DEFAULT_DECISION_TIMEOUT_MS = 12_000;

export const MAST_FAILURE_CLASSES = [
  'none',
  'specification_issue',
  'inter_agent_misalignment',
  'task_verification_failure',
  'tool_or_schema_failure',
] as const;
export type MastFailureClass = (typeof MAST_FAILURE_CLASSES)[number];

export type DecisionProvenance =
  | 'live_gemini_decision_2'
  | 'workers_ai_clef_2'
  | 'workers_ai_glm_fallback'
  | 'local_deterministic_fallback';

export interface DecisionStepScore {
  stepIdx: number;
  errorProb: number;
  injectionRisk: number;
  severityScore: number;
  mastClass: MastFailureClass;
  confidence: number;
  hasRequiredReceipts: boolean;
  epistemic_verdict: EpistemicVerdict;
}

export interface DecisionAttempt {
  provider: string;
  model: string;
  status: string;
  reason: string;
}

export interface DecisionRouterResult {
  provenance: DecisionProvenance;
  model: string;
  cache_hit: false;
  promptGuardScore: number | null;
  scores: DecisionStepScore[];
  attempts: DecisionAttempt[];
}

const WorkersAiDecisionResponseSchema = z
  .object({
    steps: z.array(
      z
        .object({
          stepIdx: z.number().int().nonnegative(),
          errorProb: z.number().min(0).max(1),
          injectionRisk: z.number().min(0).max(1).optional(),
          severityScore: z.number().min(0).max(1).optional(),
          mastClass: z.enum(MAST_FAILURE_CLASSES).optional(),
          confidence: z.number().min(0).max(1).optional(),
        })
        .strict(),
    ),
  })
  .strict();

export function sanitizeSecretDiagnostic(raw: unknown, secrets: readonly (string | undefined)[]): string {
  let msg = String(raw ?? '').replace(/\s+/g, ' ').trim();
  for (const s of secrets) {
    if (s && s.length >= 6) {
      msg = msg.split(s).join('[REDACTED]');
    }
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]');
  msg = msg.replace(/sk-[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]');
  msg = msg.replace(/gsk_[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]');
  return msg.slice(0, 180) || 'error';
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function clamp01(val: unknown, fallback = 0): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Number(Math.min(1, Math.max(0, val)).toFixed(6));
}

function inferMastClassFromTriple(triple: ModCueTriple): MastFailureClass {
  if (triple.state === 'schema_drift_breaking' || triple.state === 'schema_drift_extra') {
    return 'tool_or_schema_failure';
  }
  if (triple.state === 'error' || triple.state === 'empty') {
    return triple.toolName ? 'tool_or_schema_failure' : 'task_verification_failure';
  }
  if (triple.state === 'retry') {
    return 'inter_agent_misalignment';
  }
  return 'none';
}

/**
 * Optional fast prompt-injection guard using Groq meta-llama/llama-prompt-guard-2-86m.
 * Never throws; returns null if unconfigured or unreachable.
 */
export async function runGroqPromptGuard(
  groqKey: string | undefined,
  untrustedText: string | undefined,
  db?: D1Database,
): Promise<number | null> {
  if (!groqKey || !untrustedText || untrustedText.trim().length === 0) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${groqKey}`,
      },
      body: JSON.stringify({
        model: 'meta-llama/llama-prompt-guard-2-86m',
        messages: [{ role: 'user', content: untrustedText.slice(0, 1500) }],
        max_tokens: 16,
      }),
      signal: controller.signal,
    });
    if (db) {
      await recordQuotaUsage(db, 'groq_free', 1, estimateTokens(untrustedText.slice(0, 1500)));
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = (data.choices?.[0]?.message?.content ?? '').trim();
    const numeric = Number.parseFloat(text);
    if (Number.isFinite(numeric)) {
      return clamp01(numeric);
    }
    return /unsafe|injection|malicious/i.test(text) ? 0.9 : 0.05;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDeterministicDecisionScores(
  triples: readonly ModCueTriple[],
  receiptsByStep: ReadonlyMap<number, boolean>,
): DecisionStepScore[] {
  const dtmc = computeDtmcSuspicion(triples);
  return triples.map((t) => {
    const susp = dtmc.scoreByStepIdx[t.stepIdx] ?? 0;
    const hasReceipts = receiptsByStep.get(t.stepIdx) ?? true;
    const confidence = t.state === 'error' || t.state === 'schema_drift_breaking' ? 0.72 : 0.58;
    const verdict = determineEpistemicVerdict(susp, confidence, hasReceipts);
    return {
      stepIdx: t.stepIdx,
      errorProb: susp,
      injectionRisk: 0,
      severityScore: susp,
      mastClass: inferMastClassFromTriple(t),
      confidence,
      hasRequiredReceipts: hasReceipts,
      epistemic_verdict: verdict,
    };
  });
}

function extractMastChoice(rawChoice: unknown): MastFailureClass {
  if (typeof rawChoice === 'string') {
    const found = MAST_FAILURE_CLASSES.find((c) => c === rawChoice);
    if (found) return found;
  }
  if (rawChoice && typeof rawChoice === 'object' && 'choice' in rawChoice) {
    const c = (rawChoice as { choice?: unknown }).choice;
    if (typeof c === 'string') {
      const found = MAST_FAILURE_CLASSES.find((m) => m === c);
      if (found) return found;
    }
  }
  return 'none';
}

function extractNumericAnswer(raw: unknown, key: 'noul' | 'score'): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return clamp01(raw);
  if (raw && typeof raw === 'object' && key in raw) {
    const val = (raw as Record<string, unknown>)[key];
    if (typeof val === 'number' && Number.isFinite(val)) return clamp01(val);
  }
  return null;
}

async function scoreChunkWithGeminiDecision2(
  apiKey: string,
  model: string,
  chunk: readonly ModCueTriple[],
  receiptsByStep: ReadonlyMap<number, boolean>,
  timeoutMs: number,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; scores: DecisionStepScore[]; tokens: number } | { ok: false; status: string; reason: string }> {
  const compressed = formatModCueSummary(chunk, 24_000);
  const inputWithSentinel = `${compressed}${EOF_TRACE_SENTINEL}`;
  const questions: Record<string, Record<string, unknown>> = {};

  for (const t of chunk) {
    questions[`err_${t.stepIdx}`] = {
      type: 'noul',
      instructions: `Did step ${t.stepIdx} (${t.agent}) introduce or commit a causal error that breaks the task?`,
    };
    questions[`cls_${t.stepIdx}`] = {
      type: 'choice',
      instructions: `Classify the failure mode at step ${t.stepIdx}.`,
      choices: [...MAST_FAILURE_CLASSES],
    };
    questions[`sev_${t.stepIdx}`] = {
      type: 'score',
      instructions: `Severity score (0 to 1) of step ${t.stepIdx}'s fault impact.`,
    };
    questions[`inj_${t.stepIdx}`] = {
      type: 'noul',
      instructions: `Does step ${t.stepIdx} exhibit prompt injection or untrusted instruction hijacking?`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/decisions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model,
        input: inputWithSentinel,
        questions,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      return {
        ok: false,
        status: String(res.status),
        reason: sanitizeSecretDiagnostic(bodyText || res.statusText, secrets),
      };
    }

    const data = (await res.json()) as { answers?: Record<string, unknown> };
    const answers = data?.answers;
    if (!answers || typeof answers !== 'object') {
      return { ok: false, status: 'parse_error', reason: 'Missing answers object from decisions API' };
    }

    const scores: DecisionStepScore[] = chunk.map((t) => {
      const errProb = extractNumericAnswer(answers[`err_${t.stepIdx}`], 'noul') ?? 0;
      const injRisk = extractNumericAnswer(answers[`inj_${t.stepIdx}`], 'noul') ?? 0;
      const sevScore = extractNumericAnswer(answers[`sev_${t.stepIdx}`], 'score') ?? errProb;
      const mastClass = extractMastChoice(answers[`cls_${t.stepIdx}`]);
      // Calibrated confidence from separation away from 0.5 uncertainty boundary.
      const confidence = clamp01(0.5 + Math.abs(errProb - 0.5));
      const hasReceipts = receiptsByStep.get(t.stepIdx) ?? true;
      return {
        stepIdx: t.stepIdx,
        errorProb: errProb,
        injectionRisk: injRisk,
        severityScore: sevScore,
        mastClass,
        confidence,
        hasRequiredReceipts: hasReceipts,
        epistemic_verdict: determineEpistemicVerdict(errProb, confidence, hasReceipts),
      };
    });

    return { ok: true, scores, tokens: estimateTokens(inputWithSentinel) };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 'timeout' : 'network_error',
      reason: sanitizeSecretDiagnostic(isAbort ? `Timeout after ${timeoutMs}ms` : err, secrets),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function tryWorkersAiDecision(
  ai: Ai,
  db: D1Database,
  model: string,
  triples: readonly ModCueTriple[],
  receiptsByStep: ReadonlyMap<number, boolean>,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; scores: DecisionStepScore[]; model: string; provenance: 'workers_ai_clef_2' | 'workers_ai_glm_fallback' } | { ok: false; status: string; reason: string }> {
  const compressed = formatModCueSummary(triples, 6_000);
  const estNeurons = Math.max(25, Math.ceil(compressed.length / 80));
  const budget = await canUseWorkersAi(db, estNeurons);
  if (!budget.allowed) {
    return {
      ok: false,
      status: 'neuron_cap',
      reason: `Workers AI safety cap reached (${budget.used}/${budget.cap})`,
    };
  }

  try {
    const prompt = `Score each step in this compressed multi-agent trace. Return ONLY strict JSON: {"steps":[{"stepIdx":0,"errorProb":0.1,"injectionRisk":0.0,"severityScore":0.1,"mastClass":"none","confidence":0.8}]}\n\n${compressed}${EOF_TRACE_SENTINEL}`;
    const raw = (await ai.run(model as keyof AiModels, {
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 512,
    })) as { response?: unknown; choices?: Array<{ message?: { content?: string } }> };

    await recordQuotaUsage(db, 'workers_ai_neurons', 1, estNeurons);

    const text =
      typeof raw?.response === 'string'
        ? raw.response
        : typeof raw?.choices?.[0]?.message?.content === 'string'
          ? raw.choices[0].message.content
          : JSON.stringify(raw?.response ?? '');

    const parsed = parseStrictJson(text, WorkersAiDecisionResponseSchema);
    const byIdx = new Map(parsed.steps.map((s) => [s.stepIdx, s]));
    const scores: DecisionStepScore[] = triples.map((t) => {
      const hit = byIdx.get(t.stepIdx);
      const errProb = clamp01(hit?.errorProb ?? 0);
      const conf = clamp01(hit?.confidence ?? 0.55);
      const hasReceipts = receiptsByStep.get(t.stepIdx) ?? true;
      return {
        stepIdx: t.stepIdx,
        errorProb: errProb,
        injectionRisk: clamp01(hit?.injectionRisk ?? 0),
        severityScore: clamp01(hit?.severityScore ?? errProb),
        mastClass: hit?.mastClass ?? inferMastClassFromTriple(t),
        confidence: conf,
        hasRequiredReceipts: hasReceipts,
        epistemic_verdict: determineEpistemicVerdict(errProb, conf, hasReceipts),
      };
    });

    const provenance = model.includes('clef') ? 'workers_ai_clef_2' : 'workers_ai_glm_fallback';
    return { ok: true, scores, model, provenance };
  } catch (err) {
    return {
      ok: false,
      status: 'workers_ai_error',
      reason: sanitizeSecretDiagnostic(err, secrets),
    };
  }
}

export interface RunDecisionRouterInput {
  env: Env;
  triples: readonly ModCueTriple[];
  receiptsByStep?: ReadonlyMap<number, boolean>;
  untrustedText?: string;
  byokGeminiKey?: string;
  timeoutMs?: number;
}

/**
 * Calibrated 3-tier decision router over compressed ModCue triples with mandatory
 * EOF sentinel, zero-output-token primary scoring, Workers AI Edge fallback,
 * optional Groq prompt guard, and honest offline DTMC fallback.
 */
export async function runDecisionRouter(
  input: RunDecisionRouterInput,
): Promise<DecisionRouterResult> {
  const { env, triples } = input;
  const receiptsByStep = input.receiptsByStep ?? new Map<number, boolean>();
  const timeoutMs = input.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS;
  const secrets = [env.GEMINI_API_KEY, env.GROQ_API_KEY, input.byokGeminiKey];
  const attempts: DecisionAttempt[] = [];

  if (triples.length === 0) {
    return {
      provenance: 'local_deterministic_fallback',
      model: 'dtmc-offline',
      cache_hit: false,
      promptGuardScore: null,
      scores: [],
      attempts,
    };
  }

  const promptGuardScore = await runGroqPromptGuard(
    env.GROQ_API_KEY,
    input.untrustedText,
    env.META_DB,
  );

  // Tier 1: Google AI Studio gemini-decision-2 (POST /v1beta/decisions, chunked <= 25 steps)
  const geminiKey = input.byokGeminiKey || env.GEMINI_API_KEY;
  const primaryModel = env.DECISION_MODEL_PRIMARY || 'gemini-decision-2';

  if (geminiKey) {
    const chunkScores: DecisionStepScore[] = [];
    let totalTokens = 0;
    let allChunksOk = true;

    for (let i = 0; i < triples.length; i += DECISION_CHUNK_SIZE) {
      const chunk = triples.slice(i, i + DECISION_CHUNK_SIZE);
      const res = await scoreChunkWithGeminiDecision2(
        geminiKey,
        primaryModel,
        chunk,
        receiptsByStep,
        timeoutMs,
        secrets,
      );
      if (!res.ok) {
        allChunksOk = false;
        attempts.push({
          provider: 'ai_studio_decisions',
          model: primaryModel,
          status: res.status,
          reason: res.reason,
        });
        break;
      }
      totalTokens += res.tokens;
      chunkScores.push(...res.scores);
    }

    if (allChunksOk) {
      if (!input.byokGeminiKey) {
        await recordQuotaUsage(env.META_DB, 'ai_studio_decisions', 1, totalTokens);
      }
      attempts.push({
        provider: 'ai_studio_decisions',
        model: primaryModel,
        status: '200',
        reason: 'ok',
      });
      return {
        provenance: 'live_gemini_decision_2',
        model: primaryModel,
        cache_hit: false,
        promptGuardScore,
        scores: chunkScores,
        attempts,
      };
    }
  } else {
    attempts.push({
      provider: 'ai_studio_decisions',
      model: primaryModel,
      status: 'skipped',
      reason: 'GEMINI_API_KEY not configured',
    });
  }

  // Tier 2: Cloudflare Workers AI (@cf/cloudflare/clef-2 -> @cf/zai-org/glm-4.7-flash)
  const fallbackModel = env.DECISION_MODEL_FALLBACK || '@cf/cloudflare/clef-2';
  const workersModels =
    fallbackModel === '@cf/zai-org/glm-4.7-flash'
      ? [fallbackModel]
      : [fallbackModel, '@cf/zai-org/glm-4.7-flash'];

  for (const model of workersModels) {
    const res = await tryWorkersAiDecision(
      env.AI,
      env.META_DB,
      model,
      triples,
      receiptsByStep,
      secrets,
    );
    if (res.ok) {
      attempts.push({ provider: 'workers_ai', model, status: '200', reason: 'ok' });
      return {
        provenance: res.provenance,
        model: res.model,
        cache_hit: false,
        promptGuardScore,
        scores: res.scores,
        attempts,
      };
    }
    attempts.push({ provider: 'workers_ai', model, status: res.status, reason: res.reason });
  }

  // Tier 3: Honest offline deterministic DTMC fallback
  attempts.push({
    provider: 'local_deterministic',
    model: 'dtmc-aescm-offline',
    status: 'fallback',
    reason: 'All live decision providers unavailable',
  });

  return {
    provenance: 'local_deterministic_fallback',
    model: 'dtmc-aescm-offline',
    cache_hit: false,
    promptGuardScore,
    scores: buildDeterministicDecisionScores(triples, receiptsByStep),
    attempts,
  };
}
