import type { SchemaDriftStatus, TraceStep } from './schemas.ts';
import { detectSchemaDrift } from './utils.ts';

export type AeScmEdgeType =
  | 'data_lineage'
  | 'schema_cascade'
  | 'delegation'
  | 'semantic_webgpu';

export interface AeScmEdge {
  sourceStepIdx: number;
  targetStepIdx: number;
  type: AeScmEdgeType;
  weight: number;
  reason: string;
}

export interface AeScmResult {
  nodeCount: number;
  edges: AeScmEdge[];
  /** Normalized downstream causal reach C_impact(t) in [0, 1], indexed by position in `steps`. */
  causalImpact: number[];
  /** Step index to normalized impact map. */
  impactByStepIdx: Record<number, number>;
}

export type AeScmStepInput = Pick<
  TraceStep,
  'stepIdx' | 'agentId' | 'kind' | 'content'
> & {
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  expectedArgsSchema?: Record<string, unknown>;
  schemaDriftStatus?: SchemaDriftStatus;
};

export interface AeScmOptions {
  /** Optional row-major N x N cosine-similarity matrix over steps. */
  cosineMatrix?: Float32Array;
  /** Threshold for non-adjacent semantic_webgpu similarity edges (default 0.72). */
  cosineThreshold?: number;
  /** Threshold below which similarity to Step 0 signals goal drift (default 0.35). */
  goalDriftThreshold?: number;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'have', 'will', 'your',
  'about', 'into', 'when', 'what', 'which', 'there', 'their', 'would', 'could',
  'should', 'after', 'before', 'step', 'agent', 'tool', 'result', 'error', 'true',
  'false', 'null', 'none', 'json', 'data', 'call', 'file', 'path', 'http', 'https',
]);

function extractLineageTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.match(/[A-Za-z_][A-Za-z0-9_.:/-]{3,40}/g) ?? [];
  for (const raw of matches) {
    const tok = raw.toLowerCase().replace(/[.:/,-]+$/, '');
    if (tok.length < 4 || STOP_WORDS.has(tok)) continue;
    // Favor identifiers, filenames, snake_case, kebab-case, IDs containing digits/underscores/slashes
    if (/[0-9_/.:-]/.test(tok) || tok.length >= 8) {
      tokens.add(tok);
    }
  }
  return tokens;
}

function getDriftStatus(step: AeScmStepInput): SchemaDriftStatus {
  if (step.schemaDriftStatus) return step.schemaDriftStatus;
  return detectSchemaDrift(step.expectedArgsSchema, step.toolArgs);
}

/**
 * Builds a VERDICT-style Action-Effect Structural Causal Model (AE-SCM) DAG
 * with 4 typed edge classes and computes normalized downstream causal reach C_impact(t).
 */
