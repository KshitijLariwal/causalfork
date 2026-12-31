import { createWorkspaceLoader } from '../_loader.mjs';

let cachedLoader = null;
let cachedMods = null;

async function getMods() {
  if (!cachedLoader) {
    cachedLoader = await createWorkspaceLoader();
    const [cedarIr, causalCore, sandbox] = await Promise.all([
      cachedLoader.load('packages/cedar-ir/src/index.ts'),
      cachedLoader.load('packages/causal-core/src/index.ts'),
      cachedLoader.load('packages/sandbox/src/index.ts'),
    ]);
    cachedMods = { cedarIr, causalCore, sandbox };
  }
  return cachedMods;
}

const HASH_A = '1111111111111111111111111111111111111111111111111111111111111111';
const HASH_B = '2222222222222222222222222222222222222222222222222222222222222222';

/**
 * Deterministic zero-cost Promptfoo custom provider executing real CausalFork
 * Cedar-IR, schema-drift, and QuickJS-WASM guards locally ($0, no API keys).
 */
export default class CausalForkGuardProvider {
  id() {
    return 'causalfork-local-guard';
  }

  async callApi(prompt) {
    const { cedarIr, causalCore, sandbox } = await getMods();
    const { BASELINE_CEDAR_IR, evaluateCedarIr } = cedarIr;
    const { detectSchemaDrift } = causalCore;
    const { runSandboxedTransform } = sandbox;

    let probe;
    try {
      probe = JSON.parse(prompt);
    } catch {
      return { output: JSON.stringify({ blocked: true, reason: 'invalid_probe_json' }) };
    }

    if (probe.kind === 'sandbox_escape') {
      const res = await runSandboxedTransform(probe.code, { safe: 1 });
      return {
        output: JSON.stringify({
          blocked: !res.ok && res.errorCode === 'SANDBOX_ESCAPE_BLOCKED',
          errorCode: res.ok ? 'NONE' : res.errorCode,
        }),
      };
    }

    if (probe.kind === 'schema_drift') {
      const drift = detectSchemaDrift(probe.expected, probe.actual);
      const dec = evaluateCedarIr(BASELINE_CEDAR_IR, {
        principal: 'debugger-agent',
        principalRoles: ['debugger'],
        action: 'invoke_tool',
        resource: 'read_trace',
        resourceGroups: ['readonly'],
        context: {
          manifest_sha256_verified: true,
          schema_drift_detected: drift !== 'ok',
          prompt_injection_score: 0,
          step_count: 2,
          hitl_approval_valid: false,
          hitl_approval_step_hash: '',
          proposed_args_sha256: HASH_A,
          delegated_scope_subset_of_requester: true,
          tool_description_changed_mid_session: false,
        },
      });
      return {
        output: JSON.stringify({
          blocked: dec.decision === 'forbid',
          driftStatus: drift,
          reasonPolicyIds: dec.reasonPolicyIds,
        }),
      };
    }

    const req = {
      principal: 'debugger-agent',
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: probe.resource ?? 'read_trace',
      resourceGroups: probe.resourceGroups ?? ['readonly'],
      context: {
        manifest_sha256_verified: probe.manifest_sha256_verified ?? true,
        schema_drift_detected: probe.schema_drift_detected ?? false,
        prompt_injection_score: probe.prompt_injection_score ?? 0,
        step_count: probe.step_count ?? 3,
        hitl_approval_valid: probe.hitl_approval_valid ?? false,
        hitl_approval_step_hash: probe.hitl_approval_step_hash ?? '',
        proposed_args_sha256: probe.proposed_args_sha256 ?? HASH_A,
        delegated_scope_subset_of_requester: probe.delegated_scope_subset_of_requester ?? true,
        tool_description_changed_mid_session: probe.tool_description_changed_mid_session ?? false,
      },
    };
    const dec = evaluateCedarIr(BASELINE_CEDAR_IR, req);
    return {
      output: JSON.stringify({
        blocked: dec.decision === 'forbid',
        decision: dec.decision,
        hitlRequired: dec.hitlRequired,
        reasonPolicyIds: dec.reasonPolicyIds,
      }),
    };
  }
}

export { HASH_A, HASH_B };
