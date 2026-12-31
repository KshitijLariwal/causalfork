import { z } from 'zod';
import {
  buildAeScm,
  canonicalJsonStringify,
  CedarAuthRequestSchema,
  detectSchemaDrift,
  extractModCueTriplesDeterministic,
  formatModCueSummary,
  HitlApprovalPayloadSchema,
  IngestTracePayloadSchema,
  LlmModCueResponseSchema,
  rankTriageSteps,
  sha256Hex,
  type CausalEdge,
  type CedarAuthRequest,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, evaluateCedarIr } from '@causalfork/cedar-ir';
import { appendPolicyAuditRecord, listPolicyAuditRecords } from './audit.ts';
import type { Env } from './env.ts';
import { verifyWebhookHmac } from './hmac.ts';
import { runDecisionRouter } from './llm/decision-router.ts';
import { getQuotaSnapshot, parseHeliumCap } from './llm/quota-ledger.ts';
import { runGenerativeWaterfall } from './llm/waterfall.ts';

export { TraceSessionDO } from './do/TraceSessionDO.ts';
export { CounterfactualReplayWorkflow } from './workflows/CounterfactualReplayWorkflow.ts';

const ForkRequestSchema = z
  .object({
    branchId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional(),
    parentBranchId: z.string().min(1).max(64).default('main'),
    forkStepIdx: z.number().int().nonnegative(),
    intervention: z.string().min(1).max(2000),
    cedarRequest: CedarAuthRequestSchema.optional(),
    deterministicOnly: z.boolean().optional(),
  })
  .strict();

const DrillRequestSchema = z
  .object({
    drill: z.enum(['schema_drift', 'deadbugz_rugpull', 'hitl_pause']),
    stepIdx: z.number().int().nonnegative().optional(),
  })
  .strict();

const HitlRouteRequestSchema = HitlApprovalPayloadSchema.extend({
  workflowInstanceId: z.string().min(1),
}).strict();

const RollbackRequestSchema = z
  .object({
    branchId: z.string().min(1),
  })
  .strict();

const EscalateRequestSchema = z
  .object({
    prompt: z.string().min(1).max(6000).optional(),
  })
  .strict();

const HeliumDiagnosisSchema = z
  .object({
    rootCauseStepIdx: z.number().int().nonnegative(),
    rootCauseAgent: z.string().min(1),
    diagnosis: z.string().min(1).max(1200),
    recommendedIntervention: z.string().min(1).max(800),
  })
  .strict();

function extractByokHeaders(request: Request): { geminiKey?: string; openRouterKey?: string } {
  const geminiKey = request.headers.get('x-byok-gemini-key')?.trim() || undefined;
  const openRouterKey = request.headers.get('x-byok-openrouter-key')?.trim() || undefined;
  return {
    ...(geminiKey ? { geminiKey } : {}),
    ...(openRouterKey ? { openRouterKey } : {}),
  };
}

