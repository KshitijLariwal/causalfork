import { z } from 'zod';
import type { TraceStep } from './schemas.ts';

export const ModCueTripleSchema = z
  .object({
    stepIdx: z.number().int().nonnegative(),
    agent: z.string().min(1),
    action: z.string().min(1),
    state: z.string().min(1),
    toolName: z.string().min(1).optional(),
    summary: z.string().min(1),
  })
  .strict();
export type ModCueTriple = z.infer<typeof ModCueTripleSchema>;

export const LlmModCueResponseSchema = z
  .object({
    triples: z.array(ModCueTripleSchema).min(1),
    traceSummary: z.string().min(1).optional(),
  })
  .strict();
export type LlmModCueResponse = z.infer<typeof LlmModCueResponseSchema>;

export type CanonicalStepLike = Pick<
  TraceStep,
  'stepIdx' | 'agentId' | 'kind' | 'content'
> & {
  toolName?: string;
  schemaDriftStatus?: 'ok' | 'drift_breaking' | 'drift_extra_keys' | 'unknown';
};

const ERROR_PATTERN =
  /\b(error|exception|traceback|failed|failure|timeout|timed out|invalid|not found|401|403|404|429|500|503|syntaxerror|typeerror|keyerror|valueerror|permission denied|refused|blocked)\b/i;
const EMPTY_PATTERN = /\b(empty result|no results found|0 results|returned none|null response)\b/i;
const RETRY_PATTERN = /\b(retry|retrying|try again|repeat|once more|second attempt)\b/i;
const SUCCESS_PATTERN = /\b(success|succeeded|completed|verified|passed|resolved|found answer|final answer)\b/i;

function compactSnippet(text: string, maxLen = 110): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3)}...`;
}

/**
 * Formats a trace step with A2P contextual anchoring so downstream
 * decision/causal scorers retain speaker and temporal identity.
 */
export function formatA2PAnchor(
  stepIdx: number,
  agentName: string,
  content: string,
  maxChars = 240,
): string {
  return `Step ${stepIdx} - ${agentName}: ${compactSnippet(content, maxChars)}`;
}

function classifyAction(step: CanonicalStepLike): string {
  if (step.toolName) {
    return `call:${step.toolName}`;
  }
  switch (step.kind) {
    case 'tool_call':
      return 'tool_call';
    case 'tool_result':
      return 'tool_result';
    case 'error':
      return 'error_emit';
    case 'thought':
      return 'reason';
    case 'message':
      return 'respond';
  }
}

function classifyState(step: CanonicalStepLike): string {
  if (step.schemaDriftStatus === 'drift_breaking') return 'schema_drift_breaking';
  if (step.schemaDriftStatus === 'drift_extra_keys') return 'schema_drift_extra';
  if (step.kind === 'error') return 'error';
  if (ERROR_PATTERN.test(step.content)) return 'error';
  if (EMPTY_PATTERN.test(step.content)) return 'empty';
  if (RETRY_PATTERN.test(step.content)) return 'retry';
  if (SUCCESS_PATTERN.test(step.content)) return 'ok';
  return 'neutral';
}

/**
 * Deterministic zero-LLM ModCue triple extractor producing typed
 * <agent, action, state> triples for AE-SCM, DTMC, and compressed
 * gemini-decision-2 inputs.
 */
export function extractModCueTriplesDeterministic(
  steps: readonly CanonicalStepLike[],
): ModCueTriple[] {
  return steps.map((step) => {
    const action = classifyAction(step);
    const state = classifyState(step);
    const summary = compactSnippet(step.content, 96);
    const triple: ModCueTriple = {
      stepIdx: step.stepIdx,
      agent: step.agentId,
      action,
      state,
      ...(step.toolName ? { toolName: step.toolName } : {}),
      summary: summary || `${action} -> ${state}`,
    };
    return triple;
  });
}

/**
 * Renders ModCue triples into a compact, token-budgeted A2P-anchored text block
 * safe for gemini-decision-2's 50K TPM cap.
 */
export function formatModCueSummary(
  triples: readonly ModCueTriple[],
  maxChars = 4000,
): string {
  const lines: string[] = [];
  let used = 0;

  for (const t of triples) {
    const line = `Step ${t.stepIdx} - ${t.agent}: <${t.agent}, ${t.action}, ${t.state}> | ${t.summary}`;
    if (used + line.length + 1 > maxChars) {
      lines.push(`... [${triples.length - lines.length} step(s) truncated for token budget]`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }

  return lines.join('\n');
}
