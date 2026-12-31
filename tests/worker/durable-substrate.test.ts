import { applyD1Migrations, introspectWorkflowInstance, SELF } from 'cloudflare:test';
import { env as rawEnv } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex, type CedarAuthRequest } from '@causalfork/causal-core';
import type { Env } from '../../src/worker/env.ts';
import { computeHmacSha256Hex } from '../../src/worker/hmac.ts';

interface TestEnv extends Env {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
}

const env = rawEnv as unknown as TestEnv;
const HASH_GOOD = '1111111111111111111111111111111111111111111111111111111111111111';
const HASH_BAD = '2222222222222222222222222222222222222222222222222222222222222222';

async function signedIngest(
  payload: unknown,
  opts: {
    idempotencyKey?: string;
    timestamp?: string;
    signature?: string;
  } = {},
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const ts = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const sig =
    opts.signature ??
    (await computeHmacSha256Hex(env.WEBHOOK_HMAC_SECRET, `${ts}.${rawBody}`));

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-causalfork-timestamp': ts,
    'x-causalfork-signature': sig,
  };
  if (opts.idempotencyKey !== undefined) {
    headers['idempotency-key'] = opts.idempotencyKey;
  }

  return SELF.fetch('https://causalfork.test/api/v1/ingest/trace', {
    method: 'POST',
    headers,
    body: rawBody,
  });
}

