import type { CedarAuthRequest, CedarDecision } from '@causalfork/causal-core';
import { compilePolicySetToIr, evaluateCedarIr } from '@causalfork/cedar-ir';

export interface CedarComparisonResult {
  validationOk: boolean;
  parseErrors: string[];
  validationErrors: string[];
  wasmDecision: CedarDecision | null;
  irDecision: CedarDecision | null;
  parityMatch: boolean;
  irDurationUs: number;
  wasmDurationMs: number;
}

type CedarWasmWebModule = typeof import('@cedar-policy/cedar-wasm/web');

let cedarWebPromise: Promise<CedarWasmWebModule> | null = null;

/**
 * Lazily loads and initializes @cedar-policy/cedar-wasm/web strictly when the user
 * opens/evaluates in the Cedar Policy Lab tab so initial page paint stays < 1s.
 */
async function loadCedarWasmWeb(): Promise<CedarWasmWebModule> {
  if (!cedarWebPromise) {
    cedarWebPromise = (async () => {
      const mod = await import('@cedar-policy/cedar-wasm/web');
      if (typeof mod.default === 'function') {
        await mod.default();
      }
      return mod;
    })();
  }
  return cedarWebPromise;
}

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

function buildEntities(request: CedarAuthRequest) {
  return [
    ...request.principalRoles.map((role) => ({
      uid: { type: 'AgentRole', id: role },
      attrs: {},
      parents: [],
    })),
    ...request.resourceGroups.map((group) => ({
      uid: { type: 'ToolGroup', id: group },
      attrs: {},
      parents: [],
    })),
    {
      uid: { type: 'Agent', id: request.principal },
      attrs: {},
      parents: request.principalRoles.map((role) => ({ type: 'AgentRole', id: role })),
    },
    {
      uid: { type: 'Tool', id: request.resource },
      attrs: {},
      parents: request.resourceGroups.map((group) => ({ type: 'ToolGroup', id: group })),
    },
  ];
}

/**
 * Compares authoritative @cedar-policy/cedar-wasm/web against zero-WASM Edge Cedar-IR
 * side by side, strictly enforcing r.type === "success" && r.validationErrors.length === 0.
 */
export async function evaluateCedarParityInBrowser(
  policyText: string,
  schemaJson: Record<string, unknown>,
  request: CedarAuthRequest,
): Promise<CedarComparisonResult> {
  const wasm = await loadCedarWasmWeb();
  const policyMap = buildPolicyMap(policyText);

  const valResult = wasm.validate({
    validationSettings: { mode: 'strict' },
    schema: schemaJson as never,
    policies: { staticPolicies: policyMap },
  });

  if (valResult.type === 'failure') {
    return {
      validationOk: false,
      parseErrors: valResult.errors.map((e) => e.message),
      validationErrors: [],
      wasmDecision: null,
      irDecision: null,
      parityMatch: false,
      irDurationUs: 0,
      wasmDurationMs: 0,
    };
  }

  const validationErrors = valResult.validationErrors.map(
    (e) => `${e.policyId}: ${e.error.message}`,
  );
  if (validationErrors.length > 0) {
    return {
      validationOk: false,
      parseErrors: [],
      validationErrors,
      wasmDecision: null,
      irDecision: null,
      parityMatch: false,
      irDurationUs: 0,
      wasmDurationMs: 0,
    };
  }

  const wasmT0 = performance.now();
  const auth = wasm.isAuthorized({
    principal: { type: 'Agent', id: request.principal },
    action: { type: 'Action', id: request.action },
    resource: { type: 'Tool', id: request.resource },
    context: request.context,
    schema: schemaJson as never,
    validateRequest: true,
    policies: { staticPolicies: policyMap },
    entities: buildEntities(request),
  });
  const wasmDurationMs = Number((performance.now() - wasmT0).toFixed(3));

  if (auth.type === 'failure') {
    return {
      validationOk: false,
      parseErrors: auth.errors.map((e) => e.message),
      validationErrors: [],
      wasmDecision: null,
      irDecision: null,
      parityMatch: false,
      irDurationUs: 0,
      wasmDurationMs,
    };
  }

  const wasmReasons = [...auth.response.diagnostics.reason].sort();
  const wasmDecision: CedarDecision = {
    decision: auth.response.decision === 'allow' ? 'permit' : 'forbid',
    reasonPolicyIds: wasmReasons,
    hitlRequired:
      auth.response.decision !== 'allow' &&
      wasmReasons.includes('forbid-mutating-tools-without-signed-hitl'),
  };

  const compiled = compilePolicySetToIr(policyText);
  const irT0 = performance.now();
  const irDecision = evaluateCedarIr(compiled, request);
  const irDurationUs = Number(((performance.now() - irT0) * 1000).toFixed(1));

  const parityMatch =
    wasmDecision.decision === irDecision.decision &&
    wasmDecision.hitlRequired === irDecision.hitlRequired &&
    JSON.stringify(wasmDecision.reasonPolicyIds) === JSON.stringify(irDecision.reasonPolicyIds);

  return {
    validationOk: true,
    parseErrors: [],
    validationErrors: [],
    wasmDecision,
    irDecision,
    parityMatch,
    irDurationUs,
    wasmDurationMs,
  };
}
