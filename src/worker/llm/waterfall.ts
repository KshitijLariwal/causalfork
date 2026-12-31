import type { z } from 'zod';
import { parseStrictJson, sha256Hex } from '@causalfork/causal-core';
import type { Env } from '../env.ts';
import { sanitizeSecretDiagnostic } from './decision-router.ts';
import {
  canUseHelium,
  canUseWorkersAi,
  parseHeliumCap,
  recordQuotaUsage,
} from './quota-ledger.ts';

export const WATERFALL_TIMEOUT_MS = 12_000;
export const GROQ_MAX_ESTIMATED_TOKENS = 4_000;
export const DEFAULT_CACHE_TTL_SECONDS = 3_600;

export const OPENROUTER_FREE_MODELS = [
  'z-ai/glm-5.3:free',
  'prime-intellect/intellect-4:free',
  'google/gemma-4-26b-a4b-it:free',
] as const;

export type WaterfallProvenance =
  | 'byok_live'
  | 'helium_live'
  | 'live_ai_studio'
  | 'live_workers_ai'
  | 'live_openrouter_free'
  | 'live_groq_free'
  | 'deterministic_offline';

export interface WaterfallAttempt {
  provider: string;
  model: string;
  status: string;
  reason: string;
}

export interface WaterfallOptions<T> {
  env: Env;
  task: string;
  prompt: string;
  schema: z.ZodType<T>;
  estimatedTokens: number;
  byok?: {
    geminiKey?: string;
    openRouterKey?: string;
  };
  escalateToHelium?: boolean;
  allowCache?: boolean;
  cacheTtlSeconds?: number;
  deterministicFallback: () => T;
}

export type WaterfallResult<T> =
  | {
      ok: true;
      data: T;
      provider: string;
      model: string;
      provenance: WaterfallProvenance;
      cache_hit: boolean;
      attempts: WaterfallAttempt[];
    }
  | {
      ok: false;
      errorCode: 'helium_budget_exhausted' | 'helium_unavailable';
      message: string;
      heliumRemaining: number;
      attempts: WaterfallAttempt[];
    };

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; text: string } | { ok: false; status: string; reason: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: String(res.status),
        reason: sanitizeSecretDiagnostic(text || res.statusText, secrets),
      };
    }
    return { ok: true, text };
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

async function callGoogleGenerateContent<T>(
  apiKey: string,
  model: string,
  prompt: string,
  schema: z.ZodType<T>,
  secrets: readonly (string | undefined)[],
  jsonMimeType = true,
): Promise<{ ok: true; data: T } | { ok: false; status: string; reason: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: 512,
  };
  if (jsonMimeType) {
    generationConfig.responseMimeType = 'application/json';
  }

  const res = await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      }),
    },
    WATERFALL_TIMEOUT_MS,
    secrets,
  );
  if (!res.ok) return res;

  try {
    const parsed = JSON.parse(res.text) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const contentText = parsed?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const data = parseStrictJson(contentText, schema);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      status: 'parse_error',
      reason: sanitizeSecretDiagnostic(err, secrets),
    };
  }
}

async function callOpenRouterFree<T>(
  apiKey: string,
  prompt: string,
  schema: z.ZodType<T>,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; data: T; model: string } | { ok: false; status: string; reason: string }> {
  const res = await fetchJsonWithTimeout(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        models: [...OPENROUTER_FREE_MODELS],
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 512,
        response_format: { type: 'json_object' },
      }),
    },
    WATERFALL_TIMEOUT_MS,
    secrets,
  );
  if (!res.ok) return res;

  try {
    const parsed = JSON.parse(res.text) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const contentText = parsed?.choices?.[0]?.message?.content ?? '';
    const data = parseStrictJson(contentText, schema);
    return { ok: true, data, model: parsed.model ?? OPENROUTER_FREE_MODELS[0] };
  } catch (err) {
    return {
      ok: false,
      status: 'parse_error',
      reason: sanitizeSecretDiagnostic(err, secrets),
    };
  }
}