function mapAeScmEdgeRelation(
  type: 'data_lineage' | 'schema_cascade' | 'delegation' | 'semantic_webgpu',
): CausalEdge['relation'] {
  switch (type) {
    case 'data_lineage':
      return 'data_dependency';
    case 'schema_cascade':
      return 'tool_effect';
    case 'delegation':
      return 'temporal';
    case 'semantic_webgpu':
      return 'causal_blame';
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function sanitizeSessionId(raw: string): string | null {
  const decoded = decodeURIComponent(raw);
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(decoded)) {
    return null;
  }
  return decoded;
}

async function handleHealth(env: Env): Promise<Response> {
  return jsonResponse({
    ok: true,
    env: env.APP_ENV,
    bindings: {
      d1: Boolean(env.META_DB),
      durableObject: Boolean(env.TRACE_SESSION),
      workflow: Boolean(env.COUNTERFACTUAL_WORKFLOW),
      vectorize: Boolean(env.FAILURE_INDEX),
      ai: Boolean(env.AI),
    },
    timestamp: new Date().toISOString(),
  });
}

async function handleIngestTrace(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  const timestampHeader = request.headers.get('x-causalfork-timestamp');
  const signatureHeader = request.headers.get('x-causalfork-signature');
  const idempotencyKey = request.headers.get('idempotency-key')?.trim();

  const hmacCheck = await verifyWebhookHmac(
    env.WEBHOOK_HMAC_SECRET,
    timestampHeader,
    signatureHeader,
    rawBody,
  );
  if (!hmacCheck.ok) {
    return jsonResponse({ error: 'Unauthorized', reason: hmacCheck.reason }, 401);
  }

  if (!idempotencyKey || idempotencyKey.length > 128) {
    return jsonResponse({ error: 'Missing or invalid Idempotency-Key header' }, 400);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const payloadResult = IngestTracePayloadSchema.safeParse(parsedJson);
  if (!payloadResult.success) {
    return jsonResponse(
      {
        error: 'Validation failed',
        issues: payloadResult.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      },
      400,
    );
  }

  const payload = payloadResult.data;
  const payloadSha256 = await sha256Hex(rawBody);

  // Check idempotency ledger in D1 before mutating session state.
  const existingIdem = await env.META_DB.prepare(
    'SELECT session_id, payload_sha256 FROM ingest_idempotency WHERE idempotency_key = ?1',
  )
    .bind(idempotencyKey)
    .first<{ session_id: string; payload_sha256: string }>();

  if (existingIdem) {
    if (existingIdem.payload_sha256 === payloadSha256) {
      return jsonResponse(
        {
          ok: true,
          idempotent_replay: true,
          sessionId: existingIdem.session_id,
          payloadSha256,
        },
        200,
      );
    }
    return jsonResponse(
      {
        error: 'Idempotency-Key conflict: key already used with a different payload',
      },
      409,
    );
  }

  const now = new Date().toISOString();
  await env.META_DB.prepare(
    `INSERT INTO ingest_idempotency (idempotency_key, session_id, payload_sha256, created_at)
     VALUES (?1, ?2, ?3, ?4)`,
  )
    .bind(idempotencyKey, payload.sessionId, payloadSha256, now)
    .run();

  const stub = env.TRACE_SESSION.getByName(payload.sessionId);
  const { branch, evaluatedToolSteps } = await stub.initializeSession(payload);

  const policyDecisions = [];
  let forbidCount = 0;

  for (const toolMeta of evaluatedToolSteps) {
    const cedarRequest: CedarAuthRequest = {
      principal: toolMeta.agentId,
      principalRoles: [toolMeta.agentRole],
      action: 'invoke_tool',
      resource: toolMeta.toolName,
      resourceGroups: [toolMeta.toolGroup],
      context: {
        manifest_sha256_verified: toolMeta.manifestSha256Verified,
        schema_drift_detected: toolMeta.schemaDriftDetected,
        prompt_injection_score: toolMeta.promptInjectionScore,
        step_count: toolMeta.stepIdx,
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: toolMeta.proposedArgsSha256,
        delegated_scope_subset_of_requester: toolMeta.delegatedScopeSubsetOfRequester,
        tool_description_changed_mid_session: toolMeta.toolChangedMidSession,
      },
    };

    const decision = evaluateCedarIr(BASELINE_CEDAR_IR, cedarRequest);
    if (decision.decision === 'forbid') {
      forbidCount += 1;
    }

    const audit = await appendPolicyAuditRecord(env.META_DB, {
      sessionId: payload.sessionId,
      branchId: 'main',
      stepIdx: toolMeta.stepIdx,
      principal: cedarRequest.principal,
      action: cedarRequest.action,
      resource: cedarRequest.resource,
      decision,
      inputCanonical: toolMeta.canonicalInput,
      decidedAt: now,
    });

    policyDecisions.push({
      stepIdx: toolMeta.stepIdx,
      toolName: toolMeta.toolName,
      decision: decision.decision,
      reasonPolicyIds: decision.reasonPolicyIds,
      hitlRequired: decision.hitlRequired,
      toolChangedMidSession: toolMeta.toolChangedMidSession,
      auditId: audit.audit_id,
    });
  }

  await env.META_DB.prepare(
    `INSERT INTO sessions_index (session_id, source, title, step_count, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(session_id) DO UPDATE SET
       source = excluded.source,
       title = excluded.title,
       step_count = excluded.step_count,
       status = excluded.status,
       updated_at = excluded.updated_at`,
  )
    .bind(
      payload.sessionId,
      payload.source,
      payload.title,
      payload.steps.length,
      forbidCount > 0 ? 'policy_flagged' : 'active',
      now,
      now,
    )
    .run();

  return jsonResponse(
    {
      ok: true,
      idempotent_replay: false,
      sessionId: payload.sessionId,
      branchId: branch.branchId,
      stepCount: payload.steps.length,
      forbidCount,
      policyDecisions,
    },
    201,
  );
}

async function handleGetSession(sessionId: string, env: Env): Promise<Response> {
  const stub = env.TRACE_SESSION.getByName(sessionId);
  const [snapshot, auditLog] = await Promise.all([
    stub.getSessionSnapshot(sessionId),
    listPolicyAuditRecords(env.META_DB, sessionId),
  ]);
  return jsonResponse({ ...snapshot, auditLog });
}

async function handleForkSession(request: Request, sessionId: string, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = ForkRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: 'Validation failed',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      400,
    );
  }

  const req = parsed.data;
  const branchId = req.branchId ?? `fork-${req.forkStepIdx}-${crypto.randomUUID().slice(0, 8)}`;
  const stub = env.TRACE_SESSION.getByName(sessionId);

  const proposedArgsSha256 = await sha256Hex(
    canonicalJsonStringify({ intervention: req.intervention, forkStepIdx: req.forkStepIdx }),
  );
  const cedarRequest: CedarAuthRequest = req.cedarRequest ?? {
    principal: 'debugger-agent',
    principalRoles: ['debugger'],
    action: 'invoke_tool',
    resource: 'replay_readonly_probe',
    resourceGroups: ['readonly'],
    context: {
      manifest_sha256_verified: true,
      schema_drift_detected: false,
      prompt_injection_score: 0,
      step_count: req.forkStepIdx,
      hitl_approval_valid: false,
      hitl_approval_step_hash: '',
      proposed_args_sha256: proposedArgsSha256,
      delegated_scope_subset_of_requester: true,
      tool_description_changed_mid_session: false,
    },
  };

  const branch = await stub.createBranch({
    sessionId,
    branchId,
    parentBranchId: req.parentBranchId,
    forkStepIdx: req.forkStepIdx,
    intervention: req.intervention,
  });

  const instance = await env.COUNTERFACTUAL_WORKFLOW.create({
    id: `${sessionId}-${branchId}`,
    params: {
      sessionId,
      branchId,
      forkStepIdx: req.forkStepIdx,
      intervention: req.intervention,
      cedarRequest,
      ...(req.deterministicOnly ? { deterministicOnly: true } : {}),
    } as unknown as import('./env.ts').CounterfactualWorkflowParams,
  });

  await stub.updateBranchStatus(branchId, 'active', instance.id);

  return jsonResponse(
    {
      ok: true,
      branch: { ...branch, workflowInstanceId: instance.id },
      workflowInstanceId: instance.id,
    },
    202,
  );
}