export function buildAeScm(
  steps: readonly AeScmStepInput[],
  options: AeScmOptions = {},
): AeScmResult {
  const n = steps.length;
  if (n === 0) {
    return { nodeCount: 0, edges: [], causalImpact: [], impactByStepIdx: {} };
  }

  const cosineThreshold = options.cosineThreshold ?? 0.72;
  const goalDriftThreshold = options.goalDriftThreshold ?? 0.35;
  const hasCosine =
    options.cosineMatrix !== undefined && options.cosineMatrix.length >= n * n;
  const cos = options.cosineMatrix;

  const edges: AeScmEdge[] = [];
  const edgeKeys = new Set<string>();
  const lineageByPos: Set<string>[] = steps.map((s) =>
    extractLineageTokens(`${s.toolName ?? ''} ${s.content}`),
  );

  const addEdge = (
    srcPos: number,
    tgtPos: number,
    type: AeScmEdgeType,
    weight: number,
    reason: string,
  ) => {
    if (srcPos >= tgtPos || srcPos < 0 || tgtPos >= n) return;
    const key = `${srcPos}->${tgtPos}:${type}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      sourceStepIdx: steps[srcPos]!.stepIdx,
      targetStepIdx: steps[tgtPos]!.stepIdx,
      type,
      weight: Math.min(1, Math.max(0.05, weight)),
      reason,
    });
  };

  // Track most recent step index with breaking/extra schema drift for cascade edges.
  let lastDriftPos: number | null = null;
  let lastDriftKind: SchemaDriftStatus = 'ok';

  for (let i = 0; i < n; i += 1) {
    const curr = steps[i]!;
    const drift = getDriftStatus(curr);

    // 1. Delegation edges: explicit speaker transitions
    if (i > 0 && steps[i - 1]!.agentId !== curr.agentId) {
      addEdge(
        i - 1,
        i,
        'delegation',
        0.75,
        `handoff:${steps[i - 1]!.agentId}->${curr.agentId}`,
      );
    }

    // 2. Schema cascade edges: propagate downstream from drift steps
    if (lastDriftPos !== null && i > lastDriftPos) {
      const cascadeWeight = lastDriftKind === 'drift_breaking' ? 0.95 : 0.6;
      addEdge(
        lastDriftPos,
        i,
        'schema_cascade',
        cascadeWeight,
        `downstream_of_${lastDriftKind}`,
      );
    }
    if (drift === 'drift_breaking' || drift === 'drift_extra_keys') {
      lastDriftPos = i;
      lastDriftKind = drift;
    }

    // 3. Data lineage edges: artifact/identifier reuse across steps
    const srcTokens = lineageByPos[i]!;
    if (srcTokens.size > 0) {
      for (let j = i + 1; j < Math.min(n, i + 12); j += 1) {
        const tgtTokens = lineageByPos[j]!;
        let shared = 0;
        let sample = '';
        for (const tok of srcTokens) {
          if (tgtTokens.has(tok)) {
            shared += 1;
            if (!sample) sample = tok;
          }
        }
        if (shared >= 1) {
          const weight = Math.min(1, 0.45 + 0.15 * shared);
          addEdge(i, j, 'data_lineage', weight, `shared_token:${sample}`);
        }
      }
    }

    // 4. Semantic WebGPU edges: non-adjacent high cosine similarity or sharp goal drift
    if (hasCosine && cos) {
      for (let j = i + 2; j < n; j += 1) {
        const sim = cos[i * n + j] ?? 0;
        if (sim >= cosineThreshold) {
          addEdge(
            i,
            j,
            'semantic_webgpu',
            sim,
            `cosine_sim:${sim.toFixed(2)}`,
          );
        }
      }
      if (i === 0) {
        for (let j = 2; j < n; j += 1) {
          const prevGoalSim = cos[j - 1] ?? 1;
          const currGoalSim = cos[j] ?? 1;
          if (currGoalSim < goalDriftThreshold && prevGoalSim - currGoalSim >= 0.2) {
            addEdge(
              j - 1,
              j,
              'semantic_webgpu',
              Math.min(1, 1 - currGoalSim),
              `goal_drift:${prevGoalSim.toFixed(2)}->${currGoalSim.toFixed(2)}`,
            );
          }
        }
      }
    }
  }

  // Build adjacency list by position for weighted DAG reachability
  const idxToPos = new Map<number, number>();
  for (let i = 0; i < n; i += 1) {
    idxToPos.set(steps[i]!.stepIdx, i);
  }
  const adj: Array<Array<{ to: number; weight: number }>> = Array.from(
    { length: n },
    () => [],
  );
  for (const e of edges) {
    const u = idxToPos.get(e.sourceStepIdx);
    const v = idxToPos.get(e.targetStepIdx);
    if (u !== undefined && v !== undefined && u < v) {
      adj[u]!.push({ to: v, weight: e.weight });
    }
  }

  // Compute C_impact(t): max-path-discounted weighted downstream reach normalized to [0, 1]
  const rawReach = new Array<number>(n).fill(0);
  const maxPossible = Math.max(1, n - 1);

  for (let start = 0; start < n; start += 1) {
    const bestStrength = new Array<number>(n).fill(0);
    bestStrength[start] = 1;

    for (let u = start; u < n; u += 1) {
      const currStrength = bestStrength[u]!;
      if (currStrength === 0) continue;
      for (const edge of adj[u]!) {
        const propagated = currStrength * edge.weight;
        if (propagated > bestStrength[edge.to]!) {
          bestStrength[edge.to] = propagated;
        }
      }
    }

    let sum = 0;
    for (let v = start + 1; v < n; v += 1) {
      sum += bestStrength[v]!;
    }
    rawReach[start] = sum / maxPossible;
  }

  const maxReach = Math.max(...rawReach, 0);
  const causalImpact = rawReach.map((val) =>
    maxReach > 0 ? Math.min(1, Number((val / maxReach).toFixed(6))) : 0,
  );

  const impactByStepIdx: Record<number, number> = {};
  for (let i = 0; i < n; i += 1) {
    impactByStepIdx[steps[i]!.stepIdx] = causalImpact[i]!;
  }

  return {
    nodeCount: n,
    edges,
    causalImpact,
    impactByStepIdx,
  };
}
