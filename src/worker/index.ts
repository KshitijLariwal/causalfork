import { z } from 'zod';
import {
  canonicalJsonStringify,
  CedarAuthRequestSchema,
  HitlApprovalPayloadSchema,
  IngestTracePayloadSchema,
  sha256Hex,
  type CedarAuthRequest,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, evaluateCedarIr } from '@causalfork/cedar-ir';
import { appendPolicyAuditRecord, listPolicyAuditRecords } from './audit.ts';
import type { Env } from './env.ts';
import { verifyWebhookHmac } from './hmac.ts';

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
    },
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const { pathname } = url;

      if (request.method === 'GET' && pathname === '/api/health') {
        return await handleHealth(env);
      }

      if (request.method === 'POST' && pathname === '/api/v1/ingest/trace') {
        return await handleIngestTrace(request, env);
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
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch {
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