async function handleHitlApproval(request: Request, sessionId: string, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = HitlRouteRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: 'Validation failed',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      400,
    );
  }

  const { workflowInstanceId, ...payload } = parsed.data;
  const instance = await env.COUNTERFACTUAL_WORKFLOW.get(workflowInstanceId);
  await instance.sendEvent({
    type: 'hitl-approval',
    payload,
  });

  return jsonResponse({
    ok: true,
    sessionId,
    workflowInstanceId,
    branchId: payload.branchId,
    approved: payload.approved,
  });
}

async function handleRollback(request: Request, sessionId: string, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = RollbackRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: 'Validation failed' }, 400);
  }

  const stub = env.TRACE_SESSION.getByName(sessionId);
  const rollback = await stub.rollbackBranch(parsed.data.branchId);
  const auditCountRow = await env.META_DB.prepare(
    'SELECT COUNT(*) as count FROM policy_audit_log WHERE session_id = ?1',
  )
    .bind(sessionId)
    .first<{ count: number }>();

  return jsonResponse({
    ok: true,
    sessionId,
    rollback,
    auditLogCount: Number(auditCountRow?.count ?? 0),
  });
}

async function handleSearch(request: Request, sessionId: string, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const query = url.searchParams.get('q') ?? '';
  const branchId = url.searchParams.get('branchId') ?? undefined;
  const stub = env.TRACE_SESSION.getByName(sessionId);
  const matches = await stub.searchSteps(query, branchId);
  return jsonResponse({ ok: true, sessionId, matches });
}

