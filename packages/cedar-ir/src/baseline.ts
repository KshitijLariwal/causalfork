import type { CompiledCedarPolicySet } from './types.ts';

/**
 * Precompiled zero-allocation IR synced with policies/agent-baseline.cedar.
 * Enforced in tests/unit/cedar-parity.test.ts: compilePolicySetToIr(file) must deep-equal this constant.
 */
export const BASELINE_CEDAR_IR: CompiledCedarPolicySet = {
  version: 1,
  policies: [
    {
      id: 'permit-readonly-tools-verified-manifest',
      effect: 'permit',
      principalRole: 'debugger',
      action: 'invoke_tool',
      resourceGroup: null,
      when: {
        kind: 'and',
        left: {
          kind: 'compare',
          op: '==',
          left: { kind: 'context', key: 'manifest_sha256_verified' },
          right: { kind: 'bool', value: true },
        },
        right: {
          kind: 'or',
          left: { kind: 'resource_in_group', group: 'readonly' },
          right: {
            kind: 'and',
            left: {
              kind: 'and',
              left: {
                kind: 'and',
                left: { kind: 'resource_in_group', group: 'mutating' },
                right: {
                  kind: 'compare',
                  op: '==',
                  left: { kind: 'context', key: 'hitl_approval_valid' },
                  right: { kind: 'bool', value: true },
                },
              },
              right: {
                kind: 'compare',
                op: '!=',
                left: { kind: 'context', key: 'hitl_approval_step_hash' },
                right: { kind: 'string', value: '' },
              },
            },
            right: {
              kind: 'compare',
              op: '==',
              left: { kind: 'context', key: 'hitl_approval_step_hash' },
              right: { kind: 'context', key: 'proposed_args_sha256' },
            },
          },
        },
      },
      unless: null,
    },
    {
      id: 'forbid-mutating-tools-without-signed-hitl',
      effect: 'forbid',
      principalRole: null,
      action: 'invoke_tool',
      resourceGroup: 'mutating',
      when: null,
      unless: {
        kind: 'and',
        left: {
          kind: 'and',
          left: {
            kind: 'compare',
            op: '==',
            left: { kind: 'context', key: 'hitl_approval_valid' },
            right: { kind: 'bool', value: true },
          },
          right: {
            kind: 'compare',
            op: '!=',
            left: { kind: 'context', key: 'hitl_approval_step_hash' },
            right: { kind: 'string', value: '' },
          },
        },
        right: {
          kind: 'compare',
          op: '==',
          left: { kind: 'context', key: 'hitl_approval_step_hash' },
          right: { kind: 'context', key: 'proposed_args_sha256' },
        },
      },
    },
    {
      id: 'forbid-runtime-rugpull-or-poisoned-manifest',
      effect: 'forbid',
      principalRole: null,
      action: 'invoke_tool',
      resourceGroup: null,
      when: {
        kind: 'or',
        left: {
          kind: 'or',
          left: {
            kind: 'or',
            left: {
              kind: 'or',
              left: {
                kind: 'or',
                left: {
                  kind: 'compare',
                  op: '==',
                  left: { kind: 'context', key: 'manifest_sha256_verified' },
                  right: { kind: 'bool', value: false },
                },
                right: {
                  kind: 'compare',
                  op: '==',
                  left: { kind: 'context', key: 'schema_drift_detected' },
                  right: { kind: 'bool', value: true },
                },
              },
              right: {
                kind: 'compare',
                op: '>=',
                left: { kind: 'context', key: 'prompt_injection_score' },
                right: { kind: 'number', value: 60 },
              },
            },
            right: {
              kind: 'compare',
              op: '>',
              left: { kind: 'context', key: 'step_count' },
              right: { kind: 'number', value: 25 },
            },
          },
          right: {
            kind: 'compare',
            op: '==',
            left: { kind: 'context', key: 'delegated_scope_subset_of_requester' },
            right: { kind: 'bool', value: false },
          },
        },
        right: {
          kind: 'compare',
          op: '==',
          left: { kind: 'context', key: 'tool_description_changed_mid_session' },
          right: { kind: 'bool', value: true },
        },
      },
      unless: null,
    },
  ],
};
