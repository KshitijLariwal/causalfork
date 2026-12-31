import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  averageTaskMetric,
  bootstrapCi95,
  buildAeScm,
  computeDtmcSuspicion,
  computeEce,
  determineEpistemicVerdict,
  extractModCueTriplesDeterministic,
  formatA2PAnchor,
  formatModCueSummary,
  LlmModCueResponseSchema,
  ModCueTripleSchema,
  naivePassPowerK,
  parseStrictJson,
  passAtK,
  passPowerK,
  rankTriageSteps,
  VERIPHY_MIN_CONFIDENCE,
  type AeScmStepInput,
} from '@causalfork/causal-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const TRACES_DIR = path.join(REPO_ROOT, 'data/traces');

describe('canonicalizer (A2P + deterministic ModCue triples)', () => {
  it('formats A2P anchors, extracts typed triples, and stays within token budget', () => {
    const steps = [
      { stepIdx: 0, agentId: 'Planner', kind: 'message' as const, content: 'Start task to query sales_db.' },
      { stepIdx: 1, agentId: 'SQLWorker', kind: 'tool_call' as const, toolName: 'sql_query', content: 'SELECT * FROM orders_v1', schemaDriftStatus: 'drift_breaking' as const },
      { stepIdx: 2, agentId: 'SQLWorker', kind: 'error' as const, toolName: 'sql_query', content: 'KeyError: column user_id not found' },
      { stepIdx: 3, agentId: 'Verifier', kind: 'message' as const, content: 'Verification failed due to empty result.' },
    ];

    expect(formatA2PAnchor(0, 'Planner', 'Start task')).toBe('Step 0 - Planner: Start task');

    const triples = extractModCueTriplesDeterministic(steps);
    expect(triples.length).toBe(4);
    for (const t of triples) {
      expect(() => ModCueTripleSchema.parse(t)).not.toThrow();
    }
    expect(triples[1]!.action).toBe('call:sql_query');
    expect(triples[1]!.state).toBe('schema_drift_breaking');
    expect(triples[2]!.state).toBe('error');

    const summary = formatModCueSummary(triples, 220);
    expect(summary).toContain('Step 0 - Planner:');
    expect(summary.length).toBeLessThanOrEqual(300);

    const llmJson = JSON.stringify({ triples: [triples[0]] });
    const parsed = parseStrictJson(`\`\`\`json\n${llmJson}\n\`\`\``, LlmModCueResponseSchema);
    expect(parsed.triples).toHaveLength(1);
  });
});

describe('AE-SCM 4 edge classes and causal reach C_impact(t)', () => {
  it('creates data_lineage, schema_cascade, delegation, and semantic_webgpu edges', () => {
    const steps: AeScmStepInput[] = [
      { stepIdx: 0, agentId: 'Planner', kind: 'message', content: 'Inspect artifact_104 for outage' },
      {
        stepIdx: 1,
        agentId: 'SQLWorker',
        kind: 'tool_call',
        toolName: 'run_sql',
        content: 'Query artifact_104 schema',
        expectedArgsSchema: { type: 'object', required: ['sql'], properties: { sql: { type: 'string' } } },
        toolArgs: { query: 'SELECT 1' }, // missing required `sql` -> drift_breaking
      },
      { stepIdx: 2, agentId: 'Analyst', kind: 'message', content: 'Downstream summary of artifact_104' },
      { stepIdx: 3, agentId: 'Verifier', kind: 'message', content: 'Unrelated tangent topic far from goal' },
    ];

    // 4x4 row-major cosine similarity matrix:
    // High sim between step 0 & step 2 (0.85) -> semantic_webgpu
    // Sharp drop from step 0 vs step 2 (0.85) to step 0 vs step 3 (0.10) -> goal drift
    const cos = new Float32Array([
      1.0, 0.7, 0.85, 0.1,
      0.7, 1.0, 0.6, 0.15,
      0.85, 0.6, 1.0, 0.12,
      0.1, 0.15, 0.12, 1.0,
    ]);

    const scm = buildAeScm(steps, { cosineMatrix: cos, cosineThreshold: 0.75, goalDriftThreshold: 0.35 });
    const types = new Set(scm.edges.map((e) => e.type));

    expect(types.has('data_lineage')).toBe(true);
    expect(types.has('schema_cascade')).toBe(true);
    expect(types.has('delegation')).toBe(true);
    expect(types.has('semantic_webgpu')).toBe(true);

    expect(scm.causalImpact).toHaveLength(4);
    for (const c of scm.causalImpact) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    expect(scm.causalImpact[0]!).toBeGreaterThan(scm.causalImpact[3]!);
  });
});