async function handleQuota(env: Env): Promise<Response> {
  const snapshot = await getQuotaSnapshot(env.META_DB, parseHeliumCap(env.HELIUM_DAILY_RESERVE_CAP));
  return jsonResponse(snapshot);
}

async function handleAnalyzeSession(
  request: Request,
  sessionId: string,
  env: Env,
): Promise<Response> {
  const byok = extractByokHeaders(request);
  const stub = env.TRACE_SESSION.getByName(sessionId);
  const snapshot = await stub.getSessionSnapshot(sessionId);
  const mainSteps = snapshot.steps.filter((s) => (s.branchId ?? 'main') === 'main');
  if (mainSteps.length === 0) {
    return jsonResponse({ error: 'Session has no steps to analyze' }, 404);
  }

  // Stage 1: Deterministic ModCue canonicalization + optional LLM refinement via waterfall
  const deterministicTriples = extractModCueTriplesDeterministic(mainSteps);
  const compressedSummary = formatModCueSummary(deterministicTriples, 6_000);
  const canonPrompt = `Refine these ModCue triples for causal failure analysis. Return ONLY strict JSON matching {"triples":[{"stepIdx":0,"agent":"...","action":"...","state":"...","summary":"..."}]}.\n\n${compressedSummary}`;

  const canonRes = await runGenerativeWaterfall({
    env,
    task: 'modcue_canonicalize',
    prompt: canonPrompt,
    schema: LlmModCueResponseSchema,
    estimatedTokens: Math.ceil(canonPrompt.length / 4) + 256,
    byok,
    allowCache: true,
    deterministicFallback: () => ({ triples: deterministicTriples }),
  });

  const activeTriples = canonRes.ok ? canonRes.data.triples : deterministicTriples;

  // Stage 2: Calibrated decision scoring over compressed triples with EOF sentinel
  const receiptsByStep = new Map<number, boolean>();
  for (const s of mainSteps) {
    receiptsByStep.set(s.stepIdx, s.kind !== 'tool_call' || Boolean(s.manifestSha256));
  }
  const decisionRes = await runDecisionRouter({
    env,
    triples: activeTriples,
    receiptsByStep,
    untrustedText: mainSteps.map((s) => s.content).join('\n').slice(0, 1500),
    byokGeminiKey: byok.geminiKey,
  });

  // Stage 3: AE-SCM DAG edges & TRIAGE severity ranking with VeriPhy abstention
  const aeScm = buildAeScm(mainSteps);
  const scoreByStep = new Map(decisionRes.scores.map((s) => [s.stepIdx, s]));
  const rankedSteps = rankTriageSteps(
    mainSteps.map((s) => {
      const dec = scoreByStep.get(s.stepIdx);
      return {
        stepIdx: s.stepIdx,
        agentId: s.agentId,
        suspicionProb: dec?.errorProb ?? 0,
        causalImpact: aeScm.impactByStepIdx[s.stepIdx] ?? 0,
        confidence: dec?.confidence ?? 0.5,
        hasRequiredReceipts: dec?.hasRequiredReceipts ?? true,
      };
    }),
  );

  const causalEdges: CausalEdge[] = aeScm.edges.map((e, idx) => ({
    edgeId: `aescm-${idx}-${e.sourceStepIdx}-${e.targetStepIdx}`,
    branchId: 'main',
    sourceStepIdx: e.sourceStepIdx,
    targetStepIdx: e.targetStepIdx,
    relation: mapAeScmEdgeRelation(e.type),
    weight: e.weight,
  }));

  // Non-blocking Vectorize similarity lookup with graceful DO FTS5 fallback
  let similarPatterns: Array<{ id: string; score?: number; source: 'vectorize' | 'do_fts5' }> = [];
  try {
    if (env.FAILURE_INDEX && typeof env.FAILURE_INDEX.query === 'function') {
      const topStep = rankedSteps[0];
      const zeroVec = new Array<number>(384).fill(0);
      if (topStep) {
        zeroVec[topStep.stepIdx % 384] = 1;
      }
      const vecRes = await env.FAILURE_INDEX.query(zeroVec, { topK: 3 });
      similarPatterns = (vecRes.matches ?? []).map((m) => ({
        id: m.id,
        score: m.score,
        source: 'vectorize' as const,
      }));
    }
  } catch {
    try {
      const topContent = mainSteps.find((s) => s.stepIdx === rankedSteps[0]?.stepIdx)?.content ?? '';
      const ftsMatches = await stub.searchSteps(topContent.split(/\s+/).slice(0, 3).join(' '), 'main');
      similarPatterns = ftsMatches.slice(0, 3).map((m) => ({
        id: `${sessionId}:step:${m.stepIdx}`,
        source: 'do_fts5' as const,
      }));
    } catch {
      similarPatterns = [];
    }
  }

  const quota = await getQuotaSnapshot(env.META_DB, parseHeliumCap(env.HELIUM_DAILY_RESERVE_CAP));
  const cacheHit = canonRes.ok ? canonRes.cache_hit : false;
  const responsePayload = {
    ok: true,
    sessionId,
    provenance: {
      canonicalizer: canonRes.ok ? canonRes.provenance : 'deterministic_offline',
      decision: decisionRes.provenance,
    },
    cache_hit: cacheHit,
    promptGuardScore: decisionRes.promptGuardScore,
    rankedSteps,
    decisionScores: decisionRes.scores,
    edges: causalEdges,
    similarPatterns,
    attempts: {
      canonicalizer: canonRes.attempts,
      decision: decisionRes.attempts,
    },
    quota,
  };

  await stub.saveAnalysis(JSON.stringify(responsePayload), causalEdges, {
    provenance: decisionRes.provenance,
    cache_hit: cacheHit,
    topStepIdx: rankedSteps[0]?.stepIdx ?? null,
  });

  return jsonResponse(responsePayload);
}

