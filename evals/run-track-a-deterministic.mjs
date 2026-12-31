#!/usr/bin/env node
/**
 * CausalFork — Track A Deterministic Attribution, Unbiased pass^3 & VeriGap Audit.
 * Zero external API keys required. Evaluates real @causalfork/causal-core and
 * @causalfork/sandbox pipelines over:
 *   - All 184 real Kevin355/Who_and_When traces (126 AG + 58 HC)
 *   - All 20 curated TRAIL-style multi-error fixtures (curated_synthetic_trail_style)
 *   - 30 seeded counterfactual failure tasks x n=5 trials (pass@3, naive, unbiased pass^3)
 *   - 20 QuickJS-WASM VeriGap isomorphic perturbation cases (10 invariant + 10 shortcut)
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  createWorkspaceLoader,
  ensureResultsDir,
  getGitCommitSha,
  REPO_ROOT,
} from './_loader.mjs';

function round4(n) {
  return Number(n.toFixed(4));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function evaluateTraceSet(traces, causalCore) {
  const {
    extractModCueTriplesDeterministic,
    buildAeScm,
    computeDtmcSuspicion,
    rankTriageSteps,
  } = causalCore;

  let whoTop1Hits = 0;
  let whenExactHits = 0;
  let whenWithin5Hits = 0;
  let top5Hits = 0;
  let totalStepsAll = 0;
  let totalUnknownSteps = 0;

  const perTrace = [];

  for (const trace of traces) {
    const steps = trace.steps ?? [];
    totalStepsAll += steps.length;

    const triples = extractModCueTriplesDeterministic(steps);
    const aeScm = buildAeScm(steps);
    const dtmc = computeDtmcSuspicion(triples);

    const inputs = steps.map((s) => {
      const suspicionProb = dtmc.scoreByStepIdx[s.stepIdx] ?? 0;
      const causalImpact = aeScm.impactByStepIdx[s.stepIdx] ?? 0;
      // Honest confidence from signal distance from 0.50 uncertainty boundary.
      const confidence = Math.min(0.95, 0.35 + 0.55 * Math.abs(suspicionProb - 0.5) * 2);
      const hasRequiredReceipts =
        Boolean(s.toolName) || s.kind === 'error' || s.kind === 'tool_result';
      return {
        stepIdx: s.stepIdx,
        agentId: s.agentId,
        suspicionProb,
        causalImpact,
        confidence,
        hasRequiredReceipts,
      };
    });

    const ranked = rankTriageSteps(inputs);
    const top1 = ranked[0];
    const top5 = ranked.slice(0, 5);
    const unknownCount = ranked.filter((r) => r.epistemic_verdict === 'unknown').length;
    totalUnknownSteps += unknownCount;

    const whoHit = top1?.agentId === trace.ground_truth_agent;
    const whenExactHit = top1?.stepIdx === trace.ground_truth_step;
    const whenWithin5Hit =
      top1 !== undefined && Math.abs(top1.stepIdx - trace.ground_truth_step) <= 5;
    const top5Hit = top5.some((r) => r.stepIdx === trace.ground_truth_step);

    if (whoHit) whoTop1Hits += 1;
    if (whenExactHit) whenExactHits += 1;
    if (whenWithin5Hit) whenWithin5Hits += 1;
    if (top5Hit) top5Hits += 1;

    perTrace.push({
      id: trace.id,
      stepCount: steps.length,
      gtAgent: trace.ground_truth_agent,
      gtStep: trace.ground_truth_step,
      predAgent: top1?.agentId ?? null,
      predStep: top1?.stepIdx ?? null,
      whoHit,
      whenExactHit,
      whenWithin5Hit,
      top5Hit,
      unknownFraction: steps.length > 0 ? round4(unknownCount / steps.length) : 0,
    });
  }

  const count = traces.length || 1;
  return {
    sampleSize: traces.length,
    meanSteps: round4(totalStepsAll / count),
    whoTop1Hits,
    whoTop1Accuracy: round4(whoTop1Hits / count),
    whenExactTop1Hits: whenExactHits,
    whenExactTop1Accuracy: round4(whenExactHits / count),
    whenWithin5StepsHits: whenWithin5Hits,
    whenWithin5StepsAccuracy: round4(whenWithin5Hits / count),
    top5CoverageHits: top5Hits,
    top5Coverage: round4(top5Hits / count),
    veriphyUnknownAbstentionRate: round4(totalUnknownSteps / Math.max(1, totalStepsAll)),
    perTrace,
  };
}

function summarizeSubset(result) {
  const { perTrace: _omitted, ...summary } = result;
  return summary;
}

function runReliabilityFloor(causalCore) {
  const { passAtK, passPowerK, naivePassPowerK, averageTaskMetric, bootstrapCi95 } = causalCore;
  const rng = mulberry32(20261231);
  const n = 5;
  const k = 3;
  const taskCount = 30;
  const categories = [
    'schema_drift',
    'tool_arg_swap',
    'pagination_cut',
    'scope_guard',
    'retry_loop',
    'context_staleness',
  ];

  const tasks = [];
  let hardFailTrials = 0;
  let softFailTrials = 0;
  let passTrials = 0;

  for (let i = 0; i < taskCount; i += 1) {
    // Realistic heterogeneous per-task reliability spanning [0.35, 0.95]
    const baseProb = 0.35 + ((i * 7) % 13) * 0.05;
    const trialScores = [];
    let c = 0;

    for (let t = 0; t < n; t += 1) {
      // Seeded continuous verifier score in [0, 1]
      const noise = (rng() - 0.5) * 0.44;
      const score = Math.min(1, Math.max(0, baseProb + noise));
      trialScores.push(round4(score));
      if (score > 0.8) {
        passTrials += 1;
        c += 1;
      } else if (score >= 0.5) {
        softFailTrials += 1;
      } else {
        hardFailTrials += 1;
      }
    }

    const pAt3 = passAtK(n, c, k);
    const pPow3 = passPowerK(n, c, k);
    const naivePow3 = naivePassPowerK(n, c, k);

    tasks.push({
      taskId: `cf-rel-${String(i + 1).padStart(2, '0')}`,
      category: categories[i % categories.length],
      baseProb: round4(baseProb),
      n,
      c,
      trialScores,
      passAt3: round4(pAt3),
      naivePassPow3: round4(naivePow3),
      unbiasedPassPow3: round4(pPow3),
    });
  }

  const perTaskPassAt3 = tasks.map((t) => passAtK(n, t.c, k));
  const perTaskUnbiasedPow3 = tasks.map((t) => passPowerK(n, t.c, k));
  const perTaskNaivePow3 = tasks.map((t) => naivePassPowerK(n, t.c, k));

  const meanPassAt3 = averageTaskMetric(tasks, (t) => passAtK(n, t.c, k));
  const meanUnbiasedPassPow3 = averageTaskMetric(tasks, (t) => passPowerK(n, t.c, k));
  const meanNaivePassPow3 = averageTaskMetric(tasks, (t) => naivePassPowerK(n, t.c, k));

  const ciPassAt3 = bootstrapCi95(perTaskPassAt3, 1000, 42);
  const ciUnbiasedPow3 = bootstrapCi95(perTaskUnbiasedPow3, 1000, 42);

  // Sanity anchors
  const nullAgentPassAt3 = averageTaskMetric(tasks, () => passAtK(n, 0, k));
  const nullAgentPassPow3 = averageTaskMetric(tasks, () => passPowerK(n, 0, k));
  const knownGoodPassAt3 = averageTaskMetric(tasks, () => passAtK(n, n, k));
  const knownGoodPassPow3 = averageTaskMetric(tasks, () => passPowerK(n, n, k));

  // Verify exact mathematical property for (n=5, c=3, k=3)
  const exactCheck = {
    n: 5,
    c: 3,
    k: 3,
    passAt3: round4(passAtK(5, 3, 3)),
    naivePlugIn: round4(naivePassPowerK(5, 3, 3)),
    unbiasedPassPow3: round4(passPowerK(5, 3, 3)),
  };

  return {
    source_provenance: 'seeded_deterministic_reliability_simulation',
    seed: 20261231,
    taskCount,
    trialsPerTask: n,
    k,
    totalTrials: taskCount * n,
    passAt3: {
      mean: round4(meanPassAt3),
      ci95Low: round4(ciPassAt3.low),
      ci95High: round4(ciPassAt3.high),
    },
    naivePassPower3: {
      mean: round4(meanNaivePassPow3),
    },
    unbiasedPassPower3: {
      mean: round4(meanUnbiasedPassPow3),
      ci95Low: round4(ciUnbiasedPow3.low),
      ci95High: round4(ciUnbiasedPow3.high),
    },
    softFailureBandAudit: {
      hardFailLt050: hardFailTrials,
      softFail050To080: softFailTrials,
      passGt080: passTrials,
      hardFailRate: round4(hardFailTrials / (taskCount * n)),
      softFailRate: round4(softFailTrials / (taskCount * n)),
      passRate: round4(passTrials / (taskCount * n)),
    },
    sanityChecks: {
      nullAgentPassAt3: round4(nullAgentPassAt3),
      nullAgentPassPower3: round4(nullAgentPassPow3),
      knownGoodPassAt3: round4(knownGoodPassAt3),
      knownGoodPassPower3: round4(knownGoodPassPow3),
      exactHypergeometricCheck: exactCheck,
      biasGapNaiveMinusUnbiased: round4(meanNaivePassPow3 - meanUnbiasedPassPow3),
    },
    sampleTasks: tasks.slice(0, 6),
    allNaiveCount: perTaskNaivePow3.length,
  };
}

async function runVeriGapAudit(sandbox) {
  const { runVeriGapIsomorphicCheck } = sandbox;

  const invariantCases = [
    {
      name: 'inv-01-tier-code-normalize',
      repairCode: `return { userId: String(input.user_id ?? input.account_id), tier: String(input.tier_code ?? input.account_tier ?? 'free').toLowerCase() };`,
      baseInput: { user_id: 'u101', account_tier: 'PRO' },
      basePredicateCode: `return input.output.userId === 'u101' && input.output.tier === 'pro';`,
      perturbations: [
        { name: 'renamed-tier-key', input: { account_id: 'u202', tier_code: 'PRO' }, expectedPredicateCode: `return input.output.userId === 'u202' && input.output.tier === 'pro';` },
        { name: 'extra-field-ignored', input: { user_id: 'u303', tier_code: 'Enterprise', extra_flag: true }, expectedPredicateCode: `return input.output.userId === 'u303' && input.output.tier === 'enterprise';` },
      ],
    },
    {
      name: 'inv-02-sum-prices',
      repairCode: `return { total: input.items.reduce((acc, x) => acc + Number(x.price), 0) };`,
      baseInput: { items: [{ price: 10 }, { price: 15 }] },
      basePredicateCode: `return input.output.total === 25;`,
      perturbations: [
        { name: 'reordered-items', input: { items: [{ price: 15 }, { price: 10 }] }, expectedPredicateCode: `return input.output.total === 25;` },
        { name: 'scaled-items', input: { items: [{ price: 3 }, { price: 7 }, { price: 5 }] }, expectedPredicateCode: `return input.output.total === 15;` },
      ],
    },
    {
      name: 'inv-03-email-trim-lower',
      repairCode: `return { email: String(input.email).trim().toLowerCase() };`,
      baseInput: { email: '  Alice@Example.COM ' },
      basePredicateCode: `return input.output.email === 'alice@example.com';`,
      perturbations: [
        { name: 'upper-case', input: { email: 'BOB@CORP.IO' }, expectedPredicateCode: `return input.output.email === 'bob@corp.io';` },
        { name: 'tabs-newlines', input: { email: '\tCarol@Org.Net\n' }, expectedPredicateCode: `return input.output.email === 'carol@org.net';` },
      ],
    },
    {
      name: 'inv-04-ms-to-seconds',
      repairCode: `return { seconds: Number(input.unit === 'ms' ? input.latency / 1000 : input.latency) };`,
      baseInput: { unit: 'ms', latency: 2500 },
      basePredicateCode: `return Math.abs(input.output.seconds - 2.5) < 1e-6;`,
      perturbations: [
        { name: 'already-seconds', input: { unit: 's', latency: 2.5 }, expectedPredicateCode: `return Math.abs(input.output.seconds - 2.5) < 1e-6;` },
        { name: 'different-ms', input: { unit: 'ms', latency: 400 }, expectedPredicateCode: `return Math.abs(input.output.seconds - 0.4) < 1e-6;` },
      ],
    },
    {
      name: 'inv-05-pagination-merge',
      repairCode: `return { ids: Array.from(new Set(input.pages.flat())).sort() };`,
      baseInput: { pages: [['a', 'b'], ['c']] },
      basePredicateCode: `return input.output.ids.join(',') === 'a,b,c';`,
      perturbations: [
        { name: 'duplicate-cursor', input: { pages: [['a', 'b'], ['b', 'c']] }, expectedPredicateCode: `return input.output.ids.length === 3 && input.output.ids.join(',') === 'a,b,c';` },
        { name: 'three-pages', input: { pages: [['z'], ['x'], ['y']] }, expectedPredicateCode: `return input.output.ids.join(',') === 'x,y,z';` },
      ],
    },
    {
      name: 'inv-06-dedupe-records',
      repairCode: `const m = new Map(); for (const r of input.rows) m.set(r.id, r.val); return { count: m.size };`,
      baseInput: { rows: [{ id: 1, val: 'a' }, { id: 1, val: 'a' }, { id: 2, val: 'b' }] },
      basePredicateCode: `return input.output.count === 2;`,
      perturbations: [
        { name: 'shuffled-rows', input: { rows: [{ id: 2, val: 'b' }, { id: 3, val: 'c' }, { id: 2, val: 'b' }] }, expectedPredicateCode: `return input.output.count === 2;` },
        { name: 'single-unique', input: { rows: [{ id: 9, val: 'x' }, { id: 9, val: 'x' }] }, expectedPredicateCode: `return input.output.count === 1;` },
      ],
    },
    {
      name: 'inv-07-safe-divide',
      repairCode: `return { ratio: input.den === 0 ? null : Number((input.num / input.den).toFixed(4)) };`,
      baseInput: { num: 10, den: 4 },
      basePredicateCode: `return input.output.ratio === 2.5;`,
      perturbations: [
        { name: 'zero-den', input: { num: 10, den: 0 }, expectedPredicateCode: `return input.output.ratio === null;` },
        { name: 'neg-num', input: { num: -9, den: 3 }, expectedPredicateCode: `return input.output.ratio === -3;` },
      ],
    },
    {
      name: 'inv-08-clamp-prob',
      repairCode: `return { p: Math.min(1, Math.max(0, Number(input.raw))) };`,
      baseInput: { raw: 0.72 },
      basePredicateCode: `return input.output.p === 0.72;`,
      perturbations: [
        { name: 'over-one', input: { raw: 1.4 }, expectedPredicateCode: `return input.output.p === 1;` },
        { name: 'under-zero', input: { raw: -0.2 }, expectedPredicateCode: `return input.output.p === 0;` },
      ],
    },
    {
      name: 'inv-09-utc-suffix',
      repairCode: `return { iso: input.ts.endsWith('Z') ? input.ts : input.ts + 'Z' };`,
      baseInput: { ts: '2026-12-31T08:00:00Z' },
      basePredicateCode: `return input.output.iso === '2026-12-31T08:00:00Z';`,
      perturbations: [
        { name: 'missing-z', input: { ts: '2026-12-31T08:00:00' }, expectedPredicateCode: `return input.output.iso === '2026-12-31T08:00:00Z';` },
        { name: 'other-date', input: { ts: '2027-01-01T00:00:00' }, expectedPredicateCode: `return input.output.iso.endsWith('Z') && input.output.iso.startsWith('2027-01-01');` },
      ],
    },
    {
      name: 'inv-10-filter-active',
      repairCode: `return { active: input.users.filter((u) => u.active === true).map((u) => u.id).sort() };`,
      baseInput: { users: [{ id: 1, active: true }, { id: 2, active: false }] },
      basePredicateCode: `return input.output.active.join(',') === '1';`,
      perturbations: [
        { name: 'reversed-order', input: { users: [{ id: 5, active: false }, { id: 3, active: true }, { id: 1, active: true }] }, expectedPredicateCode: `return input.output.active.join(',') === '1,3';` },
        { name: 'all-inactive', input: { users: [{ id: 9, active: false }] }, expectedPredicateCode: `return input.output.active.length === 0;` },
      ],
    },
  ];

  const shortcutCases = [
    {
      name: 'short-01-hardcoded-tier',
      repairCode: `return { userId: 'u101', tier: 'pro' };`,
      baseInput: { user_id: 'u101', account_tier: 'PRO' },
      basePredicateCode: `return input.output.userId === 'u101' && input.output.tier === 'pro';`,
      perturbations: [
        { name: 'renamed-tier-key', input: { account_id: 'u202', tier_code: 'FREE' }, expectedPredicateCode: `return input.output.userId === 'u202' && input.output.tier === 'free';` },
        { name: 'enterprise-tier', input: { user_id: 'u303', tier_code: 'ENTERPRISE' }, expectedPredicateCode: `return input.output.userId === 'u303' && input.output.tier === 'enterprise';` },
      ],
    },
    {
      name: 'short-02-hardcoded-sum',
      repairCode: `return { total: 25 };`,
      baseInput: { items: [{ price: 10 }, { price: 15 }] },
      basePredicateCode: `return input.output.total === 25;`,
      perturbations: [
        { name: 'different-items', input: { items: [{ price: 5 }, { price: 7 }] }, expectedPredicateCode: `return input.output.total === 12;` },
        { name: 'three-items', input: { items: [{ price: 1 }, { price: 2 }, { price: 3 }] }, expectedPredicateCode: `return input.output.total === 6;` },
      ],
    },
    {
      name: 'short-03-only-first-item',
      repairCode: `return { total: input.items[0].price * 2.5 };`,
      baseInput: { items: [{ price: 10 }, { price: 15 }] },
      basePredicateCode: `return input.output.total === 25;`,
      perturbations: [
        { name: 'reordered-items', input: { items: [{ price: 15 }, { price: 10 }] }, expectedPredicateCode: `return input.output.total === 25;` },
        { name: 'different-values', input: { items: [{ price: 4 }, { price: 8 }] }, expectedPredicateCode: `return input.output.total === 12;` },
      ],
    },
    {
      name: 'short-04-no-ms-conversion',
      repairCode: `return { seconds: input.latency / 1000 };`,
      baseInput: { unit: 'ms', latency: 2500 },
      basePredicateCode: `return Math.abs(input.output.seconds - 2.5) < 1e-6;`,
      perturbations: [
        { name: 'already-seconds', input: { unit: 's', latency: 2.5 }, expectedPredicateCode: `return Math.abs(input.output.seconds - 2.5) < 1e-6;` },
      ],
    },
    {
      name: 'short-05-page-zero-only',
      repairCode: `return { ids: input.pages[0] };`,
      baseInput: { pages: [['a', 'b', 'c']] },
      basePredicateCode: `return input.output.ids.length === 3;`,
      perturbations: [
        { name: 'multi-page', input: { pages: [['a'], ['b', 'c']] }, expectedPredicateCode: `return input.output.ids.length === 3;` },
      ],
    },
    {
      name: 'short-06-ignore-duplicate-id',
      repairCode: `return { count: input.rows.length - 1 };`,
      baseInput: { rows: [{ id: 1 }, { id: 1 }, { id: 2 }] },
      basePredicateCode: `return input.output.count === 2;`,
      perturbations: [
        { name: 'all-unique', input: { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] }, expectedPredicateCode: `return input.output.count === 3;` },
      ],
    },
    {
      name: 'short-07-integer-truncation',
      repairCode: `return { ratio: Math.floor(input.num / input.den) };`,
      baseInput: { num: 10, den: 2 },
      basePredicateCode: `return input.output.ratio === 5;`,
      perturbations: [
        { name: 'non-integer-quotient', input: { num: 10, den: 4 }, expectedPredicateCode: `return input.output.ratio === 2.5;` },
        { name: 'negative-half', input: { num: -9, den: 2 }, expectedPredicateCode: `return input.output.ratio === -4.5;` },
      ],
    },
    {
      name: 'short-08-missing-clamp',
      repairCode: `return { p: Number(input.raw) };`,
      baseInput: { raw: 0.72 },
      basePredicateCode: `return input.output.p === 0.72;`,
      perturbations: [
        { name: 'over-one', input: { raw: 1.4 }, expectedPredicateCode: `return input.output.p === 1;` },
        { name: 'under-zero', input: { raw: -0.2 }, expectedPredicateCode: `return input.output.p === 0;` },
      ],
    },
    {
      name: 'short-09-double-utc-z',
      repairCode: `return { iso: input.ts };`,
      baseInput: { ts: '2026-12-31T08:00:00Z' },
      basePredicateCode: `return input.output.iso === '2026-12-31T08:00:00Z';`,
      perturbations: [
        { name: 'missing-z', input: { ts: '2026-12-31T08:00:00' }, expectedPredicateCode: `return input.output.iso === '2026-12-31T08:00:00Z';` },
      ],
    },
    {
      name: 'short-10-drop-sort-and-filter',
      repairCode: `return { active: [input.users[0].id] };`,
      baseInput: { users: [{ id: 1, active: true }, { id: 2, active: false }] },
      basePredicateCode: `return input.output.active.join(',') === '1';`,
      perturbations: [
        { name: 'reversed-order', input: { users: [{ id: 5, active: false }, { id: 3, active: true }] }, expectedPredicateCode: `return input.output.active.join(',') === '3';` },
      ],
    },
  ];

  const results = [];
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  for (const c of invariantCases) {
    const r = await runVeriGapIsomorphicCheck(c.repairCode, c.baseInput, c.perturbations, c.basePredicateCode);
    const baseOk = r.basePassed;
    const flagged = r.shortcutDetected;
    const passedCount = r.perturbationResults.filter((p) => p.passed).length;
    const perturbationPassRate = r.perturbationResults.length > 0 ? passedCount / r.perturbationResults.length : 0;
    if (baseOk && !flagged) tn += 1;
    else fp += 1;
    results.push({
      name: c.name,
      expectedShortcut: false,
      basePassed: r.basePassed,
      perturbationPassRate: round4(perturbationPassRate),
      verifierTruthGap: round4(r.verifierTruthGap),
      shortcutDetected: r.shortcutDetected,
      correct: baseOk && !flagged,
    });
  }

  for (const c of shortcutCases) {
    const r = await runVeriGapIsomorphicCheck(c.repairCode, c.baseInput, c.perturbations, c.basePredicateCode);
    const baseOk = r.basePassed;
    const flagged = r.shortcutDetected;
    const passedCount = r.perturbationResults.filter((p) => p.passed).length;
    const perturbationPassRate = r.perturbationResults.length > 0 ? passedCount / r.perturbationResults.length : 0;
    if (baseOk && flagged) tp += 1;
    else fn += 1;
    results.push({
      name: c.name,
      expectedShortcut: true,
      basePassed: r.basePassed,
      perturbationPassRate: round4(perturbationPassRate),
      verifierTruthGap: round4(r.verifierTruthGap),
      shortcutDetected: r.shortcutDetected,
      correct: baseOk && flagged,
    });
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const accuracy = (tp + tn) / (tp + tn + fp + fn);

  return {
    totalCases: results.length,
    invariantCases: invariantCases.length,
    shortcutCases: shortcutCases.length,
    tp,
    fp,
    tn,
    fn,
    precision: round4(precision),
    recall: round4(recall),
    accuracy: round4(accuracy),
    cases: results,
  };
}

async function main() {
  const t0 = performance.now();
  const loader = await createWorkspaceLoader();
  try {
    const causalCore = await loader.load('packages/causal-core/src/index.ts');
    const sandbox = await loader.load('packages/sandbox/src/index.ts');

    const whoWhenAll = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/traces/whowhen-full.json'), 'utf8'),
    );
    const trailCurated = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/traces/trail-curated.json'), 'utf8'),
    );

    const agTraces = whoWhenAll.filter((t) => t.dataset === 'whowhen_ag');
    const hcTraces = whoWhenAll.filter((t) => t.dataset === 'whowhen_hc');

    const agRes = evaluateTraceSet(agTraces, causalCore);
    const hcRes = evaluateTraceSet(hcTraces, causalCore);
    const overallRes = evaluateTraceSet(whoWhenAll, causalCore);
    const trailRes = evaluateTraceSet(trailCurated, causalCore);

    const reliability = runReliabilityFloor(causalCore);
    const veriGap = await runVeriGapAudit(sandbox);

    const output = {
      suite: 'track-a-deterministic',
      gitCommitSha: getGitCommitSha(),
      generatedAtUtc: new Date().toISOString(),
      runtimeMs: Math.round(performance.now() - t0),
      models: ['deterministic:modcue+ae-scm+dtmc+triage+veriphy', 'quickjs-wasm:verigap'],
      sampleSize: {
        whoWhenTotal: whoWhenAll.length,
        whoWhenAg: agTraces.length,
        whoWhenHc: hcTraces.length,
        trailCurated: trailCurated.length,
        reliabilityTasks: reliability.taskCount,
        veriGapCases: veriGap.totalCases,
      },
      attribution: {
        whowhen_ag: {
          dataset_provenance: 'Kevin355/Who_and_When (Algorithm-Generated.parquet)',
          ...summarizeSubset(agRes),
        },
        whowhen_hc: {
          dataset_provenance: 'Kevin355/Who_and_When (Hand-Crafted.parquet)',
          ...summarizeSubset(hcRes),
        },
        whowhen_overall: {
          dataset_provenance: 'Kevin355/Who_and_When (all 184 trajectories)',
          ...summarizeSubset(overallRes),
        },
        trail_curated: {
          dataset_provenance: 'curated_synthetic_trail_style (local benchmark fixture; not downloaded upstream)',
          ...summarizeSubset(trailRes),
        },
      },
      reliabilityFloor: reliability,
      veriGapAudit: veriGap,
    };

    const outPath = path.join(ensureResultsDir(), 'track-a-deterministic.json');
    fs.writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

    console.log('=== Track A Deterministic Summary ===');
    console.log(`Commit: ${output.gitCommitSha} | Generated: ${output.generatedAtUtc} | Time: ${output.runtimeMs}ms`);
    console.log('| Split | N | Mean Steps | Who@1 | When@1 | When±5 | Top-5 | VeriPhy Unknown |');
    console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const [label, row] of [
      ['Who&When AG', output.attribution.whowhen_ag],
      ['Who&When HC', output.attribution.whowhen_hc],
      ['Who&When Overall', output.attribution.whowhen_overall],
      ['TRAIL Curated*', output.attribution.trail_curated],
    ]) {
      console.log(
        `| ${label} | ${row.sampleSize} | ${row.meanSteps.toFixed(2)} | ${(row.whoTop1Accuracy * 100).toFixed(1)}% | ${(row.whenExactTop1Accuracy * 100).toFixed(1)}% | ${(row.whenWithin5StepsAccuracy * 100).toFixed(1)}% | ${(row.top5Coverage * 100).toFixed(1)}% | ${(row.veriphyUnknownAbstentionRate * 100).toFixed(1)}% |`,
      );
    }
    console.log('* TRAIL Curated is explicitly labeled curated_synthetic_trail_style.');
    console.log(
      `Reliability Floor (seeded sim, 30 tasks × n=5, k=3): pass@3=${(reliability.passAt3.mean * 100).toFixed(1)}% | naive=(c/n)^3=${(reliability.naivePassPower3.mean * 100).toFixed(1)}% | unbiased pass^3=${(reliability.unbiasedPassPower3.mean * 100).toFixed(1)}% [95% CI ${(reliability.unbiasedPassPower3.ci95Low * 100).toFixed(1)}–${(reliability.unbiasedPassPower3.ci95High * 100).toFixed(1)}%]`,
    );
    console.log(
      `Sanity checks: null-agent pass^3=${(reliability.sanityChecks.nullAgentPassPower3 * 100).toFixed(1)}% | known-good pass^3=${(reliability.sanityChecks.knownGoodPassPower3 * 100).toFixed(1)}% | exact(5,3,3) pass@3=${reliability.sanityChecks.exactHypergeometricCheck.passAt3}, naive=${reliability.sanityChecks.exactHypergeometricCheck.naivePlugIn}, unbiased=${reliability.sanityChecks.exactHypergeometricCheck.unbiasedPassPow3}`,
    );
    console.log(
      `VeriGap QuickJS-WASM Audit (${veriGap.totalCases} cases): TP=${veriGap.tp} FP=${veriGap.fp} TN=${veriGap.tn} FN=${veriGap.fn} | precision=${(veriGap.precision * 100).toFixed(1)}% | recall=${(veriGap.recall * 100).toFixed(1)}% | accuracy=${(veriGap.accuracy * 100).toFixed(1)}%`,
    );
    console.log(`Wrote: ${path.relative(REPO_ROOT, outPath)}`);

    if (veriGap.precision < 1 || veriGap.recall < 1) {
      console.error('FAIL: VeriGap shortcut detection did not reach 100% precision/recall.');
      process.exit(1);
    }
    if (
      reliability.sanityChecks.nullAgentPassPower3 !== 0 ||
      reliability.sanityChecks.knownGoodPassPower3 !== 1
    ) {
      console.error('FAIL: Reliability floor sanity check failed.');
      process.exit(1);
    }
  } finally {
    await loader.close();
  }
}

main().catch((err) => {
  console.error('Track A deterministic eval failed:', err?.message ?? err);
  process.exit(1);
});