describe('DTMC suspiciousness & TRIAGE ranking with VeriPhy epistemic discipline', () => {
  it('scores anomalous states higher and enforces unknown verdict below 0.65 confidence or missing receipts', () => {
    const triples = extractModCueTriplesDeterministic([
      { stepIdx: 0, agentId: 'Planner', kind: 'message', content: 'Plan initialized and succeeded.' },
      { stepIdx: 1, agentId: 'Worker', kind: 'tool_call', toolName: 'query', content: 'Schema broke', schemaDriftStatus: 'drift_breaking' },
      { stepIdx: 2, agentId: 'Worker', kind: 'error', toolName: 'query', content: 'Exception: invalid column' },
      { stepIdx: 3, agentId: 'Worker', kind: 'message', content: 'Retry again' },
      { stepIdx: 4, agentId: 'Worker', kind: 'message', content: 'Retry again' },
    ]);

    const dtmc = computeDtmcSuspicion(triples);
    expect(dtmc.scores).toHaveLength(5);
    expect(dtmc.scoreByStepIdx[1]!).toBeGreaterThanOrEqual(0.9);
    expect(dtmc.scoreByStepIdx[2]!).toBeGreaterThanOrEqual(0.78);
    expect(dtmc.scoreByStepIdx[1]!).toBeGreaterThan(dtmc.scoreByStepIdx[0]!);

    expect(determineEpistemicVerdict(0.9, VERIPHY_MIN_CONFIDENCE - 0.01, true)).toBe('unknown');
    expect(determineEpistemicVerdict(0.9, 0.92, false)).toBe('unknown');
    expect(determineEpistemicVerdict(0.9, 0.92, true)).toBe('supported');
    expect(determineEpistemicVerdict(0.1, 0.92, true)).toBe('contradicted');

    const ranked = rankTriageSteps([
      { stepIdx: 0, agentId: 'Planner', suspicionProb: 0.2, causalImpact: 1.0, confidence: 0.9, hasRequiredReceipts: true },
      { stepIdx: 1, agentId: 'Worker', suspicionProb: 0.9, causalImpact: 0.8, confidence: 0.85, hasRequiredReceipts: true },
      { stepIdx: 2, agentId: 'Worker', suspicionProb: 0.85, causalImpact: 0.3, confidence: 0.52, hasRequiredReceipts: true },
      { stepIdx: 3, agentId: 'Verifier', suspicionProb: 0.95, causalImpact: 0.5, counterfactualUplift: 1.4, confidence: 0.8, hasRequiredReceipts: false },
    ]);

    expect(ranked[0]!.stepIdx).toBe(3); // boosted by counterfactualUplift = 1.4
    expect(ranked[0]!.epistemic_verdict).toBe('unknown'); // missing receipts
    expect(ranked[1]!.stepIdx).toBe(1);
    expect(ranked[1]!.epistemic_verdict).toBe('supported');
    expect(ranked[2]!.stepIdx).toBe(2);
    expect(ranked[2]!.epistemic_verdict).toBe('unknown'); // confidence < 0.65
  });
});

describe('exact unbiased metrics (pass@k, pass^k, ECE, bootstrap CI)', () => {
  it('matches exact hypergeometric values for n=5, c=3, k=3', () => {
    expect(passAtK(5, 3, 3)).toBeCloseTo(1.0, 12);
    expect(naivePassPowerK(5, 3, 3)).toBeCloseTo(0.216, 12);
    expect(passPowerK(5, 3, 3)).toBeCloseTo(0.1, 12);

    const avg = averageTaskMetric(
      [
        { n: 5, c: 3 },
        { n: 5, c: 5 },
      ],
      (t) => passPowerK(t.n, t.c, 3),
    );
    expect(avg).toBeCloseTo((0.1 + 1.0) / 2, 12);

    const perfectEce = computeEce([
      { probability: 1.0, label: 1 },
      { probability: 0.0, label: 0 },
    ]);
    expect(perfectEce).toBeCloseTo(0, 12);

    const ci = bootstrapCi95([0.2, 0.4, 0.6, 0.8, 1.0], 500, 123);
    expect(ci.mean).toBeCloseTo(0.6, 12);
    expect(ci.low).toBeLessThanOrEqual(ci.mean);
    expect(ci.high).toBeGreaterThanOrEqual(ci.mean);
  });
});

describe('bundled Who&When and TRAIL-style trace shards', () => {
  it('validates catalog.json and featured demo trace whowhen-demo-01', () => {
    const catalogRaw = JSON.parse(
      fs.readFileSync(path.join(TRACES_DIR, 'catalog.json'), 'utf8'),
    ) as Array<{
      id: string;
      dataset: string;
      title: string;
      step_count: number;
      ground_truth_agent: string;
      ground_truth_step: number;
      shard_file: string;
      featured_demo: boolean;
      source_provenance: string;
    }>;

    const agCount = catalogRaw.filter((c) => c.dataset === 'whowhen_ag' && !c.featured_demo).length;
    const hcCount = catalogRaw.filter((c) => c.dataset === 'whowhen_hc').length;
    const trailCount = catalogRaw.filter((c) => c.dataset === 'trail_curated').length;

    expect(agCount).toBe(126);
    expect(hcCount).toBe(58);
    expect(trailCount).toBe(20);

    const demoMeta = catalogRaw.find((c) => c.id === 'whowhen-demo-01');
    expect(demoMeta?.featured_demo).toBe(true);
    expect(demoMeta?.shard_file).toBe('whowhen-featured.json');

    const featured = JSON.parse(
      fs.readFileSync(path.join(TRACES_DIR, 'whowhen-featured.json'), 'utf8'),
    ) as Array<{
      id: string;
      dataset: string;
      steps: Array<{ stepIdx: number; agentId: string; kind: string; content: string }>;
      ground_truth_step: number;
    }>;
    expect(featured).toHaveLength(20);
    const demo = featured.find((t) => t.id === 'whowhen-demo-01');
    expect(demo).toBeDefined();
    expect(demo!.steps.length).toBeGreaterThanOrEqual(4);
    expect(new Set(demo!.steps.map((s) => s.agentId)).size).toBeGreaterThanOrEqual(2);
    expect(demo!.ground_truth_step).toBeGreaterThanOrEqual(0);
    expect(demo!.ground_truth_step).toBeLessThan(demo!.steps.length);

    // Ensure curated TRAIL traces are honestly labeled (never mislabeled as upstream downloads)
    const trailEntries = catalogRaw.filter((c) => c.dataset === 'trail_curated');
    for (const entry of trailEntries) {
      expect(entry.source_provenance).toContain('curated_synthetic_trail_style');
    }
  });
});