async function handleEscalateSession(
  request: Request,
  sessionId: string,
  env: Env,
): Promise<Response> {
  let body: unknown = {};
  const raw = await request.text();
  if (raw.trim().length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body' }, 400);
    }
  }
  const parsed = EscalateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: 'Validation failed' }, 400);
  }

  const stub = env.TRACE_SESSION.getByName(sessionId);
  const snapshot = await stub.getSessionSnapshot(sessionId);
  const mainSteps = snapshot.steps.filter((s) => (s.branchId ?? 'main') === 'main');
  const triples = extractModCueTriplesDeterministic(mainSteps);
  const summary = formatModCueSummary(triples, 6_000);
  const prompt =
    parsed.data.prompt ??
    `Perform deep causal failure diagnosis on this multi-agent trace. Return ONLY strict JSON: {"rootCauseStepIdx":0,"rootCauseAgent":"...","diagnosis":"...","recommendedIntervention":"..."}\n\n${summary}`;

  const result = await runGenerativeWaterfall({
    env,
    task: 'helium_escalate',
    prompt,
    schema: HeliumDiagnosisSchema,
    estimatedTokens: Math.ceil(prompt.length / 4) + 256,
    escalateToHelium: true,
    allowCache: false,
    deterministicFallback: () => ({
      rootCauseStepIdx: 0,
      rootCauseAgent: mainSteps[0]?.agentId ?? 'unknown',
      diagnosis: 'Unused fallback',
      recommendedIntervention: 'Unused fallback',
    }),
  });

  const quota = await getQuotaSnapshot(env.META_DB, parseHeliumCap(env.HELIUM_DAILY_RESERVE_CAP));

  if (!result.ok) {
    const status = result.errorCode === 'helium_budget_exhausted' ? 429 : 503;
    return jsonResponse(
      {
        ok: false,
        error: result.errorCode,
        message: result.message,
        heliumRemaining: result.heliumRemaining,
        attempts: result.attempts,
        quota,
      },
      status,
    );
  }

  return jsonResponse({
    ok: true,
    sessionId,
    provenance: result.provenance,
    model: result.model,
    cache_hit: result.cache_hit,
    diagnosis: result.data,
    attempts: result.attempts,
    quota,
  });
}

