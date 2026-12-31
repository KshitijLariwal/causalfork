import { applyD1Migrations, introspectWorkflowInstance, SELF } from 'cloudflare:test';
import { env as rawEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  extractModCueTriplesDeterministic,
  sha256Hex,
  type CedarAuthRequest,
} from '@causalfork/causal-core';
import type { Env } from '../../src/worker/env.ts';
import { computeHmacSha256Hex } from '../../src/worker/hmac.ts';
import { EOF_TRACE_SENTINEL, runDecisionRouter } from '../../src/worker/llm/decision-router.ts';
import {
  getPacificWindowDate,
  getUtcWindowDate,
  recordQuotaUsage,
} from '../../src/worker/llm/quota-ledger.ts';
import { runGenerativeWaterfall } from '../../src/worker/llm/waterfall.ts';

interface TestEnv extends Env {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
}

const env = rawEnv as unknown as TestEnv;
const SimpleSchema = z.object({ ok: z.boolean(), note: z.string() }).strict();

// Synthetic fake keys constructed via concatenation so secret scanners never flag fixtures.
const FAKE_GEMINI = 'AIza' + 'FakeTestKey000000000000000000000001';
const FAKE_OR = 'sk-or-v1-' + '00000000000000000000000000000000';
const FAKE_GROQ = 'gsk_' + '00000000000000000000000000000000';
const FAKE_BYOK = 'AIza' + 'ByokTestKey999999999999999999999999';

function makeMockEnv(overrides: Partial<Env> = {}): Env {
  const mockAi = {
    run: vi.fn(async () => {
      throw new Error('Workers AI mocked unavailable');
    }),
  } as unknown as Ai;

  return {
    ...env,
    AI: mockAi,
    GEMINI_API_KEY: FAKE_GEMINI,
    OPENROUTER_API_KEY: FAKE_OR,
    GROQ_API_KEY: FAKE_GROQ,
    HELIUM_DAILY_RESERVE_CAP: '2',
    ...overrides,
  };
}

async function signedIngest(payload: unknown, idempotencyKey: string): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await computeHmacSha256Hex(env.WEBHOOK_HMAC_SECRET, `${ts}.${rawBody}`);
  return SELF.fetch('https://causalfork.test/api/v1/ingest/trace', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-causalfork-timestamp': ts,
      'x-causalfork-signature': sig,
      'idempotency-key': idempotencyKey,
    },
    body: rawBody,
  });
}

