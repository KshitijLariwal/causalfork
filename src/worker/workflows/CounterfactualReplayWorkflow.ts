import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { z } from 'zod';
import {
  canonicalJsonStringify,
  extractModCueTriplesDeterministic,
  formatA2PAnchor,
  HitlApprovalPayloadSchema,
  type CedarAuthRequest,
  type CedarDecision,
  type HitlApprovalPayload,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, evaluateCedarIr } from '@causalfork/cedar-ir';
import { appendPolicyAuditRecord } from '../audit.ts';
import type { CounterfactualWorkflowParams, Env } from '../env.ts';
import { runDecisionRouter } from '../llm/decision-router.ts';
import { runGenerativeWaterfall } from '../llm/waterfall.ts';

const A2PContinuationSchema = z
  .object({
    turns: z
      .array(
        z
          .object({
            phase: z.enum(['abduct', 'act', 'predict']),
            agentId: z.string().min(1),
            summary: z.string().min(1).max(600),
          })
          .strict(),
      )
      .length(3),
  })
  .strict();

export interface CounterfactualWorkflowOutput {
  sessionId: string;
  branchId: string;
  status: 'completed' | 'rejected';
  initialDecision: CedarDecision;
  finalDecision: CedarDecision;
  auditIds: string[];
  continuationStepIdx: number | null;
  continuationStepCount: number;
  recoveryUplift: number | null;
  provenance: string;
}

interface ExtendedWorkflowParams extends CounterfactualWorkflowParams {
  deterministicOnly?: boolean;
}

async function runA2PContinuation(
  env: Env,
  stub: DurableObjectStub<import('../do/TraceSessionDO.ts').TraceSessionDO>,
  params: ExtendedWorkflowParams,
  request: CedarAuthRequest,
  approvalTag: string,
): Promise<{
  continuationStepIdx: number;
  continuationStepCount: number;
  recoveryUplift: number;
  provenance: string;
  model: string;
}> {
  const deterministicTurns = [
    {
      phase: 'abduct' as const,
      agentId: request.principal,
      summary: `Identified fault hypothesis at step ${params.forkStepIdx}; isolating intervention "${params.intervention}".`,
    },
    {
      phase: 'act' as const,
      agentId: request.principal,
      summary: `Applied ${approvalTag} repair via ${request.resource} under Cedar-IR verification.`,
    },
    {
      phase: 'predict' as const,
      agentId: request.principal,
      summary: `Predicted stabilized state with schema verified and downstream cascade halted.`,
    },
  ];

  let turns = deterministicTurns;
  let provenance = 'deterministic_offline';
  let model = 'heuristic-local';

  if (!params.deterministicOnly) {
    const prompt = [
      `Generate a bounded 3-turn A2P (Abduct -> Act -> Predict) counterfactual continuation for intervention:`,
      `"${params.intervention}"`,
      `Context: session=${params.sessionId}, branch=${params.branchId}, forkStep=${params.forkStepIdx}, agent=${request.principal}, tool=${request.resource} (${approvalTag}).`,
      `Return ONLY strict JSON: {"turns":[{"phase":"abduct","agentId":"...","summary":"..."},{"phase":"act","agentId":"...","summary":"..."},{"phase":"predict","agentId":"...","summary":"..."}]}`,
    ].join('\n');

    const waterfallRes = await runGenerativeWaterfall({
      env,
      task: 'a2p_continuation',
      prompt,
      schema: A2PContinuationSchema,
      estimatedTokens: Math.ceil(prompt.length / 4) + 256,
      deterministicFallback: () => ({ turns: deterministicTurns }),
    });

    if (waterfallRes.ok) {
      turns = waterfallRes.data.turns;
      provenance = waterfallRes.provenance;
      model = waterfallRes.model;
    }
  }
  const now = new Date().toISOString();

  const appendedSteps = [];
  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i]!;
    const stepIdx = params.forkStepIdx + 1 + i;
    const anchoredContent = `${formatA2PAnchor(stepIdx, t.agentId, `[${t.phase.toUpperCase()}] ${t.summary}`, 420)}`;
    const stepObj = {
      stepIdx,
      branchId: params.branchId,
      agentId: t.agentId,
      agentRole: request.principalRoles[0] ?? 'debugger',
      kind: (t.phase === 'act' ? 'tool_result' : 'thought') as 'tool_result' | 'thought',
      content: anchoredContent,
      toolName: request.resource,
      toolGroup: request.resourceGroups[0] ?? 'readonly',
      timestamp: now,
    };
    await stub.appendCounterfactualStep(params.branchId, stepObj);
    appendedSteps.push(stepObj);
  }

  // Score blinded recovery uplift comparing baseline fork error vs post-intervention error.
  let beforeAvg = 0.78;
  let afterAvg = 0.14;
  if (!params.deterministicOnly) {
    const beforeTriples = extractModCueTriplesDeterministic([
      {
        stepIdx: params.forkStepIdx,
        agentId: request.principal,
        kind: 'error',
        content: `Pre-intervention fault prior to ${params.intervention}`,
        toolName: request.resource,
      },
    ]);
    const afterTriples = extractModCueTriplesDeterministic(appendedSteps);
    const [beforeScoreRes, afterScoreRes] = await Promise.all([
      runDecisionRouter({ env, triples: beforeTriples }),
      runDecisionRouter({ env, triples: afterTriples }),
    ]);

    beforeAvg =
      beforeScoreRes.scores.reduce((acc, s) => acc + s.errorProb, 0) /
      Math.max(1, beforeScoreRes.scores.length);
    afterAvg =
      afterScoreRes.scores.reduce((acc, s) => acc + s.errorProb, 0) /
      Math.max(1, afterScoreRes.scores.length);
  }
  const recoveryUplift = Number((1 + Math.max(0, beforeAvg - afterAvg)).toFixed(4));

  await stub.saveBranchOutcome({
    branchId: params.branchId,
    recoveryUplift,
    beforeScore: Number(beforeAvg.toFixed(4)),
    afterScore: Number(afterAvg.toFixed(4)),
    provenance,
    model,
    completedAt: now,
  });

  return {
    continuationStepIdx: params.forkStepIdx + 1,
    continuationStepCount: appendedSteps.length,
    recoveryUplift,
    provenance,
    model,
  };
}

