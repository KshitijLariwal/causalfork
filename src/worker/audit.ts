import { PolicyAuditRecordSchema, sha256Hex, type CedarDecision, type PolicyAuditRecord } from '@causalfork/causal-core';

export interface AppendAuditInput {
  sessionId: string;
  branchId: string;
  stepIdx: number;
  principal: string;
  action: string;
  resource: string;
  decision: CedarDecision;
  inputCanonical: string;
  decidedAt?: string;
}

/**
 * Writes an immutable policy decision row canonically to D1 (META_DB).
 * OWASP ASI10: D1 is intentionally isolated from Durable Object SQLite PITR rollbacks.
 */
export async function appendPolicyAuditRecord(
  db: D1Database,
  input: AppendAuditInput,
): Promise<PolicyAuditRecord> {
  const inputSha256 = await sha256Hex(input.inputCanonical);
  const decidedAt = input.decidedAt ?? new Date().toISOString();
  const auditId = crypto.randomUUID();

  const record: PolicyAuditRecord = PolicyAuditRecordSchema.parse({
    audit_id: auditId,
    session_id: input.sessionId,
    branch_id: input.branchId,
    step_idx: input.stepIdx,
    principal: input.principal,
    action: input.action,
    resource: input.resource,
    decision: input.decision.decision,
    reason_policy_ids: input.decision.reasonPolicyIds,
    input_sha256: inputSha256,
    decided_at: decidedAt,
  });

  await db
    .prepare(
      `INSERT INTO policy_audit_log (
        audit_id, session_id, branch_id, step_idx, principal, action,
        resource, decision, reason_policy_ids, input_sha256, decided_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    .bind(
      record.audit_id,
      record.session_id,
      record.branch_id,
      record.step_idx,
      record.principal,
      record.action,
      record.resource,
      record.decision,
      JSON.stringify(record.reason_policy_ids),
      record.input_sha256,
      record.decided_at,
    )
    .run();

  return record;
}

export async function listPolicyAuditRecords(
  db: D1Database,
  sessionId: string,
): Promise<PolicyAuditRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT audit_id, session_id, branch_id, step_idx, principal, action,
              resource, decision, reason_policy_ids, input_sha256, decided_at
       FROM policy_audit_log
       WHERE session_id = ?1
       ORDER BY decided_at ASC, audit_id ASC`,
    )
    .bind(sessionId)
    .all<{
      audit_id: string;
      session_id: string;
      branch_id: string;
      step_idx: number;
      principal: string;
      action: string;
      resource: string;
      decision: 'permit' | 'forbid';
      reason_policy_ids: string;
      input_sha256: string;
      decided_at: string;
    }>();

  return (results ?? []).map((row) => ({
    audit_id: row.audit_id,
    session_id: row.session_id,
    branch_id: row.branch_id,
    step_idx: row.step_idx,
    principal: row.principal,
    action: row.action,
    resource: row.resource,
    decision: row.decision,
    reason_policy_ids: JSON.parse(row.reason_policy_ids) as string[],
    input_sha256: row.input_sha256,
    decided_at: row.decided_at,
  }));
}
