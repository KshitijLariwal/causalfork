import type { CedarAuthRequest, CedarContext, CedarContext as Ctx, CedarDecision } from '@causalfork/causal-core';
import type {
  CedarCompareOp,
  CedarContextKey,
  CedarEffect,
  CedarIrExpr,
  CedarIrPolicy,
  CedarValueRef,
  CompiledCedarPolicySet,
} from './types.ts';

const VALID_CONTEXT_KEYS: ReadonlySet<string> = new Set<CedarContextKey>([
  'manifest_sha256_verified',
  'schema_drift_detected',
  'prompt_injection_score',
  'step_count',
  'hitl_approval_valid',
  'hitl_approval_step_hash',
  'proposed_args_sha256',
  'delegated_scope_subset_of_requester',
  'tool_description_changed_mid_session',
]);

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'punct'
  | 'op'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function stripLineComments(src: string): string {
  return src.replace(/\/\/[^\r\n]*/g, '');
}

function tokenize(input: string): Token[] {
  const src = stripLineComments(input);
  const tokens: Token[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Two-character operators & scope separator
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if (two === '::') {
      tokens.push({ type: 'punct', value: '::', pos: i });
      i += 2;
      continue;
    }

    // Single-character operators/punctuation
    if (ch === '<' || ch === '>' || ch === '!') {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === '@' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === ',' || ch === ';' || ch === '.') {
      tokens.push({ type: 'punct', value: ch, pos: i });
      i += 1;
      continue;
    }

    // String literal
    if (ch === '"') {
      const start = i;
      i += 1;
      let str = '';
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          i += 1;
          str += src[i];
        } else {
          str += src[i];
        }
        i += 1;
      }
      if (src[i] !== '"') {
        throw new Error(`Unterminated string literal at offset ${start}`);
      }
      i += 1;
      tokens.push({ type: 'string', value: str, pos: start });
      continue;
    }

    // Number literal (supports optional leading minus)
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const start = i;
      i += 1;
      while (i < src.length && /[0-9]/.test(src[i]!)) {
        i += 1;
      }
      tokens.push({ type: 'number', value: src.slice(start, i), pos: start });
      continue;
    }

    // Identifier
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i]!)) {
        i += 1;
      }
      tokens.push({ type: 'ident', value: src.slice(start, i), pos: start });
      continue;
    }

    throw new Error(`Unexpected character '${ch}' in Cedar policy at offset ${i}`);
  }

  tokens.push({ type: 'eof', value: '', pos: src.length });
  return tokens;
}