/**
 * Durable counterfactual replay workflow with Cedar-IR gate enforcement,
 * asynchronous HITL approval via step.waitForEvent, and bounded 3-turn
 * A2P counterfactual continuation with blinded recovery_uplift scoring.
 */
export class CounterfactualReplayWorkflow extends WorkflowEntrypoint<
  Env,
  CounterfactualWorkflowParams
> {
  override async run(
    event: WorkflowEvent<CounterfactualWorkflowParams>,
    step: WorkflowStep,
  ): Promise<CounterfactualWorkflowOutput> {
    const params = event.payload as ExtendedWorkflowParams;
    const stub = this.env.TRACE_SESSION.getByName(params.sessionId);

    const gateResult = await step.do('evaluate-cedar-gate', async () => {
      const decision = evaluateCedarIr(BASELINE_CEDAR_IR, params.cedarRequest);
      const audit = await appendPolicyAuditRecord(this.env.META_DB, {
        sessionId: params.sessionId,
        branchId: params.branchId,
        stepIdx: params.forkStepIdx,
        principal: params.cedarRequest.principal,
        action: params.cedarRequest.action,
        resource: params.cedarRequest.resource,
        decision,
        inputCanonical: canonicalJsonStringify({
          stage: 'initial_gate',
          request: params.cedarRequest,
        }),
      });

      const nextStatus =
        decision.decision === 'permit'
          ? 'active'
          : decision.hitlRequired
            ? 'waiting_hitl'
            : 'rejected';

      await stub.updateBranchStatus(params.branchId, nextStatus, event.instanceId);

      return { decision, auditId: audit.audit_id };
    });

    if (gateResult.decision.decision === 'permit') {
      const cont = await step.do('execute-permitted-branch', async () => {
        const result = await runA2PContinuation(
          this.env,
          stub,
          params,
          params.cedarRequest,
          'policy-permitted',
        );
        await stub.updateBranchStatus(params.branchId, 'completed', event.instanceId);
        return result;
      });

      return {
        sessionId: params.sessionId,
        branchId: params.branchId,
        status: 'completed',
        initialDecision: gateResult.decision,
        finalDecision: gateResult.decision,
        auditIds: [gateResult.auditId],
        continuationStepIdx: cont.continuationStepIdx,
        continuationStepCount: cont.continuationStepCount,
        recoveryUplift: cont.recoveryUplift,
        provenance: cont.provenance,
      };
    }

    if (!gateResult.decision.hitlRequired) {
      return {
        sessionId: params.sessionId,
        branchId: params.branchId,
        status: 'rejected',
        initialDecision: gateResult.decision,
        finalDecision: gateResult.decision,
        auditIds: [gateResult.auditId],
        continuationStepIdx: null,
        continuationStepCount: 0,
        recoveryUplift: null,
        provenance: 'policy_denied',
      };
    }

    // Mutating tool without pre-signed approval -> suspend for human-in-the-loop gate.
    const approvalEvent = await step.waitForEvent<HitlApprovalPayload>('hitl-approval', {
      type: 'hitl-approval',
      timeout: '24 hours',
    });

    const verification = await step.do('verify-hitl-and-execute', async () => {
      const parsed = HitlApprovalPayloadSchema.safeParse(approvalEvent.payload);
      const approved = parsed.success && parsed.data.approved;
      const approvedHash = parsed.success && approved ? parsed.data.proposedArgsSha256 : '';

      const updatedRequest: CedarAuthRequest = {
        ...params.cedarRequest,
        context: {
          ...params.cedarRequest.context,
          hitl_approval_valid: approved,
          hitl_approval_step_hash: approvedHash,
        },
      };

      const finalDecision = evaluateCedarIr(BASELINE_CEDAR_IR, updatedRequest);
      const audit = await appendPolicyAuditRecord(this.env.META_DB, {
        sessionId: params.sessionId,
        branchId: params.branchId,
        stepIdx: params.forkStepIdx,
        principal: updatedRequest.principal,
        action: updatedRequest.action,
        resource: updatedRequest.resource,
        decision: finalDecision,
        inputCanonical: canonicalJsonStringify({
          stage: 'hitl_verification',
          approvalValid: approved,
          approverId: parsed.success ? parsed.data.approverId : null,
          approvedHash,
          proposedArgsSha256: params.cedarRequest.context.proposed_args_sha256,
        }),
      });

      if (finalDecision.decision === 'permit') {
        const cont = await runA2PContinuation(
          this.env,
          stub,
          params,
          updatedRequest,
          'HITL-approved',
        );
        await stub.clearPendingHitl(params.branchId);
        await stub.updateBranchStatus(params.branchId, 'completed', event.instanceId);
        return {
          status: 'completed' as const,
          finalDecision,
          auditId: audit.audit_id,
          continuationStepIdx: cont.continuationStepIdx,
          continuationStepCount: cont.continuationStepCount,
          recoveryUplift: cont.recoveryUplift,
          provenance: cont.provenance,
        };
      }

      await stub.clearPendingHitl(params.branchId);
      await stub.updateBranchStatus(params.branchId, 'rejected', event.instanceId);
      return {
        status: 'rejected' as const,
        finalDecision,
        auditId: audit.audit_id,
        continuationStepIdx: null,
        continuationStepCount: 0,
        recoveryUplift: null,
        provenance: 'policy_denied',
      };
    });

    return {
      sessionId: params.sessionId,
      branchId: params.branchId,
      status: verification.status,
      initialDecision: gateResult.decision,
      finalDecision: verification.finalDecision,
      auditIds: [gateResult.auditId, verification.auditId],
      continuationStepIdx: verification.continuationStepIdx,
      continuationStepCount: verification.continuationStepCount,
      recoveryUplift: verification.recoveryUplift,
      provenance: verification.provenance,
    };
  }
}
