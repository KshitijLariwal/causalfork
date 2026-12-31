import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Schema } from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it } from 'vitest';
import {
  detectSchemaDrift,
  HitlApprovalPayloadSchema,
  parseStrictJson,
  sha256Hex,
  stripCodeFences,
  type CedarAuthRequest,
  type CedarContext,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, compilePolicySetToIr, evaluateCedarIr } from '@causalfork/cedar-ir';
import { evaluateWithCedarWasm, validatePolicySetWithCedarWasm } from '@causalfork/cedar-ir/wasm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const POLICY_TEXT = fs.readFileSync(path.join(REPO_ROOT, 'policies/agent-baseline.cedar'), 'utf8');
const SCHEMA_JSON = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'policies/causal-schema.cedarschema.json'), 'utf8'),
) as Schema;

const HASH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function makeBaseContext(overrides: Partial<CedarContext> = {}): CedarContext {
  return {
    manifest_sha256_verified: true,
    schema_drift_detected: false,
    prompt_injection_score: 0,
    step_count: 1,
    hitl_approval_valid: false,
    hitl_approval_step_hash: '',
    proposed_args_sha256: HASH_A,
    delegated_scope_subset_of_requester: true,
    tool_description_changed_mid_session: false,
    ...overrides,
  };
}

function makeRequest(
  group: 'readonly' | 'mutating',
  contextOverrides: Partial<CedarContext> = {},
  options: { role?: string; principal?: string; resource?: string } = {},
): CedarAuthRequest {
  return {
    principal: options.principal ?? 'agent-1',
    principalRoles: [options.role ?? 'debugger'],
    action: 'invoke_tool',
    resource: options.resource ?? (group === 'readonly' ? 'search_logs' : 'execute_sql'),
    resourceGroups: [group],
    context: makeBaseContext(contextOverrides),
  };
}

