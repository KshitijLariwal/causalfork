import type { CedarContext } from '@causalfork/causal-core';

export type CedarEffect = 'permit' | 'forbid';
export type CedarCompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
export type CedarContextKey = keyof CedarContext;

export type CedarValueRef =
  | { readonly kind: 'context'; readonly key: CedarContextKey }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'string'; readonly value: string };

export type CedarIrExpr =
  | { readonly kind: 'and'; readonly left: CedarIrExpr; readonly right: CedarIrExpr }
  | { readonly kind: 'or'; readonly left: CedarIrExpr; readonly right: CedarIrExpr }
  | { readonly kind: 'not'; readonly operand: CedarIrExpr }
  | { readonly kind: 'principal_in_role'; readonly role: string }
  | { readonly kind: 'resource_in_group'; readonly group: string }
  | {
      readonly kind: 'compare';
      readonly op: CedarCompareOp;
      readonly left: CedarValueRef;
      readonly right: CedarValueRef;
    };

export interface CedarIrPolicy {
  readonly id: string;
  readonly effect: CedarEffect;
  readonly principalRole: string | null;
  readonly action: string;
  readonly resourceGroup: string | null;
  readonly when: CedarIrExpr | null;
  readonly unless: CedarIrExpr | null;
}

export interface CompiledCedarPolicySet {
  readonly version: 1;
  readonly policies: readonly CedarIrPolicy[];
}