async function callGroqOverflow<T>(
  apiKey: string,
  prompt: string,
  schema: z.ZodType<T>,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; data: T } | { ok: false; status: string; reason: string }> {
  const res = await fetchJsonWithTimeout(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        messages: [{ role: 'user', content: prompt }],
        max_completion_tokens: 512,
        response_format: { type: 'json_object' },
      }),
    },
    WATERFALL_TIMEOUT_MS,
    secrets,
  );
  if (!res.ok) return res;

  try {
    const parsed = JSON.parse(res.text) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const contentText = parsed?.choices?.[0]?.message?.content ?? '';
    const data = parseStrictJson(contentText, schema);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      status: 'parse_error',
      reason: sanitizeSecretDiagnostic(err, secrets),
    };
  }
}

async function callWorkersAiGenerative<T>(
  ai: Ai,
  db: D1Database,
  model: string,
  prompt: string,
  schema: z.ZodType<T>,
  estimatedTokens: number,
  secrets: readonly (string | undefined)[],
): Promise<{ ok: true; data: T } | { ok: false; status: string; reason: string }> {
  const estNeurons = Math.max(20, Math.ceil(estimatedTokens / 25));
  const budget = await canUseWorkersAi(db, estNeurons);
  if (!budget.allowed) {
    return {
      ok: false,
      status: 'neuron_cap',
      reason: `Workers AI safety cap reached (${budget.used}/${budget.cap})`,
    };
  }

  try {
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

    const data = parseStrictJson(text, schema);
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      status: 'workers_ai_error',
      reason: sanitizeSecretDiagnostic(err, secrets),
    };
  }
}

/**
 * 5-tier zero-cost generative waterfall with D1 response_cache, strict BYOK isolation,
 * explicit Helium daily reserve cap, 503/429/5xx/timeout/Zod-parse failover,
 * and sanitized attempt diagnostics (zero key leakage).
 */
