import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import {
  canonicalJsonStringify,
  HitlApprovalPayloadSchema,
  type CedarAuthRequest,
  type CedarDecision,
  type HitlApprovalPayload,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, evaluateCedarIr } from '@causalfork/cedar-ir';
import { appendPolicyAuditRecord } from '../audit.ts';
import type { CounterfactualWorkflowParams, Env } from '../env.ts';

export interface CounterfactualWorkflowOutput {
  sessionId: string;
  branchId: string;
  status: 'completed' | 'rejected';
  initialDecision: CedarDecision;
  finalDecision: CedarDecision;
  auditIds: string[];
  continuationStepIdx: number | null;
}

/**
 * Durable counterfactual replay workflow with Cedar-IR gate enforcement and
 * asynchronous HITL approval via step.waitForEvent.
 */
export class CounterfactualReplayWorkflow extends WorkflowEntrypoint<
  Env,
  CounterfactualWorkflowParams
> {
  override async run(
    event: WorkflowEvent<CounterfactualWorkflowParams>,
    step: WorkflowStep,
  ): Promise<CounterfactualWorkflowOutput> {
    const params = event.payload;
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
      const continuationStepIdx = await step.do('execute-permitted-branch', async () => {
        const nextIdx = params.forkStepIdx + 1;
        await stub.appendCounterfactualStep(params.branchId, {
          stepIdx: nextIdx,
          branchId: params.branchId,
          agentId: params.cedarRequest.principal,
          agentRole: params.cedarRequest.principalRoles[0] ?? 'debugger',
          kind: 'tool_result',
          content: `[counterfactual-stub] Executed intervention: ${params.intervention}`,
          toolName: params.cedarRequest.resource,
          toolGroup: params.cedarRequest.resourceGroups[0] ?? 'readonly',
          timestamp: new Date().toISOString(),
        });
        await stub.updateBranchStatus(params.branchId, 'completed', event.instanceId);
        return nextIdx;
      });

      return {
        sessionId: params.sessionId,
        branchId: params.branchId,
        status: 'completed',
        initialDecision: gateResult.decision,
        finalDecision: gateResult.decision,
        auditIds: [gateResult.auditId],
        continuationStepIdx,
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
        const nextIdx = params.forkStepIdx + 1;
        await stub.appendCounterfactualStep(params.branchId, {
          stepIdx: nextIdx,
          branchId: params.branchId,
          agentId: updatedRequest.principal,
          agentRole: updatedRequest.principalRoles[0] ?? 'debugger',
          kind: 'tool_result',
          content: `[counterfactual-stub] HITL-approved execution: ${params.intervention}`,
          toolName: updatedRequest.resource,
          toolGroup: updatedRequest.resourceGroups[0] ?? 'mutating',
          timestamp: new Date().toISOString(),
        });
        await stub.updateBranchStatus(params.branchId, 'completed', event.instanceId);
        return {
          status: 'completed' as const,
          finalDecision,
          auditId: audit.audit_id,
          continuationStepIdx: nextIdx,
        };
      }

      await stub.updateBranchStatus(params.branchId, 'rejected', event.instanceId);
      return {
        status: 'rejected' as const,
        finalDecision,
        auditId: audit.audit_id,
        continuationStepIdx: null,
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
    };
  }
}