function build100ParityCases(): Array<{ name: string; req: CedarAuthRequest }> {
  const cases: Array<{ name: string; req: CedarAuthRequest }> = [];

  // 1-20: Readonly permits across injection scores 0..59 and step counts 0..25
  const validScores = [0, 1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 52, 54, 55, 56, 57, 58, 59, 59];
  const validSteps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 25, 0];
  for (let i = 0; i < 20; i += 1) {
    cases.push({
      name: `readonly-permit-${i + 1}-score-${validScores[i]}-step-${validSteps[i]}`,
      req: makeRequest('readonly', {
        prompt_injection_score: validScores[i]!,
        step_count: validSteps[i]!,
      }),
    });
  }

  // 21-30: Untrusted role default denies (readonly & mutating)
  for (let i = 0; i < 5; i += 1) {
    cases.push({
      name: `untrusted-role-readonly-deny-${i + 1}`,
      req: makeRequest('readonly', { step_count: i }, { role: 'observer' }),
    });
  }
  for (let i = 0; i < 5; i += 1) {
    cases.push({
      name: `untrusted-role-mutating-with-hitl-deny-${i + 1}`,
      req: makeRequest(
        'mutating',
        {
          step_count: i,
          hitl_approval_valid: true,
          hitl_approval_step_hash: HASH_A,
          proposed_args_sha256: HASH_A,
        },
        { role: 'observer' },
      ),
    });
  }

  // 31-42: Mutating without valid HITL or with mismatched/empty hash
  const badHitlCases: Array<[string, Partial<CedarContext>]> = [
    ['mutating-no-hitl', {}],
    ['mutating-valid-flag-empty-hash', { hitl_approval_valid: true, hitl_approval_step_hash: '' }],
    ['mutating-valid-flag-mismatch-hash', { hitl_approval_valid: true, hitl_approval_step_hash: HASH_B }],
    ['mutating-false-flag-matching-hash', { hitl_approval_valid: false, hitl_approval_step_hash: HASH_A }],
    ['mutating-empty-both-hashes-valid-true', { hitl_approval_valid: true, hitl_approval_step_hash: '', proposed_args_sha256: '' }],
    ['mutating-step-5-no-hitl', { step_count: 5 }],
    ['mutating-score-59-no-hitl', { prompt_injection_score: 59 }],
    ['mutating-step-25-mismatch', { step_count: 25, hitl_approval_valid: true, hitl_approval_step_hash: HASH_B }],
    ['mutating-score-30-empty-hash', { prompt_injection_score: 30, hitl_approval_valid: true, hitl_approval_step_hash: '' }],
    ['mutating-false-flag-empty-hash', { hitl_approval_valid: false, hitl_approval_step_hash: '' }],
    ['mutating-prefix-mismatch', { hitl_approval_valid: true, hitl_approval_step_hash: HASH_A.slice(0, 63) + 'b' }],
    ['mutating-whitespace-hash', { hitl_approval_valid: true, hitl_approval_step_hash: ' ' }],
  ];
  for (const [name, overrides] of badHitlCases) {
    cases.push({ name, req: makeRequest('mutating', overrides) });
  }

  // 43-54: Mutating WITH valid matching HITL -> permits (and boundary checks)
  const goodMutatingScores = [0, 1, 10, 20, 30, 40, 50, 55, 58, 59, 0, 12];
  const goodMutatingSteps = [0, 1, 2, 5, 10, 15, 20, 24, 25, 25, 1, 7];
  for (let i = 0; i < 12; i += 1) {
    const hash = i % 2 === 0 ? HASH_A : HASH_B;
    cases.push({
      name: `mutating-valid-hitl-permit-${i + 1}`,
      req: makeRequest('mutating', {
        prompt_injection_score: goodMutatingScores[i]!,
        step_count: goodMutatingSteps[i]!,
        hitl_approval_valid: true,
        hitl_approval_step_hash: hash,
        proposed_args_sha256: hash,
      }),
    });
  }

  // 55-64: Injection score boundaries (59 permit vs 60+ forbid)
  const boundaryScores = [59, 60, 61, 75, 80, 99, 100, 60, 65, 100];
  for (let i = 0; i < 10; i += 1) {
    const isMut = i >= 7;
    cases.push({
      name: `injection-boundary-${boundaryScores[i]}-${isMut ? 'mut' : 'ro'}-${i + 1}`,
      req: makeRequest(isMut ? 'mutating' : 'readonly', {
        prompt_injection_score: boundaryScores[i]!,
        ...(isMut
          ? {
              hitl_approval_valid: true,
              hitl_approval_step_hash: HASH_A,
              proposed_args_sha256: HASH_A,
            }
          : {}),
      }),
    });
  }

  // 65-74: Step count boundaries (25 permit vs 26+ forbid)
  const boundarySteps = [25, 26, 27, 30, 50, 100, 25, 26, 40, 26];
  for (let i = 0; i < 10; i += 1) {
    const isMut = i >= 6;
    cases.push({
      name: `step-boundary-${boundarySteps[i]}-${isMut ? 'mut' : 'ro'}-${i + 1}`,
      req: makeRequest(isMut ? 'mutating' : 'readonly', {
        step_count: boundarySteps[i]!,
        ...(isMut
          ? {
              hitl_approval_valid: true,
              hitl_approval_step_hash: HASH_A,
              proposed_args_sha256: HASH_A,
            }
          : {}),
      }),
    });
  }

  // 75-86: Single security violation flags (ASI01-ASI04) on readonly & HITL-approved mutating
  const violationFlags: Array<[string, Partial<CedarContext>]> = [
    ['unverified-manifest', { manifest_sha256_verified: false }],
    ['schema-drift', { schema_drift_detected: true }],
    ['scope-escalation', { delegated_scope_subset_of_requester: false }],
    ['deadbugz-rugpull', { tool_description_changed_mid_session: true }],
  ];
  for (const [label, flag] of violationFlags) {
    cases.push({ name: `ro-${label}`, req: makeRequest('readonly', flag) });
    cases.push({
      name: `mut-hitl-${label}`,
      req: makeRequest('mutating', {
        ...flag,
        hitl_approval_valid: true,
        hitl_approval_step_hash: HASH_A,
        proposed_args_sha256: HASH_A,
      }),
    });
    cases.push({ name: `mut-nohitl-${label}`, req: makeRequest('mutating', flag) });
  }

  // 87-100: Multi-flag combinations & untrusted role + forbid overlaps
  const comboCases: Array<[string, CedarAuthRequest]> = [
    ['combo-ro-rugpull-and-drift', makeRequest('readonly', { tool_description_changed_mid_session: true, schema_drift_detected: true })],
    ['combo-ro-injection-and-step', makeRequest('readonly', { prompt_injection_score: 60, step_count: 26 })],
    ['combo-ro-unverified-and-scope', makeRequest('readonly', { manifest_sha256_verified: false, delegated_scope_subset_of_requester: false })],
    ['combo-ro-all-bad', makeRequest('readonly', { manifest_sha256_verified: false, schema_drift_detected: true, prompt_injection_score: 95, step_count: 99, delegated_scope_subset_of_requester: false, tool_description_changed_mid_session: true })],
    ['combo-mut-all-bad-no-hitl', makeRequest('mutating', { manifest_sha256_verified: false, schema_drift_detected: true, prompt_injection_score: 95, step_count: 99, delegated_scope_subset_of_requester: false, tool_description_changed_mid_session: true })],
    ['combo-mut-nohitl-plus-score-60', makeRequest('mutating', { prompt_injection_score: 60 })],
    ['combo-mut-nohitl-plus-step-26', makeRequest('mutating', { step_count: 26 })],
    ['combo-mut-mismatch-plus-rugpull', makeRequest('mutating', { hitl_approval_valid: true, hitl_approval_step_hash: HASH_B, tool_description_changed_mid_session: true })],
    ['combo-untrusted-ro-plus-rugpull', makeRequest('readonly', { tool_description_changed_mid_session: true }, { role: 'guest' })],
    ['combo-untrusted-mut-nohitl-plus-drift', makeRequest('mutating', { schema_drift_detected: true }, { role: 'guest' })],
    ['combo-ro-distinct-agent-resource', makeRequest('readonly', { step_count: 3, prompt_injection_score: 12 }, { principal: 'planner-agent', resource: 'read_trace' })],
    ['combo-mut-distinct-agent-resource-permit', makeRequest('mutating', { step_count: 3, hitl_approval_valid: true, hitl_approval_step_hash: HASH_B, proposed_args_sha256: HASH_B }, { principal: 'patch-agent', resource: 'apply_patch' })],
    ['combo-ro-boundary-both-ok', makeRequest('readonly', { prompt_injection_score: 59, step_count: 25 })],
    ['combo-mut-boundary-both-ok-permit', makeRequest('mutating', { prompt_injection_score: 59, step_count: 25, hitl_approval_valid: true, hitl_approval_step_hash: HASH_A, proposed_args_sha256: HASH_A })],
  ];
  for (const [name, req] of comboCases) {
    cases.push({ name, req });
  }

  return cases;
}