class CedarParser {
  private readonly tokens: Token[];
  private idx = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.idx] ?? { type: 'eof', value: '', pos: -1 };
  }

  private next(): Token {
    const tok = this.peek();
    this.idx += 1;
    return tok;
  }

  private expect(type: TokenType, value?: string): Token {
    const tok = this.next();
    if (tok.type !== type || (value !== undefined && tok.value !== value)) {
      throw new Error(
        `Expected ${type}${value ? `('${value}')` : ''} but found ${tok.type}('${tok.value}') at offset ${tok.pos}`,
      );
    }
    return tok;
  }

  private match(type: TokenType, value?: string): boolean {
    const tok = this.peek();
    if (tok.type === type && (value === undefined || tok.value === value)) {
      this.idx += 1;
      return true;
    }
    return false;
  }

  parsePolicySet(): CompiledCedarPolicySet {
    const policies: CedarIrPolicy[] = [];
    while (this.peek().type !== 'eof') {
      policies.push(this.parsePolicy(policies.length));
    }
    return { version: 1, policies };
  }

  private parseEntityId(expectedType: string): string {
    this.expect('ident', expectedType);
    this.expect('punct', '::');
    return this.expect('string').value;
  }

  private parsePolicy(index: number): CedarIrPolicy {
    let id = `policy-${index}`;
    while (this.match('punct', '@')) {
      const name = this.expect('ident').value;
      this.expect('punct', '(');
      const val = this.expect('string').value;
      this.expect('punct', ')');
      if (name === 'id') {
        id = val;
      }
    }

    const effectTok = this.expect('ident');
    if (effectTok.value !== 'permit' && effectTok.value !== 'forbid') {
      throw new Error(`Expected 'permit' or 'forbid', got '${effectTok.value}'`);
    }
    const effect: CedarEffect = effectTok.value;

    this.expect('punct', '(');
    // principal [in AgentRole::"..."]
    this.expect('ident', 'principal');
    let principalRole: string | null = null;
    if (this.match('ident', 'in')) {
      principalRole = this.parseEntityId('AgentRole');
    }
    this.expect('punct', ',');

    // action == Action::"..."
    this.expect('ident', 'action');
    this.expect('op', '==');
    const action = this.parseEntityId('Action');
    this.expect('punct', ',');

    // resource [in ToolGroup::"..."]
    this.expect('ident', 'resource');
    let resourceGroup: string | null = null;
    if (this.match('ident', 'in')) {
      resourceGroup = this.parseEntityId('ToolGroup');
    }
    this.expect('punct', ')');

    let whenExpr: CedarIrExpr | null = null;
    let unlessExpr: CedarIrExpr | null = null;

    while (this.peek().type === 'ident' && (this.peek().value === 'when' || this.peek().value === 'unless')) {
      const kw = this.next().value;
      this.expect('punct', '{');
      const expr = this.parseOr();
      this.expect('punct', '}');
      if (kw === 'when') {
        whenExpr = whenExpr ? { kind: 'and', left: whenExpr, right: expr } : expr;
      } else {
        unlessExpr = unlessExpr ? { kind: 'and', left: unlessExpr, right: expr } : expr;
      }
    }

    this.expect('punct', ';');

    return {
      id,
      effect,
      principalRole,
      action,
      resourceGroup,
      when: whenExpr,
      unless: unlessExpr,
    };
  }

  private parseOr(): CedarIrExpr {
    let left = this.parseAnd();
    while (this.match('op', '||')) {
      const right = this.parseAnd();
      left = { kind: 'or', left, right };
    }
    return left;
  }

  private parseAnd(): CedarIrExpr {
    let left = this.parseUnary();
    while (this.match('op', '&&')) {
      const right = this.parseUnary();
      left = { kind: 'and', left, right };
    }
    return left;
  }

  private parseUnary(): CedarIrExpr {
    if (this.match('op', '!')) {
      return { kind: 'not', operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): CedarIrExpr {
    if (this.match('punct', '(')) {
      const inner = this.parseOr();
      this.expect('punct', ')');
      return inner;
    }

    const tok = this.peek();
    if (tok.type === 'ident' && tok.value === 'resource') {
      this.next();
      this.expect('ident', 'in');
      const group = this.parseEntityId('ToolGroup');
      return { kind: 'resource_in_group', group };
    }

    if (tok.type === 'ident' && tok.value === 'principal') {
      this.next();
      this.expect('ident', 'in');
      const role = this.parseEntityId('AgentRole');
      return { kind: 'principal_in_role', role };
    }

    const left = this.parseValueRef();
    const opTok = this.expect('op');
    if (
      opTok.value !== '==' &&
      opTok.value !== '!=' &&
      opTok.value !== '<' &&
      opTok.value !== '<=' &&
      opTok.value !== '>' &&
      opTok.value !== '>='
    ) {
      throw new Error(`Unsupported comparison operator '${opTok.value}' at offset ${opTok.pos}`);
    }
    const right = this.parseValueRef();
    return {
      kind: 'compare',
      op: opTok.value as CedarCompareOp,
      left,
      right,
    };
  }

  private parseValueRef(): CedarValueRef {
    const tok = this.next();
    if (tok.type === 'string') {
      return { kind: 'string', value: tok.value };
    }
    if (tok.type === 'number') {
      return { kind: 'number', value: Number(tok.value) };
    }
    if (tok.type === 'ident' && tok.value === 'true') {
      return { kind: 'bool', value: true };
    }
    if (tok.type === 'ident' && tok.value === 'false') {
      return { kind: 'bool', value: false };
    }
    if (tok.type === 'ident' && tok.value === 'context') {
      this.expect('punct', '.');
      const keyTok = this.expect('ident');
      if (!VALID_CONTEXT_KEYS.has(keyTok.value)) {
        throw new Error(`Unknown Cedar context attribute '${keyTok.value}'`);
      }
      return { kind: 'context', key: keyTok.value as CedarContextKey };
    }
    throw new Error(`Unexpected value token ${tok.type}('${tok.value}') at offset ${tok.pos}`);
  }
}

/**
 * Compiles a Cedar policy set string into a flat, zero-WASM Edge IR structure.
 */
export function compilePolicySetToIr(policyText: string): CompiledCedarPolicySet {
  const tokens = tokenize(policyText);
  return new CedarParser(tokens).parsePolicySet();
}

function resolveValue(ref: CedarValueRef, context: Ctx): boolean | number | string {
  if (ref.kind === 'context') {
    return context[ref.key];
  }
  return ref.value;
}

function evalExpr(expr: CedarIrExpr, request: CedarAuthRequest): boolean {
  switch (expr.kind) {
    case 'and':
      return evalExpr(expr.left, request) && evalExpr(expr.right, request);
    case 'or':
      return evalExpr(expr.left, request) || evalExpr(expr.right, request);
    case 'not':
      return !evalExpr(expr.operand, request);
    case 'principal_in_role':
      return request.principalRoles.includes(expr.role);
    case 'resource_in_group':
      return (request.resourceGroups as readonly string[]).includes(expr.group);
    case 'compare': {
      const l = resolveValue(expr.left, request.context);
      const r = resolveValue(expr.right, request.context);
      switch (expr.op) {
        case '==':
          return l === r;
        case '!=':
          return l !== r;
        case '<':
          return typeof l === 'number' && typeof r === 'number' && l < r;
        case '<=':
          return typeof l === 'number' && typeof r === 'number' && l <= r;
        case '>':
          return typeof l === 'number' && typeof r === 'number' && l > r;
        case '>=':
          return typeof l === 'number' && typeof r === 'number' && l >= r;
      }
    }
  }
}

function policyMatches(policy: CedarIrPolicy, request: CedarAuthRequest): boolean {
  if (policy.action !== request.action) {
    return false;
  }
  if (policy.principalRole !== null && !request.principalRoles.includes(policy.principalRole)) {
    return false;
  }
  if (
    policy.resourceGroup !== null &&
    !(request.resourceGroups as readonly string[]).includes(policy.resourceGroup)
  ) {
    return false;
  }
  if (policy.when !== null && !evalExpr(policy.when, request)) {
    return false;
  }
  if (policy.unless !== null && evalExpr(policy.unless, request)) {
    return false;
  }
  return true;
}

/**
 * Evaluates a compiled Cedar-IR policy set with zero WASM and minimal allocation.
 * Matches Cedar fail-closed semantics: any matching forbid overrides any permit;
 * default decision is forbid when no permit matches.
 */
export function evaluateCedarIr(
  policySet: CompiledCedarPolicySet,
  request: CedarAuthRequest,
): CedarDecision {
  const forbidReasons: string[] = [];
  const permitReasons: string[] = [];

  for (let i = 0; i < policySet.policies.length; i += 1) {
    const policy = policySet.policies[i]!;
    if (!policyMatches(policy, request)) {
      continue;
    }
    if (policy.effect === 'forbid') {
      forbidReasons.push(policy.id);
    } else {
      permitReasons.push(policy.id);
    }
  }

  if (forbidReasons.length > 0) {
    if (forbidReasons.length > 1) {
      forbidReasons.sort();
    }
    return {
      decision: 'forbid',
      reasonPolicyIds: forbidReasons,
      hitlRequired: forbidReasons.includes('forbid-mutating-tools-without-signed-hitl'),
    };
  }

  if (permitReasons.length > 0) {
    if (permitReasons.length > 1) {
      permitReasons.sort();
    }
    return {
      decision: 'permit',
      reasonPolicyIds: permitReasons,
      hitlRequired: false,
    };
  }

  return {
    decision: 'forbid',
    reasonPolicyIds: [],
    hitlRequired: false,
  };
}

export type { CedarContext };
