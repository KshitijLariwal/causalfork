import type { CedarAuthRequest } from '@causalfork/causal-core';
import type { TraceSessionDO } from './do/TraceSessionDO.ts';

export interface CounterfactualWorkflowParams {
  sessionId: string;
  branchId: string;
  forkStepIdx: number;
  intervention: string;
  cedarRequest: CedarAuthRequest;
}

export interface Env {
  META_DB: D1Database;
  FAILURE_INDEX: VectorizeIndex;
  AI: Ai;
  TRACE_SESSION: DurableObjectNamespace<TraceSessionDO>;
  COUNTERFACTUAL_WORKFLOW: Workflow<CounterfactualWorkflowParams>;
  APP_ENV: string;
  HELIUM_DAILY_RESERVE_CAP: string;
  DECISION_MODEL_PRIMARY: string;
  DECISION_MODEL_FALLBACK: string;
  WEBHOOK_HMAC_SECRET: string;
  // Encrypted runtime secrets (set via .dev.vars locally or `wrangler secret put` in prod;
  // NEVER duplicated in wrangler.jsonc vars).
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GROQ_API_KEY?: string;
}