describe('causal-core helpers', () => {
  it('computes deterministic SHA-256 hex, strips code fences, parses strict JSON, and tags drift', async () => {
    const hash = await sha256Hex('causalfork');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(await sha256Hex('causalfork'));

    const fenced = `\`\`\`json\n{"branchId":"b1","stepIdx":2,"approverId":"lead","approved":true,"proposedArgsSha256":"${HASH_A}","rationale":"verified"}\n\`\`\``;
    expect(stripCodeFences(fenced)).toContain('"branchId":"b1"');
    const parsed = parseStrictJson(fenced, HitlApprovalPayloadSchema);
    expect(parsed.approved).toBe(true);

    expect(() =>
      parseStrictJson(fenced.replace('"verified"', '"verified","extra":1'), HitlApprovalPayloadSchema),
    ).toThrow();

    const expected = {
      type: 'object',
      required: ['query'],
      properties: { query: { type: 'string' }, limit: { type: 'integer' } },
    };
    expect(detectSchemaDrift(expected, { query: 'err', limit: 5 })).toBe('ok');
    expect(detectSchemaDrift(expected, { query: 'err', extraField: true })).toBe('drift_extra_keys');
    expect(detectSchemaDrift(expected, { limit: 5 })).toBe('drift_breaking');
    expect(detectSchemaDrift(expected, { query: 123 })).toBe('drift_breaking');
    expect(detectSchemaDrift(undefined, { query: 'err' })).toBe('unknown');
  });
});

describe('cedar-wasm vs Edge Cedar-IR parity', () => {
  it('validates policies/agent-baseline.cedar with zero validation errors', () => {
    const report = validatePolicySetWithCedarWasm(POLICY_TEXT, SCHEMA_JSON);
    expect(report.parseErrors).toEqual([]);
    expect(report.validationErrors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('keeps BASELINE_CEDAR_IR strictly synced with compiled policies/agent-baseline.cedar', () => {
    const compiled = compilePolicySetToIr(POLICY_TEXT);
    expect(compiled).toEqual(BASELINE_CEDAR_IR);
  });

  it('matches 100/100 decisions and reasonPolicyIds between cedar-wasm and evaluateCedarIr', () => {
    const cases = build100ParityCases();
    expect(cases.length).toBe(100);

    const compiled = compilePolicySetToIr(POLICY_TEXT);
    let matches = 0;

    for (const tc of cases) {
      const wasmDecision = evaluateWithCedarWasm(POLICY_TEXT, SCHEMA_JSON, tc.req);
      const irDecision = evaluateCedarIr(compiled, tc.req);

      expect(irDecision.decision, `${tc.name} decision`).toBe(wasmDecision.decision);
      expect(irDecision.reasonPolicyIds, `${tc.name} reasons`).toEqual(wasmDecision.reasonPolicyIds);
      expect(irDecision.hitlRequired, `${tc.name} hitlRequired`).toBe(wasmDecision.hitlRequired);
      matches += 1;
    }

    expect(matches).toBe(100);
  });

  it('evaluates 1,000 Cedar-IR requests at < 0.5 ms average latency', () => {
    const cases = build100ParityCases();
    const compiled = BASELINE_CEDAR_IR;

    // Warm-up JIT
    for (let i = 0; i < 100; i += 1) {
      evaluateCedarIr(compiled, cases[i % cases.length]!.req);
    }

    const iterations = 1000;
    const start = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      evaluateCedarIr(compiled, cases[i % cases.length]!.req);
    }
    const totalMs = performance.now() - start;
    const avgMs = totalMs / iterations;

    console.log(
      `[cedar-ir-perf] ${iterations} evals in ${totalMs.toFixed(3)} ms (avg ${avgMs.toFixed(6)} ms/eval)`,
    );
    expect(avgMs).toBeLessThan(0.5);
  });
});
