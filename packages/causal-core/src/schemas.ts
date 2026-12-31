import { z } from 'zod';

export const SchemaDriftStatusSchema = z.enum([
  'ok',
  'drift_breaking',
  'drift_extra_keys',
  'unknown',
]);
export type SchemaDriftStatus = z.infer<typeof SchemaDriftStatusSchema>;

export const TraceStepSchema = z
  .object({
    stepIdx: z.number().int().nonnegative(),
    branchId: z.string().min(1).default('main'),
    agentId: z.string().min(1),
    agentRole: z.string().min(1).default('debugger'),
    kind: z.enum(['thought', 'tool_call', 'tool_result', 'message', 'error']),
    content: z.string(),
    toolName: z.string().min(1).optional(),
    toolGroup: z.enum(['readonly', 'mutating']).optional(),
    toolArgs: z.record(z.string(), z.unknown()).optional(),
    expectedArgsSchema: z.record(z.string(), z.unknown()).optional(),
    manifestSha256: z.string().min(1).optional(),
    manifestSha256Verified: z.boolean().optional(),
    promptInjectionScore: z.number().int().min(0).max(100).optional(),
    delegatedScopeSubsetOfRequester: z.boolean().optional(),
    timestamp: z.string().min(1).optional(),
  })
  .strict();
export type TraceStep = z.infer<typeof TraceStepSchema>;

export const CausalEdgeSchema = z
  .object({
    edgeId: z.string().min(1),
    branchId: z.string().min(1).default('main'),
    sourceStepIdx: z.number().int().nonnegative(),
    targetStepIdx: z.number().int().nonnegative(),
    relation: z.enum(['temporal', 'data_dependency', 'tool_effect', 'causal_blame']),
    weight: z.number().min(0).max(1).optional(),
  })
  .strict();
export type CausalEdge = z.infer<typeof CausalEdgeSchema>;

export const BranchStatusSchema = z.enum([
  'active',
  'waiting_hitl',
  'completed',
  'rejected',
  'rolled_back',
]);
export type BranchStatus = z.infer<typeof BranchStatusSchema>;

export const BranchRecordSchema = z
  .object({
    branchId: z.string().min(1),
    sessionId: z.string().min(1),
    parentBranchId: z.string().min(1).nullable(),
    forkStepIdx: z.number().int().nonnegative(),
    intervention: z.string(),
    pitrBookmark: z.string().nullable(),
    status: BranchStatusSchema,
    workflowInstanceId: z.string().min(1).nullable().optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type BranchRecord = z.infer<typeof BranchRecordSchema>;

export const IngestTracePayloadSchema = z
  .object({
    sessionId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/),
    source: z.string().min(1).max(64).default('api_ingest'),
    title: z.string().min(1).max(200),
    steps: z.array(TraceStepSchema).min(1).max(500),
    edges: z.array(CausalEdgeSchema).max(2000).optional(),
  })
  .strict();
export type IngestTracePayload = z.infer<typeof IngestTracePayloadSchema>;

export const CedarContextSchema = z
  .object({
    manifest_sha256_verified: z.boolean(),
    schema_drift_detected: z.boolean(),
    prompt_injection_score: z.number().int().min(0),
    step_count: z.number().int().min(0),
    hitl_approval_valid: z.boolean(),
    hitl_approval_step_hash: z.string(),
    proposed_args_sha256: z.string(),
    delegated_scope_subset_of_requester: z.boolean(),
    tool_description_changed_mid_session: z.boolean(),
  })
  .strict();
export type CedarContext = z.infer<typeof CedarContextSchema>;

export const CedarAuthRequestSchema = z
  .object({
    principal: z.string().min(1),
    principalRoles: z.array(z.string().min(1)).default(['debugger']),
    action: z.literal('invoke_tool').default('invoke_tool'),
    resource: z.string().min(1),
    resourceGroups: z.array(z.enum(['readonly', 'mutating'])).min(1),
    context: CedarContextSchema,
  })
  .strict();
export type CedarAuthRequest = z.infer<typeof CedarAuthRequestSchema>;

export const CedarDecisionSchema = z
  .object({
    decision: z.enum(['permit', 'forbid']),
    reasonPolicyIds: z.array(z.string()),
    hitlRequired: z.boolean(),
  })
  .strict();
export type CedarDecision = z.infer<typeof CedarDecisionSchema>;

export const PolicyAuditRecordSchema = z
  .object({
    audit_id: z.string().min(1),
    session_id: z.string().min(1),
    branch_id: z.string().min(1),
    step_idx: z.number().int().nonnegative(),
    principal: z.string().min(1),
    action: z.string().min(1),
    resource: z.string().min(1),
    decision: z.enum(['permit', 'forbid']),
    reason_policy_ids: z.array(z.string()),
    input_sha256: z.string().length(64),
    decided_at: z.string().min(1),
  })
  .strict();
export type PolicyAuditRecord = z.infer<typeof PolicyAuditRecordSchema>;

export const HitlApprovalPayloadSchema = z
  .object({
    branchId: z.string().min(1),
    stepIdx: z.number().int().nonnegative(),
    approverId: z.string().min(1),
    approved: z.boolean(),
    proposedArgsSha256: z.string().length(64),
    rationale: z.string().min(1).max(1000),
  })
  .strict();
export type HitlApprovalPayload = z.infer<typeof HitlApprovalPayloadSchema>;