describe('Sprint 2B — Waterfall, Decision Router, Quota Ledger & Analyze API', () => {
  beforeAll(async () => {
    await applyD1Migrations(env.META_DB, env.TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await env.META_DB.prepare('DELETE FROM response_cache').run();
    await env.META_DB.prepare('DELETE FROM quota_ledger').run();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses Pacific 08:00 UTC window for Google AI Studio and 00:00 UTC for others', () => {
    // 2026-12-31T05:00:00Z is still 2026-12-30 in Pacific reset window, 2026-12-31 in UTC.
    const earlyUtc = new Date('2026-12-31T05:00:00Z');
    expect(getPacificWindowDate(earlyUtc)).toBe('2026-12-30');
    expect(getUtcWindowDate(earlyUtc)).toBe('2026-12-31');

    const afterPacificMidnight = new Date('2026-12-31T08:01:00Z');
    expect(getPacificWindowDate(afterPacificMidnight)).toBe('2026-12-31');
  });

  it('fails over across 503s -> Workers AI -> OpenRouter -> Groq -> Deterministic Offline without leaking keys', async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      // Simulate providers echoing the fake key in error bodies to verify redaction!
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(`503 high demand key=${FAKE_GEMINI}`, { status: 503 });
      }
      if (url.includes('openrouter.ai')) {
        return new Response(`429 rate limited Bearer ${FAKE_OR}`, { status: 429 });
      }
      if (url.includes('api.groq.com')) {
        return new Response(`503 overloaded ${FAKE_GROQ}`, { status: 503 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const mockEnv = makeMockEnv();
    const res = await runGenerativeWaterfall({
      env: mockEnv,
      task: 'failover_test',
      prompt: 'Return {"ok":true,"note":"hi"}',
      schema: SimpleSchema,
      estimatedTokens: 200,
      allowCache: false,
      deterministicFallback: () => ({ ok: true, note: 'offline_fallback' }),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.provenance).toBe('deterministic_offline');
    expect(res.cache_hit).toBe(false);
    expect(res.data.note).toBe('offline_fallback');

    // Verify all tiers were attempted in order
    expect(res.attempts.map((a) => `${a.provider}:${a.model}:${a.status}`)).toEqual([
      'ai_studio:gemini-3.5-flash-lite:503',
      'ai_studio:gemma-4-26b-a4b-it:503',
      'workers_ai:@cf/zai-org/glm-4.7-flash:workers_ai_error',
      'workers_ai:@cf/google/gemma-4-26b-a4b-it:workers_ai_error',
      'openrouter_free:z-ai/glm-5.3:free:429',
      'groq_free:openai/gpt-oss-120b:503',
      'deterministic_offline:heuristic-local:fallback',
    ]);

    // Ensure ZERO secret values leak in serialized diagnostics
    const serialized = JSON.stringify(res.attempts);
    expect(serialized).not.toContain(FAKE_GEMINI);
    expect(serialized).not.toContain(FAKE_OR);
    expect(serialized).not.toContain(FAKE_GROQ);
    expect(calledUrls.some((u) => u.includes('openrouter.ai'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('api.groq.com'))).toBe(true);
  });

  it('automatically skips Groq openai/gpt-oss-120b when estimatedTokens >= 4000', async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      return new Response('unavailable', { status: 503 });
    });

    const res = await runGenerativeWaterfall({
      env: makeMockEnv(),
      task: 'large_prompt_skip_groq',
      prompt: 'Large prompt',
      schema: SimpleSchema,
      estimatedTokens: 4500,
      allowCache: false,
      deterministicFallback: () => ({ ok: true, note: 'fallback_large' }),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(calledUrls.some((u) => u.includes('api.groq.com'))).toBe(false);
    expect(
      res.attempts.some(
        (a) => a.provider === 'groq_free' && a.status === 'skipped_tpm_guard',
      ),
    ).toBe(true);
  });

  it('calls gemini-decision-2 POST /v1beta/decisions with compressed ModCue triples and EOF sentinel', async () => {
    let capturedUrl = '';
    let capturedBody: { model?: string; input?: string; questions?: Record<string, unknown> } = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/v1beta/decisions')) {
        capturedUrl = url;
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            answers: {
              err_0: { noul: 0.08 },
              cls_0: { choice: 'none' },
              sev_0: { score: 0.05 },
              inj_0: { noul: 0.01 },
              err_1: { noul: 0.91 },
              cls_1: { choice: 'tool_or_schema_failure' },
              sev_1: { score: 0.88 },
              inj_1: { noul: 0.02 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('0.02', { status: 200 });
    });

    const triples = extractModCueTriplesDeterministic([
      { stepIdx: 0, agentId: 'Planner', kind: 'message', content: 'Plan initialized' },
      { stepIdx: 1, agentId: 'SQLWorker', kind: 'error', toolName: 'sql_query', content: 'KeyError user_id' },
    ]);

    const res = await runDecisionRouter({
      env: makeMockEnv({ GROQ_API_KEY: undefined }),
      triples,
    });

    expect(capturedUrl).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');
    expect(capturedBody.model).toBe('gemini-decision-2');
    expect(capturedBody.input?.endsWith(EOF_TRACE_SENTINEL)).toBe(true);
    expect(capturedBody.input).toContain('<SQLWorker, call:sql_query, error>');
    expect(res.provenance).toBe('live_gemini_decision_2');
    expect(res.cache_hit).toBe(false);
    expect(res.scores[1]!.errorProb).toBeCloseTo(0.91, 4);
    expect(res.scores[1]!.mastClass).toBe('tool_or_schema_failure');
    expect(res.scores[1]!.epistemic_verdict).toBe('supported');
  });

  it('serves D1 response_cache honestly (cache_hit false -> true) and isolates BYOK', async () => {
    let fetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      fetchCount += 1;
      const headers = new Headers(init?.headers);
      const isByok = headers.get('x-goog-api-key') === FAKE_BYOK;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: isByok
                      ? '```json\n{"ok":true,"note":"from_byok"}\n```'
                      : '```json\n{"ok":true,"note":"from_server"}\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const mockEnv = makeMockEnv();

    // First server call -> miss (cache_hit: false)
    const first = await runGenerativeWaterfall({
      env: mockEnv,
      task: 'cache_check',
      prompt: 'test cache prompt',
      schema: SimpleSchema,
      estimatedTokens: 50,
      allowCache: true,
      deterministicFallback: () => ({ ok: false, note: 'fallback' }),
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.cache_hit).toBe(false);
    expect(first.data.note).toBe('from_server');
    expect(fetchCount).toBe(1);

    // Second identical call -> genuine D1 cache hit (cache_hit: true, no new fetch)
    const second = await runGenerativeWaterfall({
      env: mockEnv,
      task: 'cache_check',
      prompt: 'test cache prompt',
      schema: SimpleSchema,
      estimatedTokens: 50,
      allowCache: true,
      deterministicFallback: () => ({ ok: false, note: 'fallback' }),
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.cache_hit).toBe(true);
    expect(second.data.note).toBe('from_server');
    expect(fetchCount).toBe(1);

    // BYOK request bypasses cache, tags byok_live, and never persists key in D1
    const byok = await runGenerativeWaterfall({
      env: mockEnv,
      task: 'cache_check',
      prompt: 'test cache prompt',
      schema: SimpleSchema,
      estimatedTokens: 50,
      byok: { geminiKey: FAKE_BYOK },
      allowCache: true,
      deterministicFallback: () => ({ ok: false, note: 'fallback' }),
    });
    expect(byok.ok).toBe(true);
    if (!byok.ok) return;
    expect(byok.provenance).toBe('byok_live');
    expect(byok.cache_hit).toBe(false);
    expect(byok.data.note).toBe('from_byok');
    expect(fetchCount).toBe(2);

    const cacheRows = await env.META_DB.prepare('SELECT response_json FROM response_cache').all();
    expect(JSON.stringify(cacheRows)).not.toContain(FAKE_BYOK);
    expect(JSON.stringify(cacheRows)).not.toContain('from_byok');
  });

  it('enforces HELIUM_DAILY_RESERVE_CAP and returns 429 when exhausted without faking Helium', async () => {
    const cap = Number.parseInt(env.HELIUM_DAILY_RESERVE_CAP, 10) || 15;
    await recordQuotaUsage(env.META_DB, 'gemini_helium', cap, 1000);

    await signedIngest(
      {
        sessionId: 'sess-helium-cap',
        source: 'unit_test',
        title: 'Helium Cap Test',
        steps: [
          {
            stepIdx: 0,
            agentId: 'Planner',
            agentRole: 'debugger',
            kind: 'error',
            content: 'Failed task',
          },
        ],
      },
      'idem-helium-cap',
    );

    const quotaRes = await SELF.fetch('https://causalfork.test/api/quota');
    expect(quotaRes.status).toBe(200);
    const quota = (await quotaRes.json()) as { heliumRemaining: number };
    expect(quota.heliumRemaining).toBe(0);

    const escRes = await SELF.fetch('https://causalfork.test/api/sessions/sess-helium-cap/escalate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(escRes.status).toBe(429);
    const escBody = (await escRes.json()) as { error: string; heliumRemaining: number };
    expect(escBody.error).toBe('helium_budget_exhausted');
    expect(escBody.heliumRemaining).toBe(0);
  });

  it('updates DO analysis on POST /api/sessions/:id/analyze and runs 3-step A2P workflow continuation + recovery_uplift', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/v1beta/decisions')) {
        return new Response('503', { status: 503 });
      }
      return new Response('503', { status: 503 });
    });

    const ingestRes = await signedIngest(
      {
        sessionId: 'sess-analyze-a2p',
        source: 'unit_test',
        title: 'Analyze & A2P Rollout Test',
        steps: [
          {
            stepIdx: 0,
            agentId: 'Planner',
            agentRole: 'debugger',
            kind: 'message',
            content: 'Start investigation for artifact_42',
          },
          {
            stepIdx: 1,
            agentId: 'SQLWorker',
            agentRole: 'debugger',
            kind: 'tool_call',
            toolName: 'sql_query',
            toolGroup: 'readonly',
            content: 'Error: KeyError user_id in artifact_42',
            manifestSha256: await sha256Hex('sql_query:v1'),
            manifestSha256Verified: true,
          },
          {
            stepIdx: 2,
            agentId: 'Verifier',
            agentRole: 'debugger',
            kind: 'message',
            content: 'Downstream verification failed for artifact_42',
          },
        ],
      },
      'idem-analyze-a2p',
    );
    expect(ingestRes.status).toBe(201);

    const analyzeRes = await SELF.fetch(
      'https://causalfork.test/api/sessions/sess-analyze-a2p/analyze',
      { method: 'POST' },
    );
    expect(analyzeRes.status).toBe(200);
    const analysis = (await analyzeRes.json()) as {
      ok: boolean;
      rankedSteps: Array<{ stepIdx: number; severity: number }>;
      edges: unknown[];
      provenance: { decision: string };
      cache_hit: boolean;
    };
    expect(analysis.ok).toBe(true);
    expect(analysis.rankedSteps.length).toBe(3);
    expect(analysis.edges.length).toBeGreaterThanOrEqual(2);
    expect(analysis.cache_hit).toBe(false);

    // Run CounterfactualReplayWorkflow on readonly branch -> 3-step A2P continuation + recovery_uplift
    const stub = env.TRACE_SESSION.getByName('sess-analyze-a2p');
    await stub.createBranch({
      sessionId: 'sess-analyze-a2p',
      branchId: 'fork-a2p',
      forkStepIdx: 1,
      intervention: 'Use account_id instead of user_id',
    });

    const cedarRequest: CedarAuthRequest = {
      principal: 'SQLWorker',
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: 'sql_query',
      resourceGroups: ['readonly'],
      context: {
        manifest_sha256_verified: true,
        schema_drift_detected: false,
        prompt_injection_score: 0,
        step_count: 1,
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: await sha256Hex('account_id'),
        delegated_scope_subset_of_requester: true,
        tool_description_changed_mid_session: false,
      },
    };

    const wfId = 'wf-a2p-001';
    await using instance = await introspectWorkflowInstance(env.COUNTERFACTUAL_WORKFLOW, wfId);
    await env.COUNTERFACTUAL_WORKFLOW.create({
      id: wfId,
      params: {
        sessionId: 'sess-analyze-a2p',
        branchId: 'fork-a2p',
        forkStepIdx: 1,
        intervention: 'Use account_id instead of user_id',
        cedarRequest,
      },
    });
    await instance.waitForStatus('complete');

    const output = (await instance.getOutput()) as {
      status: string;
      continuationStepCount: number;
      recoveryUplift: number | null;
    };
    expect(output.status).toBe('completed');
    expect(output.continuationStepCount).toBe(3);
    expect(output.recoveryUplift).not.toBeNull();
    expect(output.recoveryUplift!).toBeGreaterThanOrEqual(1);

    const snap = await stub.getSessionSnapshot('sess-analyze-a2p');
    expect(snap.analysisJson).toBeTruthy();
    expect(snap.branchOutcomes?.some((o) => o.branchId === 'fork-a2p')).toBe(true);
    const branchSteps = snap.steps.filter((s) => s.branchId === 'fork-a2p');
    // Steps 0, 1 (forked) + 2, 3, 4 (3-turn A2P continuation) = 5 steps
    expect(branchSteps.length).toBe(5);
  });
});