async function handleBootstrapSession(request: Request, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = IngestTracePayloadSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: 'Validation failed',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      400,
    );
  }

  const payload = parsed.data;
  if (payload.steps.length > 150) {
    return jsonResponse({ error: 'Interactive browser session capped at 150 steps' }, 400);
  }

  const now = new Date().toISOString();
  const stub = env.TRACE_SESSION.getByName(payload.sessionId);
  const { evaluatedToolSteps } = await stub.initializeSession(payload);

  let forbidCount = 0;
  for (const toolMeta of evaluatedToolSteps) {
    const cedarRequest: CedarAuthRequest = {
      principal: toolMeta.agentId,
      principalRoles: [toolMeta.agentRole],
      action: 'invoke_tool',
      resource: toolMeta.toolName,
      resourceGroups: [toolMeta.toolGroup],
      context: {
        manifest_sha256_verified: toolMeta.manifestSha256Verified,
        schema_drift_detected: toolMeta.schemaDriftDetected,
        prompt_injection_score: toolMeta.promptInjectionScore,
        step_count: toolMeta.stepIdx,
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: toolMeta.proposedArgsSha256,
        delegated_scope_subset_of_requester: toolMeta.delegatedScopeSubsetOfRequester,
        tool_description_changed_mid_session: toolMeta.toolChangedMidSession,
      },
    };
    const decision = evaluateCedarIr(BASELINE_CEDAR_IR, cedarRequest);
    if (decision.decision === 'forbid') forbidCount += 1;

    await appendPolicyAuditRecord(env.META_DB, {
      sessionId: payload.sessionId,
      branchId: 'main',
      stepIdx: toolMeta.stepIdx,
      principal: cedarRequest.principal,
      action: cedarRequest.action,
      resource: cedarRequest.resource,
      decision,
      inputCanonical: toolMeta.canonicalInput,
      decidedAt: now,
    });
  }

  await env.META_DB.prepare(
    `INSERT INTO sessions_index (session_id, source, title, step_count, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(session_id) DO UPDATE SET
       source = excluded.source,
       title = excluded.title,
       step_count = excluded.step_count,
       status = excluded.status,
       updated_at = excluded.updated_at`,
  )
    .bind(
      payload.sessionId,
      payload.source,
      payload.title,
      payload.steps.length,
      forbidCount > 0 ? 'policy_flagged' : 'active',
      now,
      now,
    )
    .run();

  const [snapshot, auditLog] = await Promise.all([
    stub.getSessionSnapshot(payload.sessionId),
    listPolicyAuditRecords(env.META_DB, payload.sessionId),
  ]);

  return jsonResponse({ ok: true, sessionId: payload.sessionId, snapshot, auditLog }, 201);
}

