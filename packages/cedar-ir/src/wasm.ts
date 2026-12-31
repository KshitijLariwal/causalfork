import {
  isAuthorized,
  validate,
  type AuthorizationAnswer,
  type AuthorizationCall,
  type EntityJson,
  type Schema,
  type ValidationAnswer,
} from '@cedar-policy/cedar-wasm/nodejs';
import type { CedarAuthRequest, CedarDecision } from '@causalfork/causal-core';

export interface CedarWasmValidationReport {
  ok: boolean;
  parseErrors: string[];
  validationErrors: string[];
  validationWarnings: string[];
}

/**
 * Splits a Cedar policy set string into a map keyed by each policy's @id("...") annotation
 * so @cedar-policy/cedar-wasm preserves real policy IDs in diagnostics.reason and validationErrors
 * instead of assigning synthetic policy0/policy1/policy2 names.
 */
function buildPolicyMap(policyText: string): Record<string, string> {
  const withoutComments = policyText.replace(/\/\/[^\r\n]*/g, '').trim();
  const map: Record<string, string> = {};
  const statements = withoutComments
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (let i = 0; i < statements.length; i += 1) {
    const stmt = `${statements[i]!};`;
    const idMatch = /@id\(\s*"([^"]+)"\s*\)/.exec(stmt);
    const key = idMatch?.[1] ?? `policy${i}`;
    map[key] = stmt;
  }
  return map;
}

/**
 * Validates a Cedar policy set against a Cedar JSON schema using @cedar-policy/cedar-wasm.
 * Strictly guards against the silent validation-error pitfall by requiring BOTH
 * `r.type === "success"` AND `r.validationErrors.length === 0`.
 */
export function validatePolicySetWithCedarWasm(
  policyText: string,
  schemaJson: Schema,
): CedarWasmValidationReport {
  const result: ValidationAnswer = validate({
    validationSettings: { mode: 'strict' },
    schema: schemaJson,
    policies: { staticPolicies: buildPolicyMap(policyText) },
  });

  if (result.type === 'failure') {
    return {
      ok: false,
      parseErrors: result.errors.map((e) => e.message),
      validationErrors: [],
      validationWarnings: [],
    };
  }

  const validationErrors = result.validationErrors.map(
    (e) => `${e.policyId}: ${e.error.message}`,
  );
  const validationWarnings = result.validationWarnings.map(
    (w) => `${w.policyId}: ${w.error.message}`,
  );

  return {
    ok: validationErrors.length === 0,
    parseErrors: [],
    validationErrors,
    validationWarnings,
  };
}

function buildEntities(request: CedarAuthRequest): EntityJson[] {
  const entities: EntityJson[] = [];

  for (const role of request.principalRoles) {
    entities.push({
      uid: { type: 'AgentRole', id: role },
      attrs: {},
      parents: [],
    });
  }

  for (const group of request.resourceGroups) {
    entities.push({
      uid: { type: 'ToolGroup', id: group },
      attrs: {},
      parents: [],
    });
  }

  entities.push({
    uid: { type: 'Agent', id: request.principal },
    attrs: {},
    parents: request.principalRoles.map((role) => ({ type: 'AgentRole', id: role })),
  });

  entities.push({
    uid: { type: 'Tool', id: request.resource },
    attrs: {},
    parents: request.resourceGroups.map((group) => ({ type: 'ToolGroup', id: group })),
  });

  return entities;
}

/**
 * Authoritative authorization evaluation via @cedar-policy/cedar-wasm (for browser Cedar Lab and CI).
 */
export function evaluateWithCedarWasm(
  policyText: string,
  schemaJson: Schema,
  request: CedarAuthRequest,
): CedarDecision {
  const call: AuthorizationCall = {
    principal: { type: 'Agent', id: request.principal },
    action: { type: 'Action', id: request.action },
    resource: { type: 'Tool', id: request.resource },
    context: request.context,
    schema: schemaJson,
    validateRequest: true,
    policies: { staticPolicies: buildPolicyMap(policyText) },
    entities: buildEntities(request),
  };

  const answer: AuthorizationAnswer = isAuthorized(call);
  if (answer.type === 'failure') {
    const msgs = answer.errors.map((e) => e.message).join('; ');
    throw new Error(`cedar-wasm authorization failure: ${msgs}`);
  }

  const reasons = [...answer.response.diagnostics.reason].sort();
  const decision = answer.response.decision === 'allow' ? 'permit' : 'forbid';

  return {
    decision,
    reasonPolicyIds: reasons,
    hitlRequired:
      decision === 'forbid' && reasons.includes('forbid-mutating-tools-without-signed-hitl'),
  };
}
