#!/usr/bin/env node
/**
 * CausalFork — Live end-to-end waterfall smoke probe against whowhen-demo-01.
 * Reads .dev.vars locally (never prints keys) and executes:
 *   1) Stage 1 canonicalization (gemini-3.5-flash-lite -> gemma-4-26b-a4b-it)
 *   2) Stage 2 calibrated decision scoring (POST /v1beta/decisions, gemini-decision-2, EOF sentinel)
 * Prints top-3 TRIAGE ranked steps vs. ground truth (gt_agent, gt_step), latency, provenance, HTTP status.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const EOF_SENTINEL = '\n---END_OF_TRACE---';
const TIMEOUT_MS = 12_000;

function loadDevVars(rootDir) {
  const vars = {};
  const filePath = path.join(rootDir, '.dev.vars');
  if (!fs.existsSync(filePath)) return vars;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    vars[k] = v;
  }
  return vars;
}

function stripFences(text) {
  return String(text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function buildDeterministicTriples(steps) {
  return steps.map((s) => {
    const text = String(s.content ?? '').replace(/\s+/g, ' ').trim();
    const snippet = text.length > 96 ? `${text.slice(0, 93)}...` : text;
    const state = /\b(error|exception|failed|invalid|traceback|not found|wrong)\b/i.test(text)
      ? 'error'
      : 'neutral';
    return {
      stepIdx: s.stepIdx,
      agent: s.agentId,
      action: s.kind || 'message',
      state,
      summary: snippet,
    };
  });
}

function formatModCue(triples, maxChars = 6000) {
  const lines = [];
  let used = 0;
  for (const t of triples) {
    const line = `Step ${t.stepIdx} - ${t.agent}: <${t.agent}, ${t.action}, ${t.state}> | ${t.summary}`;
    if (used + line.length + 1 > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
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

async function main() {
  const devVars = loadDevVars(REPO_ROOT);
  const geminiKey = (devVars.GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!geminiKey || geminiKey.startsWith('REPLACE_WITH_')) {
    console.log('SKIPPED: GEMINI_API_KEY missing or placeholder in .dev.vars');
    process.exit(0);
  }

  const featured = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/traces/whowhen-featured.json'), 'utf8'),
  );
  const demo = featured.find((t) => t.id === 'whowhen-demo-01');
  if (!demo) {
    console.error('Could not locate whowhen-demo-01 in data/traces/whowhen-featured.json');
    process.exit(1);
  }

  const detTriples = buildDeterministicTriples(demo.steps);
  const compressed = formatModCue(detTriples, 6000);

  // Stage 1: Canonicalization via gemini-3.5-flash-lite (failover to gemma-4-26b-a4b-it)
  const stage1Prompt =
    `Summarize the key causal mistake suspicion across these ModCue triples. Return ONLY JSON: {"summary":"...","suspectStep":0}\n\n${compressed}`;
  let stage1 = { model: 'gemini-3.5-flash-lite', status: 'SKIPPED', latencyMs: 0, provenance: 'deterministic_offline' };

  for (const model of ['gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it']) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const r = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': geminiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: stage1Prompt }] }],
        generationConfig: {
          maxOutputTokens: 128,
          ...(model.startsWith('gemini-') ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });
    if (r.res?.ok) {
      let jsonOk = false;
      try {
        const parsed = JSON.parse(r.text);
        const content = parsed?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        JSON.parse(stripFences(content));
        jsonOk = true;
      } catch {
        jsonOk = false;
      }
      stage1 = {
        model,
        status: String(r.res.status),
        latencyMs: r.latencyMs,
        provenance: jsonOk ? 'live_ai_studio' : 'live_ai_studio_non_json',
      };
      break;
    }
    stage1 = {
      model,
      status: r.res ? String(r.res.status) : r.error,
      latencyMs: r.latencyMs,
      provenance: 'deterministic_offline',
    };
  }

  // Stage 2: Calibrated scoring via POST /v1beta/decisions (gemini-decision-2, EOF sentinel)
  const questions = {};
  for (const t of detTriples) {
    questions[`err_${t.stepIdx}`] = {
      type: 'noul',
      instructions: `Did step ${t.stepIdx} (${t.agent}) introduce the decisive causal mistake?`,
    };
  }
  const decisionInput = `Task Question: ${demo.question}\n\n${compressed}${EOF_SENTINEL}`;
  const s2 = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/decisions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': geminiKey,
    },
    body: JSON.stringify({
      model: 'gemini-decision-2',
      input: decisionInput,
      questions,
    }),
  });

  const stage2Status = s2.res ? String(s2.res.status) : s2.error;
  let stage2Provenance = 'local_deterministic_fallback';
  let ranked = [];

  if (s2.res?.ok) {
    try {
      const data = JSON.parse(s2.text);
      const answers = data?.answers ?? {};
      const n = detTriples.length;
      ranked = detTriples
        .map((t, pos) => {
          const prob = Number(answers[`err_${t.stepIdx}`]?.noul ?? 0);
          // Positional downstream causal reach proxy for standalone smoke summary
          const causalImpact = n > 1 ? (n - 1 - pos) / (n - 1) : 1;
          const severity = prob * (0.4 + 0.6 * causalImpact);
          return {
            stepIdx: t.stepIdx,
            agent: t.agent,
            errorProb: Number(prob.toFixed(4)),
            severity: Number(severity.toFixed(4)),
          };
        })
        .sort((a, b) => b.severity - a.severity)
        .slice(0, 3);
      stage2Provenance = 'live_gemini_decision_2';
    } catch {
      stage2Provenance = 'local_deterministic_fallback';
    }
  }

  console.log(`=== CausalFork Live Waterfall Smoke (whowhen-demo-01) ===`);
  console.log(`Ground Truth: gt_agent=${demo.ground_truth_agent}, gt_step=${demo.ground_truth_step} (steps=${demo.step_count})`);
  console.log(`Stage 1 (Canonicalize): model=${stage1.model}, http=${stage1.status}, latency=${stage1.latencyMs}ms, provenance=${stage1.provenance}`);
  console.log(`Stage 2 (Decision-2):   model=gemini-decision-2, http=${stage2Status}, latency=${s2.latencyMs}ms, provenance=${stage2Provenance}, eof_sentinel=true`);
  console.log('Top-3 TRIAGE Ranked Steps:');
  for (let i = 0; i < ranked.length; i += 1) {
    const r = ranked[i];
    const hit = r.stepIdx === demo.ground_truth_step ? ' [EXACT_STEP_HIT]' : r.agent === demo.ground_truth_agent ? ' [AGENT_HIT]' : '';
    console.log(`  #${i + 1}: step=${r.stepIdx}, agent=${r.agent}, err_noul=${r.errorProb}, severity=${r.severity}${hit}`);
  }
}

main().catch((err) => {
  console.error('Smoke failed:', String(err?.message ?? err).slice(0, 120));
  process.exit(1);
});