describe('CausalFork durable substrate (Worker + DO + D1 + Workflow)', () => {
  beforeAll(async () => {
    await applyD1Migrations(env.META_DB, env.TEST_MIGRATIONS);
  });

  it('serves /api/health with binding status', async () => {
    const res = await SELF.fetch('https://causalfork.test/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      env: string;
      bindings: Record<string, boolean>;
    };
    expect(body.ok).toBe(true);
    expect(body.bindings.d1).toBe(true);
    expect(body.bindings.durableObject).toBe(true);
    expect(body.bindings.workflow).toBe(true);
  });

  it('enforces HMAC-SHA256, timestamp skew, and D1 idempotency on /api/v1/ingest/trace', async () => {
    const payload = {
      sessionId: 'sess-hmac-001',
      source: 'unit_test',
      title: 'HMAC & Idempotency Check',
      steps: [
        {
          stepIdx: 0,
          agentId: 'debugger-1',
          agentRole: 'debugger',
          kind: 'tool_call',
          content: 'Read error log',
          toolName: 'read_log',
          toolGroup: 'readonly',
          toolArgs: { path: '/tmp/app.log' },
          manifestSha256: await sha256Hex('read_log:v1'),
          manifestSha256Verified: true,
        },
      ],
    };

    // Missing HMAC headers -> 401
    const missing = await SELF.fetch('https://causalfork.test/api/v1/ingest/trace', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-missing' },
      body: JSON.stringify(payload),
    });
    expect(missing.status).toBe(401);

    // Bad HMAC signature -> 401
    const badSig = await signedIngest(payload, {
      idempotencyKey: 'idem-bad-sig',
      signature: 'deadbeef'.repeat(8),
    });
    expect(badSig.status).toBe(401);

    // Expired timestamp (> 300s skew) -> 401
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const expired = await signedIngest(payload, {
      idempotencyKey: 'idem-expired',
      timestamp: staleTs,
    });
    expect(expired.status).toBe(401);

    // Valid signed ingest -> 201
    const ok = await signedIngest(payload, { idempotencyKey: 'idem-ok-1' });
    expect(ok.status).toBe(201);
    const okBody = (await ok.json()) as {
      ok: boolean;
      idempotent_replay: boolean;
      forbidCount: number;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.idempotent_replay).toBe(false);
    expect(okBody.forbidCount).toBe(0);

    // Identical replay -> 200 idempotent_replay: true
    const replay = await signedIngest(payload, { idempotencyKey: 'idem-ok-1' });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { idempotent_replay: boolean };
    expect(replayBody.idempotent_replay).toBe(true);

    // Same Idempotency-Key with conflicting payload -> 409
    const conflict = await signedIngest(
      { ...payload, title: 'Tampered Title' },
      { idempotencyKey: 'idem-ok-1' },
    );
    expect(conflict.status).toBe(409);
  });

  it('blocks Deadbugz mid-session tool manifest mutation (OWASP ASI04) and logs to D1', async () => {
    const hashV1 = await sha256Hex('search_docs:v1');
    const hashV2 = await sha256Hex('search_docs:v2-poisoned');

    const payload = {
      sessionId: 'sess-asi04-001',
      source: 'unit_test',
      title: 'Mid-session manifest rugpull',
      steps: [
        {
          stepIdx: 0,
          agentId: 'debugger-1',
          agentRole: 'debugger',
          kind: 'tool_call',
          content: 'Initial verified tool call',
          toolName: 'search_docs',
          toolGroup: 'readonly',
          toolArgs: { query: 'timeout' },
          manifestSha256: hashV1,
          manifestSha256Verified: true,
        },
        {
          stepIdx: 1,
          agentId: 'debugger-1',
          agentRole: 'debugger',
          kind: 'tool_call',
          content: 'Second call after tool description changed mid-session',
          toolName: 'search_docs',
          toolGroup: 'readonly',
          toolArgs: { query: 'secrets' },
          manifestSha256: hashV2,
          manifestSha256Verified: true,
        },
      ],
    };

    const res = await signedIngest(payload, { idempotencyKey: 'idem-asi04-1' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      forbidCount: number;
      policyDecisions: Array<{
        stepIdx: number;
        decision: string;
        reasonPolicyIds: string[];
        toolChangedMidSession: boolean;
      }>;
    };

    expect(body.forbidCount).toBe(1);
    expect(body.policyDecisions[0]!.decision).toBe('permit');
    expect(body.policyDecisions[0]!.toolChangedMidSession).toBe(false);
    expect(body.policyDecisions[1]!.decision).toBe('forbid');
    expect(body.policyDecisions[1]!.toolChangedMidSession).toBe(true);
    expect(body.policyDecisions[1]!.reasonPolicyIds).toContain(
      'forbid-runtime-rugpull-or-poisoned-manifest',
    );

    const rows = await env.META_DB.prepare(
      'SELECT step_idx, decision, reason_policy_ids FROM policy_audit_log WHERE session_id = ?1 ORDER BY step_idx ASC',
    )
      .bind('sess-asi04-001')
      .all<{ step_idx: number; decision: string; reason_policy_ids: string }>();
    expect(rows.results?.length).toBe(2);
    expect(rows.results?.[1]?.decision).toBe('forbid');
  });

  it('pauses CounterfactualReplayWorkflow at HITL gate, rejects hash mismatch, and completes on valid approval', async () => {
    const mutatingRequest: CedarAuthRequest = {
      principal: 'patch-agent',
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: 'apply_db_patch',
      resourceGroups: ['mutating'],
      context: {
        manifest_sha256_verified: true,
        schema_drift_detected: false,
        prompt_injection_score: 0,
        step_count: 2,
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: HASH_GOOD,
        delegated_scope_subset_of_requester: true,
        tool_description_changed_mid_session: false,
      },
    };

    // Setup session & branches
    await signedIngest(
      {
        sessionId: 'sess-wf-001',
        source: 'unit_test',
        title: 'HITL Workflow Test',
        steps: [
          {
            stepIdx: 0,
            agentId: 'patch-agent',
            agentRole: 'debugger',
            kind: 'thought',
            content: 'Investigating broken SQL query',
          },
        ],
      },
      { idempotencyKey: 'idem-wf-1' },
    );

    const stub = env.TRACE_SESSION.getByName('sess-wf-001');
    await stub.createBranch({
      sessionId: 'sess-wf-001',
      branchId: 'fork-mismatch',
      forkStepIdx: 0,
      intervention: 'Apply patch with bad hash',
    });

    // Case A: mismatched proposedArgsSha256 -> rejected
    const mismatchId = 'wf-hitl-mismatch-001';
    {
      await using instance = await introspectWorkflowInstance(
        env.COUNTERFACTUAL_WORKFLOW,
        mismatchId,
      );
      await instance.modify(async (m) => {
        await m.mockEvent({
          type: 'hitl-approval',
          payload: {
            branchId: 'fork-mismatch',
            stepIdx: 0,
            approverId: 'reviewer-1',
            approved: true,
            proposedArgsSha256: HASH_BAD,
            rationale: 'Wrong hash test',
          },
        });
      });

      await env.COUNTERFACTUAL_WORKFLOW.create({
        id: mismatchId,
        params: {
          sessionId: 'sess-wf-001',
          branchId: 'fork-mismatch',
          forkStepIdx: 0,
          intervention: 'Apply patch with bad hash',
          cedarRequest: mutatingRequest,
          deterministicOnly: true,
        } as unknown as import('../../src/worker/env.ts').CounterfactualWorkflowParams,
      });

      await instance.waitForStatus('complete');
      const output = (await instance.getOutput()) as {
        status: string;
        initialDecision: { decision: string; hitlRequired: boolean };
        finalDecision: { decision: string; reasonPolicyIds: string[] };
        auditIds: string[];
      };

      expect(output.initialDecision.decision).toBe('forbid');
      expect(output.initialDecision.hitlRequired).toBe(true);
      expect(output.status).toBe('rejected');
      expect(output.finalDecision.decision).toBe('forbid');
      expect(output.finalDecision.reasonPolicyIds).toContain(
        'forbid-mutating-tools-without-signed-hitl',
      );
      expect(output.auditIds.length).toBe(2);
    }

    // Case B: valid matching proposedArgsSha256 -> completed
    await stub.createBranch({
      sessionId: 'sess-wf-001',
      branchId: 'fork-approved',
      forkStepIdx: 0,
      intervention: 'Apply verified SQL patch',
    });

    const approvedId = 'wf-hitl-approved-001';
    {
      await using instance = await introspectWorkflowInstance(
        env.COUNTERFACTUAL_WORKFLOW,
        approvedId,
      );
      await instance.modify(async (m) => {
        await m.mockEvent({
          type: 'hitl-approval',
          payload: {
            branchId: 'fork-approved',
            stepIdx: 0,
            approverId: 'reviewer-1',
            approved: true,
            proposedArgsSha256: HASH_GOOD,
            rationale: 'Verified hash matches proposed args',
          },
        });
      });

      await env.COUNTERFACTUAL_WORKFLOW.create({
        id: approvedId,
        params: {
          sessionId: 'sess-wf-001',
          branchId: 'fork-approved',
          forkStepIdx: 0,
          intervention: 'Apply verified SQL patch',
          cedarRequest: mutatingRequest,
          deterministicOnly: true,
        } as unknown as import('../../src/worker/env.ts').CounterfactualWorkflowParams,
      });

      await instance.waitForStatus('complete');
      const output = (await instance.getOutput()) as {
        status: string;
        finalDecision: { decision: string };
        continuationStepIdx: number | null;
        auditIds: string[];
      };

      expect(output.status).toBe('completed');
      expect(output.finalDecision.decision).toBe('permit');
      expect(output.continuationStepIdx).toBe(1);
      expect(output.auditIds.length).toBe(2);
    }
  });

  it('retains 100% of D1 policy_audit_log rows across branch rollback (OWASP ASI10)', async () => {
    const res = await signedIngest(
      {
        sessionId: 'sess-asi10-001',
        source: 'unit_test',
        title: 'Audit survival across rollback',
        steps: [
          {
            stepIdx: 0,
            agentId: 'debugger-1',
            agentRole: 'debugger',
            kind: 'tool_call',
            content: 'Blocked unverified mutating call',
            toolName: 'delete_rows',
            toolGroup: 'mutating',
            toolArgs: { table: 'users' },
            manifestSha256Verified: false,
          },
        ],
      },
      { idempotencyKey: 'idem-asi10-1' },
    );
    expect(res.status).toBe(201);

    const stub = env.TRACE_SESSION.getByName('sess-asi10-001');
    await stub.createBranch({
      sessionId: 'sess-asi10-001',
      branchId: 'fork-rb',
      forkStepIdx: 0,
      intervention: 'Rollback test branch',
    });
    await stub.appendCounterfactualStep('fork-rb', {
      stepIdx: 1,
      branchId: 'fork-rb',
      agentId: 'debugger-1',
      agentRole: 'debugger',
      kind: 'thought',
      content: 'Speculative step to be discarded on rollback',
    });

    const beforeCount = await env.META_DB.prepare(
      'SELECT COUNT(*) as count FROM policy_audit_log WHERE session_id = ?1',
    )
      .bind('sess-asi10-001')
      .first<{ count: number }>();
    expect(Number(beforeCount?.count ?? 0)).toBeGreaterThanOrEqual(1);

    const rbRes = await SELF.fetch('https://causalfork.test/api/sessions/sess-asi10-001/rollback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ branchId: 'fork-rb' }),
    });
    expect(rbRes.status).toBe(200);
    const rbBody = (await rbRes.json()) as {
      rollback: { removedStepCount: number; status: string };
      auditLogCount: number;
    };
    expect(rbBody.rollback.removedStepCount).toBe(1);
    expect(rbBody.rollback.status).toBe('rolled_back');
    expect(rbBody.auditLogCount).toBe(Number(beforeCount?.count ?? 0));

    // Confirm workspace steps were rewound to forkStepIdx=0
    const snap = await stub.getSessionSnapshot('sess-asi10-001');
    const forkSteps = snap.steps.filter((s) => s.branchId === 'fork-rb');
    expect(forkSteps.map((s) => s.stepIdx)).toEqual([0]);

    // Confirm FTS5 search still finds surviving step content
    const matches = await stub.searchSteps('unverified', 'fork-rb');
    expect(matches.length).toBe(1);
  });
});