export async function runGenerativeWaterfall<T>(
  opts: WaterfallOptions<T>,
): Promise<WaterfallResult<T>> {
  const { env, task, prompt, schema, estimatedTokens } = opts;
  const attempts: WaterfallAttempt[] = [];
  const hasByok = Boolean(opts.byok?.geminiKey || opts.byok?.openRouterKey);
  const secrets = [
    env.GEMINI_API_KEY,
    env.OPENROUTER_API_KEY,
    env.GROQ_API_KEY,
    opts.byok?.geminiKey,
    opts.byok?.openRouterKey,
  ];
  const allowCache = (opts.allowCache ?? true) && !hasByok;
  const ttlSeconds = opts.cacheTtlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
  const cacheKey = await sha256Hex(`${task}\n${prompt}\n${String(Boolean(opts.escalateToHelium))}`);
  const nowSec = Math.floor(Date.now() / 1000);

  // Check D1 response_cache first (never for BYOK requests).
  if (allowCache) {
    try {
      const cached = await env.META_DB.prepare(
        `SELECT provider, model, response_json, expires_at
         FROM response_cache
         WHERE cache_key = ?1`,
      )
        .bind(cacheKey)
        .first<{ provider: string; model: string; response_json: string; expires_at: number }>();

      if (cached && cached.expires_at > nowSec) {
        const validated = schema.safeParse(JSON.parse(cached.response_json));
        if (validated.success) {
          return {
            ok: true,
            data: validated.data,
            provider: cached.provider,
            model: cached.model,
            provenance: cached.provider === 'gemini_helium' ? 'helium_live' : 'live_ai_studio',
            cache_hit: true,
            attempts: [{ provider: 'response_cache', model: cached.model, status: 'hit', reason: 'd1_cache_hit' }],
          };
        }
      }
    } catch {
      // Cache read failures degrade transparently to live execution.
    }
  }

  const writeCache = async (provider: string, model: string, data: T): Promise<void> => {
    if (!allowCache) return;
    try {
      await env.META_DB.prepare(
        `INSERT INTO response_cache (cache_key, kind, provider, model, response_json, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(cache_key) DO UPDATE SET
           provider = excluded.provider,
           model = excluded.model,
           response_json = excluded.response_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
      )
        .bind(cacheKey, task, provider, model, JSON.stringify(data), nowSec, nowSec + ttlSeconds)
        .run();
    } catch {
      // Non-fatal cache write error.
    }
  };

  // 0. BYOK Override: bypasses server quota and response_cache; never persists keys.
  if (opts.byok?.geminiKey) {
    const res = await callGoogleGenerateContent(
      opts.byok.geminiKey,
      'gemini-3.5-flash-lite',
      prompt,
      schema,
      secrets,
      true,
    );
    if (res.ok) {
      attempts.push({ provider: 'byok_gemini', model: 'gemini-3.5-flash-lite', status: '200', reason: 'ok' });
      return {
        ok: true,
        data: res.data,
        provider: 'byok_gemini',
        model: 'gemini-3.5-flash-lite',
        provenance: 'byok_live',
        cache_hit: false,
        attempts,
      };
    }
    attempts.push({ provider: 'byok_gemini', model: 'gemini-3.5-flash-lite', status: res.status, reason: res.reason });
  }

  if (opts.byok?.openRouterKey) {
    const res = await callOpenRouterFree(opts.byok.openRouterKey, prompt, schema, secrets);
    if (res.ok) {
      attempts.push({ provider: 'byok_openrouter', model: res.model, status: '200', reason: 'ok' });
      return {
        ok: true,
        data: res.data,
        provider: 'byok_openrouter',
        model: res.model,
        provenance: 'byok_live',
        cache_hit: false,
        attempts,
      };
    }
    attempts.push({ provider: 'byok_openrouter', model: OPENROUTER_FREE_MODELS[0], status: res.status, reason: res.reason });
  }

  // 1. Manual Escalation Override: strictly gated by HELIUM_DAILY_RESERVE_CAP (never faked).
  if (opts.escalateToHelium) {
    const heliumCap = parseHeliumCap(env.HELIUM_DAILY_RESERVE_CAP);
    const gate = await canUseHelium(env.META_DB, heliumCap);
    if (!gate.allowed) {
      return {
        ok: false,
        errorCode: 'helium_budget_exhausted',
        message: `Daily Gemini Helium reserve cap reached (${gate.used}/${gate.cap}). Resets at 08:00 UTC.`,
        heliumRemaining: 0,
        attempts: [
          ...attempts,
          { provider: 'gemini_helium', model: 'gemini-helium', status: '429', reason: 'daily_cap_exhausted' },
        ],
      };
    }

    if (!env.GEMINI_API_KEY) {
      return {
        ok: false,
        errorCode: 'helium_unavailable',
        message: 'GEMINI_API_KEY is not configured for Helium escalation.',
        heliumRemaining: gate.remaining,
        attempts: [
          ...attempts,
          { provider: 'gemini_helium', model: 'gemini-helium', status: 'skipped', reason: 'missing_key' },
        ],
      };
    }

    const res = await callGoogleGenerateContent(
      env.GEMINI_API_KEY,
      'gemini-helium',
      prompt,
      schema,
      secrets,
      true,
    );
    if (!res.ok) {
      attempts.push({ provider: 'gemini_helium', model: 'gemini-helium', status: res.status, reason: res.reason });
      return {
        ok: false,
        errorCode: 'helium_unavailable',
        message: `Gemini Helium request failed (${res.status}). Budget was not decremented.`,
        heliumRemaining: gate.remaining,
        attempts,
      };
    }

    await recordQuotaUsage(env.META_DB, 'gemini_helium', 1, estimatedTokens);
    await writeCache('gemini_helium', 'gemini-helium', res.data);
    attempts.push({ provider: 'gemini_helium', model: 'gemini-helium', status: '200', reason: 'ok' });
    return {
      ok: true,
      data: res.data,
      provider: 'gemini_helium',
      model: 'gemini-helium',
      provenance: 'helium_live',
      cache_hit: false,
      attempts,
    };
  }

  // Tier 1: Google AI Studio Free (gemini-3.5-flash-lite -> gemma-4-26b-a4b-it)
  if (env.GEMINI_API_KEY) {
    const t1Models: Array<{ model: string; quotaKey: string; jsonMime: boolean }> = [
      { model: 'gemini-3.5-flash-lite', quotaKey: 'ai_studio_flash_lite', jsonMime: true },
      { model: 'gemma-4-26b-a4b-it', quotaKey: 'ai_studio_gemma', jsonMime: false },
    ];
    for (const candidate of t1Models) {
      const res = await callGoogleGenerateContent(
        env.GEMINI_API_KEY,
        candidate.model,
        prompt,
        schema,
        secrets,
        candidate.jsonMime,
      );
      if (res.ok) {
        await recordQuotaUsage(env.META_DB, candidate.quotaKey, 1, estimatedTokens);
        await writeCache('ai_studio', candidate.model, res.data);
        attempts.push({ provider: 'ai_studio', model: candidate.model, status: '200', reason: 'ok' });
        return {
          ok: true,
          data: res.data,
          provider: 'ai_studio',
          model: candidate.model,
          provenance: 'live_ai_studio',
          cache_hit: false,
          attempts,
        };
      }
      attempts.push({ provider: 'ai_studio', model: candidate.model, status: res.status, reason: res.reason });
    }
  } else {
    attempts.push({ provider: 'ai_studio', model: 'gemini-3.5-flash-lite', status: 'skipped', reason: 'missing_key' });
  }

  // Tier 2: Cloudflare Workers AI Free (gated by 9,500 Neuron safety cap)
  for (const model of ['@cf/zai-org/glm-4.7-flash', '@cf/google/gemma-4-26b-a4b-it']) {
    const res = await callWorkersAiGenerative(
      env.AI,
      env.META_DB,
      model,
      prompt,
      schema,
      estimatedTokens,
      secrets,
    );
    if (res.ok) {
      await writeCache('workers_ai', model, res.data);
      attempts.push({ provider: 'workers_ai', model, status: '200', reason: 'ok' });
      return {
        ok: true,
        data: res.data,
        provider: 'workers_ai',
        model,
        provenance: 'live_workers_ai',
        cache_hit: false,
        attempts,
      };
    }
    attempts.push({ provider: 'workers_ai', model, status: res.status, reason: res.reason });
  }

  // Tier 3: OpenRouter :free ordered list
  if (env.OPENROUTER_API_KEY) {
    const res = await callOpenRouterFree(env.OPENROUTER_API_KEY, prompt, schema, secrets);
    if (res.ok) {
      await recordQuotaUsage(env.META_DB, 'openrouter_free', 1, estimatedTokens);
      await writeCache('openrouter_free', res.model, res.data);
      attempts.push({ provider: 'openrouter_free', model: res.model, status: '200', reason: 'ok' });
      return {
        ok: true,
        data: res.data,
        provider: 'openrouter_free',
        model: res.model,
        provenance: 'live_openrouter_free',
        cache_hit: false,
        attempts,
      };
    }
    attempts.push({ provider: 'openrouter_free', model: OPENROUTER_FREE_MODELS[0], status: res.status, reason: res.reason });
  } else {
    attempts.push({ provider: 'openrouter_free', model: OPENROUTER_FREE_MODELS[0], status: 'skipped', reason: 'missing_key' });
  }

  // Tier 4: Groq Free Overflow (ONLY when estimatedTokens < 4000)
  if (estimatedTokens >= GROQ_MAX_ESTIMATED_TOKENS) {
    attempts.push({
      provider: 'groq_free',
      model: 'openai/gpt-oss-120b',
      status: 'skipped_tpm_guard',
      reason: `estimatedTokens=${estimatedTokens} >= ${GROQ_MAX_ESTIMATED_TOKENS}`,
    });
  } else if (env.GROQ_API_KEY) {
    const res = await callGroqOverflow(env.GROQ_API_KEY, prompt, schema, secrets);
    if (res.ok) {
      await recordQuotaUsage(env.META_DB, 'groq_free', 1, estimatedTokens);
      await writeCache('groq_free', 'openai/gpt-oss-120b', res.data);
      attempts.push({ provider: 'groq_free', model: 'openai/gpt-oss-120b', status: '200', reason: 'ok' });
      return {
        ok: true,
        data: res.data,
        provider: 'groq_free',
        model: 'openai/gpt-oss-120b',
        provenance: 'live_groq_free',
        cache_hit: false,
        attempts,
      };
    }
    attempts.push({ provider: 'groq_free', model: 'openai/gpt-oss-120b', status: res.status, reason: res.reason });
  } else {
    attempts.push({ provider: 'groq_free', model: 'openai/gpt-oss-120b', status: 'skipped', reason: 'missing_key' });
  }

  // Tier 5: Honest deterministic offline fallback (never cached as live).
  attempts.push({
    provider: 'deterministic_offline',
    model: 'heuristic-local',
    status: 'fallback',
    reason: 'All live generative providers exhausted',
  });
  return {
    ok: true,
    data: opts.deterministicFallback(),
    provider: 'deterministic_offline',
    model: 'heuristic-local',
    provenance: 'deterministic_offline',
    cache_hit: false,
    attempts,
  };
}