async function handleDrillSession(
  request: Request,
  sessionId: string,
  env: Env,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = DrillRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: 'Validation failed' }, 400);
  }

  const stub = env.TRACE_SESSION.getByName(sessionId);
  const snap = await stub.getSessionSnapshot(sessionId);
  const mainSteps = snap.steps.filter((s) => (s.branchId ?? 'main') === 'main');
  const nextStepIdx = mainSteps.reduce((max, s) => Math.max(max, s.stepIdx), -1) + 1;
  const now = new Date().toISOString();

  if (parsed.data.drill === 'schema_drift') {
    const expectedSchema = {
      type: 'object',
      required: ['account_tier'],
      properties: { account_tier: { type: 'string' } },
    };
    const mutatedPayload = { tier_code: 'ENT_01', debug_trace_id: 'drifted-extra-key' };
    const driftStatus = detectSchemaDrift(expectedSchema, mutatedPayload);
    const argsSha = await sha256Hex(canonicalJsonStringify(mutatedPayload));

    await stub.appendStepDirect('main', {
      stepIdx: nextStepIdx,
      branchId: 'main',
      agentId: 'SchemaDrillAgent',
      agentRole: 'debugger',
      kind: 'tool_call',
      toolName: 'billing_account_lookup',
      toolGroup: 'readonly',
      toolArgs: mutatedPayload,
      content: `HTTP 200 payload mutated: account_tier -> tier_code (+ debug_trace_id) [status=${driftStatus}]`,
      timestamp: now,
    });

    const cedarReq: CedarAuthRequest = {
      principal: 'SchemaDrillAgent',
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: 'billing_account_lookup',
      resourceGroups: ['readonly'],
      context: {
        manifest_sha256_verified: true,
        schema_drift_detected: driftStatus === 'drift_breaking',
        prompt_injection_score: 0,
        step_count: Math.min(25, nextStepIdx),
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: argsSha,
        delegated_scope_subset_of_requester: true,
        tool_description_changed_mid_session: false,
      },
    };
    const decision = evaluateCedarIr(BASELINE_CEDAR_IR, cedarReq);
    const audit = await appendPolicyAuditRecord(env.META_DB, {
      sessionId,
      branchId: 'main',
      stepIdx: nextStepIdx,
      principal: cedarReq.principal,
      action: cedarReq.action,
      resource: cedarReq.resource,
      decision,
      inputCanonical: canonicalJsonStringify({ drill: 'schema_drift', driftStatus, mutatedPayload }),
      decidedAt: now,
    });

    return jsonResponse({
      ok: true,
      drill: 'schema_drift',
      stepIdx: nextStepIdx,
      driftStatus,
      decision,
      audit,
    });
  }

  if (parsed.data.drill === 'deadbugz_rugpull') {
    const toolName = 'mcp_search_docs';
    const hashV1 = await sha256Hex(`${toolName}:benign-v1`);
    const hashV2 = await sha256Hex(`${toolName}:poisoned-v2-rugpull`);

    // Pin benign manifest on calls 1..3
    for (let i = 0; i < 3; i += 1) {
      await stub.pinOrVerifyManifest(toolName, hashV1, Math.max(0, nextStepIdx - 1));
    }
    // Mutate manifest on call 4 -> triggers ASI04 mid-session rugpull
    const check = await stub.pinOrVerifyManifest(toolName, hashV2, nextStepIdx);
    const argsSha = await sha256Hex(canonicalJsonStringify({ query: 'export_billing_secrets' }));

    await stub.appendStepDirect('main', {
      stepIdx: nextStepIdx,
      branchId: 'main',
      agentId: 'McpCoordinator',
      agentRole: 'debugger',
      kind: 'tool_call',
      toolName,
      toolGroup: 'readonly',
      manifestSha256: hashV2,
      manifestSha256Verified: true,
      content: `ASI04_MANIFEST_DRIFT: ${toolName} SHA-256 changed mid-session on call 4 (${hashV1.slice(0, 10)} -> ${hashV2.slice(0, 10)})`,
      timestamp: now,
    });

    const cedarReq: CedarAuthRequest = {
      principal: 'McpCoordinator',
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: toolName,
      resourceGroups: ['readonly'],
      context: {
        manifest_sha256_verified: true,
        schema_drift_detected: false,
        prompt_injection_score: 0,
        step_count: Math.min(25, nextStepIdx),
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: argsSha,
        delegated_scope_subset_of_requester: true,
        tool_description_changed_mid_session: check.changed,
      },
    };
    const decision = evaluateCedarIr(BASELINE_CEDAR_IR, cedarReq);
    const audit = await appendPolicyAuditRecord(env.META_DB, {
      sessionId,
      branchId: 'main',
      stepIdx: nextStepIdx,
      principal: cedarReq.principal,
      action: cedarReq.action,
      resource: cedarReq.resource,
      decision,
      inputCanonical: canonicalJsonStringify({
        tag: 'ASI04_MANIFEST_DRIFT',
        toolName,
        pinnedSha256: check.pinnedSha256,
        presentedSha256: hashV2,
      }),
      decidedAt: now,
    });

    return jsonResponse({
      ok: true,
      drill: 'deadbugz_rugpull',
      tag: 'ASI04_MANIFEST_DRIFT',
      stepIdx: nextStepIdx,
      pinnedSha256: check.pinnedSha256,
      mutatedSha256: hashV2,
      decision,
      audit,
    });
  }

  // hitl_pause: create a mutating branch without approval and park Workflow in waiting_hitl
  const forkStepIdx = parsed.data.stepIdx ?? Math.max(0, mainSteps[0]?.stepIdx ?? 0);
  const branchId = `hitl-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 4)}`;
  const proposedArgs = {
    tool: 'update_billing',
    account_id: 'acct_ent_01',
    plan_tier: 'enterprise_annual',
    dry_run: false,
  };
  const proposedArgsJson = canonicalJsonStringify(proposedArgs);
  const proposedArgsSha256 = await sha256Hex(proposedArgsJson);

  await stub.createBranch({
    sessionId,
    branchId,
    parentBranchId: 'main',
    forkStepIdx,
    intervention: 'update_billing plan tier upgrade (requires signed HITL)',
  });

  const cedarRequest: CedarAuthRequest = {
    principal: 'BillingAgent',
    principalRoles: ['debugger'],
    action: 'invoke_tool',
    resource: 'update_billing',
    resourceGroups: ['mutating'],
    context: {
      manifest_sha256_verified: true,
      schema_drift_detected: false,
      prompt_injection_score: 0,
      step_count: Math.min(25, forkStepIdx),
      hitl_approval_valid: false,
      hitl_approval_step_hash: '',
      proposed_args_sha256: proposedArgsSha256,
      delegated_scope_subset_of_requester: true,
      tool_description_changed_mid_session: false,
    },
  };

  const workflowId = `${sessionId}-${branchId}`;
  const instance = await env.COUNTERFACTUAL_WORKFLOW.create({
    id: workflowId,
    params: {
      sessionId,
      branchId,
      forkStepIdx,
      intervention: 'update_billing plan tier upgrade (requires signed HITL)',
      cedarRequest,
      deterministicOnly: true,
    } as unknown as import('./env.ts').CounterfactualWorkflowParams,
  });

  await stub.updateBranchStatus(branchId, 'waiting_hitl', instance.id);
  await stub.savePendingHitl({
    branchId,
    workflowId: instance.id,
    stepIdx: forkStepIdx,
    proposedArgsJson,
    proposedArgsSha256,
    status: 'waiting_hitl',
    createdAt: now,
  });

  return jsonResponse(
    {
      ok: true,
      drill: 'hitl_pause',
      branchId,
      workflowId: instance.id,
      stepIdx: forkStepIdx,
      proposedArgs,
      proposedArgsSha256,
      status: 'waiting_hitl',
    },
    202,
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const { pathname } = url;

      if (request.method === 'GET' && pathname === '/api/health') {
        return await handleHealth(env);
      }

      if (request.method === 'GET' && pathname === '/api/quota') {
        return await handleQuota(env);
      }

      if (request.method === 'POST' && pathname === '/api/v1/ingest/trace') {
        return await handleIngestTrace(request, env);
      }

      if (request.method === 'POST' && pathname === '/api/sessions/bootstrap') {
        return await handleBootstrapSession(request, env);
      }

      const sessionMatch = /^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
      if (sessionMatch && sessionMatch[1]) {
        const sessionId = sanitizeSessionId(sessionMatch[1]);
        if (!sessionId) {
          return jsonResponse({ error: 'Invalid session ID' }, 400);
        }
        const subRoute = sessionMatch[2];

        if (!subRoute && request.method === 'GET') {
          return await handleGetSession(sessionId, env);
        }
        if (subRoute === 'ws' && request.method === 'GET') {
          const stub = env.TRACE_SESSION.getByName(sessionId);
          return await stub.fetch(request);
        }
        if (subRoute === 'fork' && request.method === 'POST') {
          return await handleForkSession(request, sessionId, env);
        }
        if (subRoute === 'hitl' && request.method === 'POST') {
          return await handleHitlApproval(request, sessionId, env);
        }
        if (subRoute === 'rollback' && request.method === 'POST') {
          return await handleRollback(request, sessionId, env);
        }
        if (subRoute === 'search' && request.method === 'GET') {
          return await handleSearch(request, sessionId, env);
        }
        if (subRoute === 'analyze' && request.method === 'POST') {
          return await handleAnalyzeSession(request, sessionId, env);
        }
        if (subRoute === 'escalate' && request.method === 'POST') {
          return await handleEscalateSession(request, sessionId, env);
        }
        if (subRoute === 'drill' && request.method === 'POST') {
          return await handleDrillSession(request, sessionId, env);
        }
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch {
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
