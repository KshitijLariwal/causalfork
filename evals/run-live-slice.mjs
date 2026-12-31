#!/usr/bin/env node
/**
 * CausalFork — Track A Paced Live-LLM Attribution & Calibration Slice.
 * Evaluates a stratified 20-trace Who&When slice (12 AG + 8 HC from
 * data/traces/whowhen-featured.json) using real live calls to:
 *   - Stage 1: gemini-3.5-flash-lite (failover: gemma-4-26b-a4b-it) for ModCue summary/hints
 *   - Stage 2: gemini-decision-2 via POST /v1beta/decisions with mandatory \n---END_OF_TRACE---
 * Paced at 2.5s between traces to respect free-tier 50K TPM / 15 RPM limits.
 * Never prints, logs, or writes any API key or Authorization header.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  createWorkspaceLoader,
  ensureResultsDir,
  getGitCommitSha,
  loadDevVars,
  REPO_ROOT,
  sanitizeText,
} from './_loader.mjs';

const EOF_SENTINEL = '\n---END_OF_TRACE---';
const PACING_MS = 2500;
const TIMEOUT_MS = 14000;
const MAX_QUESTIONS_PER_CALL = 25;

function round4(n) {
  return Number(n.toFixed(4));
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4);
}

async function fetchWithTimeout(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    return { res, text, latencyMs: Math.round(performance.now() - t0), error: null };
  } catch (err) {
    return {
      res: null,
      text: '',
      latencyMs: Math.round(performance.now() - t0),
      error: err?.name === 'AbortError' ? 'timeout' : 'network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runStage1(geminiKey, question, compressedTriples, stripCodeFences) {
  const prompt = [
    `Analyze these ModCue multi-agent triples for the task: "${question.slice(0, 220)}"`,
    `Identify the most suspicious step index and a concise 1-sentence reason.`,
    `Return ONLY strict JSON: {"suspectStep":0,"reason":"..."}`,
    '',
    compressedTriples,
  ].join('\n');

  let lastMeta = {
    stage1Model: 'deterministic_fallback',
    httpStatus: 'SKIPPED',
    latencyMs: 0,
    jsonOk: false,
    suspectStep: null,
    note: '',
  };

  for (const model of ['gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it']) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const r = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': geminiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: 128,
          ...(model.startsWith('gemini-') ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });

    if (r.res?.ok) {
      try {
        const data = JSON.parse(r.text);
        const content = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        const parsed = JSON.parse(stripCodeFences(content));
        return {
          stage1Model: model,
          httpStatus: String(r.res.status),
          latencyMs: r.latencyMs,
          jsonOk: true,
          suspectStep: Number.isInteger(parsed?.suspectStep) ? parsed.suspectStep : null,
          note: 'ok',
        };
      } catch {
        lastMeta = {
          stage1Model: model,
          httpStatus: String(r.res.status),
          latencyMs: r.latencyMs,
          jsonOk: false,
          suspectStep: null,
          note: 'json_parse_failed',
        };
        continue;
      }
    }

    lastMeta = {
      stage1Model: model,
      httpStatus: r.res ? String(r.res.status) : r.error,
      latencyMs: r.latencyMs,
      jsonOk: false,
      suspectStep: null,
      note: sanitizeText(r.res ? r.text : r.error),
    };
    if (r.res && r.res.status !== 429 && r.res.status !== 503 && r.res.status < 500) {
      break;
    }
  }

  return lastMeta;
}

async function runStage2Decisions(geminiKey, question, triples) {
  // Build ModCue lines once and chunk question sets <= 25 steps to stay safely under 50K TPM
  const compressed = triples
    .map((t) => `Step ${t.stepIdx} - ${t.agent}: <${t.agent}, ${t.action}, ${t.state}> | ${t.summary}`)
    .join('\n');
  const trimmedCompressed = compressed.length > 5600 ? `${compressed.slice(0, 5597)}...` : compressed;
  const fullInput = `Task Question: ${question.slice(0, 300)}\n\n${trimmedCompressed}${EOF_SENTINEL}`;

  const probByStep = {};
  let totalLatency = 0;
  let totalDecisionTokens = 0;
  let allOk = true;
  let statuses = [];

  for (let i = 0; i < triples.length; i += MAX_QUESTIONS_PER_CALL) {
    const chunk = triples.slice(i, i + MAX_QUESTIONS_PER_CALL);
    const questions = {};
    for (const t of chunk) {
      questions[`err_${t.stepIdx}`] = {
        type: 'noul',
        instructions: `Did step ${t.stepIdx} (${t.agent}) introduce the decisive causal mistake causing task failure?`,
      };
    }

    const r = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/decisions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiKey,
      },
      body: JSON.stringify({
        model: 'gemini-decision-2',
        input: fullInput,
        questions,
      }),
    });

    totalLatency += r.latencyMs;
    totalDecisionTokens += estimateTokens(fullInput) + estimateTokens(JSON.stringify(questions));
    statuses.push(r.res ? String(r.res.status) : r.error);

    if (!r.res?.ok) {
      allOk = false;
      break;
    }

    try {
      const data = JSON.parse(r.text);
      const answers = data?.answers ?? {};
      for (const t of chunk) {
        const val = Number(answers[`err_${t.stepIdx}`]?.noul);
        probByStep[t.stepIdx] = Number.isFinite(val) ? Math.min(1, Math.max(0, val)) : 0;
      }
    } catch {
      allOk = false;
      break;
    }
  }

  return {
    ok: allOk,
    statuses,
    latencyMs: totalLatency,
    compressedDecisionTokens: totalDecisionTokens,
    probByStep,
  };
}

async function main() {
  const devVars = loadDevVars(REPO_ROOT);
  const geminiKey = (devVars.GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!geminiKey || geminiKey.startsWith('REPLACE_WITH_')) {
    console.log('SKIPPED: GEMINI_API_KEY missing or placeholder; live slice not executed.');
    process.exit(0);
  }

  const loader = await createWorkspaceLoader();
  try {
    const causalCore = await loader.load('packages/causal-core/src/index.ts');
    const {
      extractModCueTriplesDeterministic,
      formatModCueSummary,
      buildAeScm,
      computeDtmcSuspicion,
      rankTriageSteps,
      computeEce,
      stripCodeFences,
    } = causalCore;

    const featured = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/traces/whowhen-featured.json'), 'utf8'),
    );
    const agSlice = featured.filter((t) => t.dataset === 'whowhen_ag').slice(0, 12);
    const hcSlice = featured.filter((t) => t.dataset === 'whowhen_hc').slice(0, 8);
    const slice = [...agSlice, ...hcSlice];

    const stage1Latencies = [];
    const stage2Latencies = [];
    const calibrationSamples = [];
    const modelsUsed = new Set();
    const perTrace = [];

    let stage1Http200 = 0;
    let stage1Fallback = 0;
    let stage2Http200 = 0;
    let stage2Fallback = 0;
    let totalRawTokens = 0;
    let totalCompressedTokens = 0;

    let whoHits = 0;
    let whenExactHits = 0;
    let whenWithin5Hits = 0;
    let top5Hits = 0;

    for (let idx = 0; idx < slice.length; idx += 1) {
      const trace = slice[idx];
      const steps = trace.steps ?? [];

      const rawTranscript = steps
        .map((s) => `[${s.stepIdx}] ${s.agentId} (${s.kind}): ${s.content}`)
        .join('\n');
      const rawTokens = estimateTokens(rawTranscript);
      totalRawTokens += rawTokens;

      const detTriples = extractModCueTriplesDeterministic(steps);
      const compressed = formatModCueSummary(detTriples, 5600);
      const aeScm = buildAeScm(steps);
      const dtmc = computeDtmcSuspicion(detTriples);

      const s1 = await runStage1(geminiKey, trace.question ?? trace.title, compressed, stripCodeFences);
      stage1Latencies.push(s1.latencyMs);
      if (s1.httpStatus === '200' && s1.jsonOk) {
        stage1Http200 += 1;
        modelsUsed.add(s1.stage1Model);
      } else {
        stage1Fallback += 1;
      }

      const s2 = await runStage2Decisions(geminiKey, trace.question ?? trace.title, detTriples);
      stage2Latencies.push(s2.latencyMs);
      totalCompressedTokens += s2.compressedDecisionTokens;

      let stage2Source = 'dtmc_fallback';
      if (s2.ok) {
        stage2Http200 += 1;
        stage2Source = 'gemini-decision-2';
        modelsUsed.add('gemini-decision-2');
      } else {
        stage2Fallback += 1;
      }

      const triageInputs = steps.map((s) => {
        const prob = s2.ok
          ? (s2.probByStep[s.stepIdx] ?? dtmc.scoreByStepIdx[s.stepIdx] ?? 0)
          : (dtmc.scoreByStepIdx[s.stepIdx] ?? 0);
        if (s2.ok) {
          calibrationSamples.push({
            probability: prob,
            label: s.stepIdx === trace.ground_truth_step ? 1 : 0,
          });
        }
        return {
          stepIdx: s.stepIdx,
          agentId: s.agentId,
          suspicionProb: prob,
          causalImpact: aeScm.impactByStepIdx[s.stepIdx] ?? 0,
          confidence: s2.ok ? Math.min(0.95, 0.5 + Math.abs(prob - 0.5)) : 0.5,
          hasRequiredReceipts: true,
        };
      });

      const ranked = rankTriageSteps(triageInputs);
      const top1 = ranked[0];
      const top5 = ranked.slice(0, 5);
      const whoHit = top1?.agentId === trace.ground_truth_agent;
      const whenExactHit = top1?.stepIdx === trace.ground_truth_step;
      const whenWithin5Hit =
        top1 !== undefined && Math.abs(top1.stepIdx - trace.ground_truth_step) <= 5;
      const top5Hit = top5.some((r) => r.stepIdx === trace.ground_truth_step);

      if (whoHit) whoHits += 1;
      if (whenExactHit) whenExactHits += 1;
      if (whenWithin5Hit) whenWithin5Hits += 1;
      if (top5Hit) top5Hits += 1;

      perTrace.push({
        id: trace.id,
        dataset: trace.dataset,
        stepCount: steps.length,
        gtAgent: trace.ground_truth_agent,
        gtStep: trace.ground_truth_step,
        predAgent: top1?.agentId ?? null,
        predStep: top1?.stepIdx ?? null,
        whoHit,
        whenExactHit,
        whenWithin5Hit,
        top5Hit,
        stage1Model: s1.stage1Model,
        stage1HttpStatus: s1.httpStatus,
        stage1LatencyMs: s1.latencyMs,
        stage2Source,
        stage2HttpStatuses: s2.statuses,
        stage2LatencyMs: s2.latencyMs,
        estimatedRawTokens: rawTokens,
        compressedDecisionTokens: s2.compressedDecisionTokens,
      });

      console.log(
        `[${idx + 1}/${slice.length}] ${trace.id} (${trace.dataset}) | s1=${s1.stage1Model}:${s1.httpStatus} (${s1.latencyMs}ms) | s2=${stage2Source}:${s2.statuses.join(',')} (${s2.latencyMs}ms) | pred=step ${top1?.stepIdx}/${top1?.agentId} vs gt=step ${trace.ground_truth_step}/${trace.ground_truth_agent} ${whenExactHit ? '[EXACT]' : whoHit ? '[AGENT]' : ''}`,
      );

      if (idx < slice.length - 1) {
        await sleep(PACING_MS);
      }
    }

    const n = slice.length || 1;
    const ece = calibrationSamples.length > 0 ? computeEce(calibrationSamples, 10) : null;
    const tokenReductionPct =
      totalRawTokens > 0
        ? round4(((totalRawTokens - totalCompressedTokens) / totalRawTokens) * 100)
        : 0;

    const output = {
      suite: 'track-a-live-slice',
      gitCommitSha: getGitCommitSha(),
      generatedAtUtc: new Date().toISOString(),
      pacingMs: PACING_MS,
      eofSentinelEnforced: true,
      modelsUsed: [...modelsUsed],
      sampleSize: {
        total: slice.length,
        whowhenAg: agSlice.length,
        whowhenHc: hcSlice.length,
      },
      metrics: {
        whoTop1Hits: whoHits,
        whoTop1Accuracy: round4(whoHits / n),
        whenExactTop1Hits: whenExactHits,
        whenExactTop1Accuracy: round4(whenExactHits / n),
        whenWithin5StepsHits: whenWithin5Hits,
        whenWithin5StepsAccuracy: round4(whenWithin5Hits / n),
        top5CoverageHits: top5Hits,
        top5Coverage: round4(top5Hits / n),
        ece: ece !== null ? round4(ece) : null,
        calibrationStepSamples: calibrationSamples.length,
        estimatedRawTokens: totalRawTokens,
        compressedDecisionTokens: totalCompressedTokens,
        tokenReductionPct,
        stage1MedianLatencyMs: median(stage1Latencies),
        stage2MedianLatencyMs: median(stage2Latencies),
        stage1Http200Count: stage1Http200,
        stage1FallbackCount: stage1Fallback,
        stage2Http200Count: stage2Http200,
        stage2FallbackCount: stage2Fallback,
      },
      perTrace,
    };

    const outPath = path.join(ensureResultsDir(), 'track-a-live-slice.json');
    fs.writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

    console.log('\n=== Track A Live Slice Summary (20 Who&When: 12 AG + 8 HC) ===');
    console.log(`Models Used: ${output.modelsUsed.join(', ') || 'none'}`);
    console.log('| Metric | Value |');
    console.log('| :--- | :--- |');
    console.log(`| Who@1 Accuracy | ${whoHits}/${slice.length} (${(output.metrics.whoTop1Accuracy * 100).toFixed(1)}%) |`);
    console.log(`| When@1 Exact | ${whenExactHits}/${slice.length} (${(output.metrics.whenExactTop1Accuracy * 100).toFixed(1)}%) |`);
    console.log(`| When±5 Steps | ${whenWithin5Hits}/${slice.length} (${(output.metrics.whenWithin5StepsAccuracy * 100).toFixed(1)}%) |`);
    console.log(`| Top-5 Coverage | ${top5Hits}/${slice.length} (${(output.metrics.top5Coverage * 100).toFixed(1)}%) |`);
    console.log(`| Decision-2 ECE | ${output.metrics.ece !== null ? output.metrics.ece.toFixed(4) : 'N/A'} (${calibrationSamples.length} steps) |`);
    console.log(`| Token Reduction | ${tokenReductionPct.toFixed(2)}% (${totalRawTokens} raw -> ${totalCompressedTokens} compressed) |`);
    console.log(`| Stage 1 HTTP 200 / Fallback | ${stage1Http200} / ${stage1Fallback} (median ${output.metrics.stage1MedianLatencyMs}ms) |`);
    console.log(`| Stage 2 HTTP 200 / Fallback | ${stage2Http200} / ${stage2Fallback} (median ${output.metrics.stage2MedianLatencyMs}ms) |`);
    console.log(`Wrote: ${path.relative(REPO_ROOT, outPath)}`);
  } finally {
    await loader.close();
  }
}

main().catch((err) => {
  console.error('Track A live slice failed:', sanitizeText(err?.message ?? err));
  process.exit(1);
});
