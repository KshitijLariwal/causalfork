# ADR-003: Browser WebGPU, QuickJS-WASM, and Zero-Output-Token Decisions

- **Status:** Accepted
- **Date:** 2026-12-31
- **Scope:** `packages/browser-ml/`, `packages/sandbox/`, `src/worker/llm/decision-router.ts`, `src/worker/llm/waterfall.ts`

## Context

Multi-agent failure debugging requires three compute-heavy operations:

1. **Step similarity & causal topology:** Computing an `N × N` cosine matrix over step embeddings (`N <= 150`, `D = 384`).
2. **Untrusted counterfactual transform execution:** Evaluating repair transforms and VeriGap isomorphic perturbation tests without exposing host APIs or paying for Cloudflare Dynamic Workers.
3. **Per-step failure attribution:** Scoring every step of a multi-turn trajectory without blowing through free-tier generative output-token limits or 50,000 TPM ceilings.

Cloud GPU endpoints and paid sandboxes violate the `$0` / zero-card constraint.

## Decision

1. **Push Matrix & Sandbox Compute to the Browser (Lazy-Loaded):**
   - `packages/browser-ml/` executes `cosine-similarity.wgsl` via WebGPU when available, falling back automatically to deterministic CPU/WASM computation and reporting an honest adapter badge (`WebGPU Live`, `Software WebGPU`, or `WASM Fallback`). Client-side PII redaction (`redactPii()`) runs synchronously before any cloud egress.
   - `packages/sandbox/` executes repair transforms and VeriGap checks inside `quickjs-emscripten` (`8 MB` memory limit, `256 KB` stack cap, gas/time interrupt handler, frozen prototypes, JSON-only boundary). It blocks 15/15 escape vectors (`SANDBOX_ESCAPE_BLOCKED`) in CI and the live browser.
   - Heavy WASM artifacts (`cedar-wasm`, QuickJS-WASM) split out of the initial JS entry (`index-C4OIu9a0.js`: `693.90 kB / gzip 211.68 kB`) so initial baseline replay renders without blocking on downloads.
2. **Use Zero-Output-Token Decisions (`gemini-decision-2`) Over Compressed ModCue Triples:**
   - Stage 1 extracts typed `<agent, action, state>` ModCue triples (`gemini-3.5-flash-lite` primary with failover to `gemma-4-26b-a4b-it`, or deterministic offline extraction).
   - Stage 2 calls `POST https://generativelanguage.googleapis.com/v1beta/decisions` (never `generateContent`) with mandatory `\n---END_OF_TRACE---` EOF sentinel and chunks traces above 25 steps to respect the `50,000 TPM` ceiling.
   - A 5-tier generative waterfall treats HTTP `503`, `429`, `5xx`, timeouts, and strict Zod parse failures as immediate failover triggers: AI Studio Free → Workers AI (`9,500` Neuron/day safety cap) → OpenRouter `:free` → Groq (`estimatedTokens < 4000`) → Deterministic Offline.

## Consequences

- **Positive:**
  - Verified on the paced 20-trace live Who&When slice (`evals/results/track-a-live-slice.json`, `2026-12-31T08:06:40.151Z`): `gemini-decision-2` returned HTTP `200` on **20/20** traces (`0` fallbacks, median `445 ms`), compressing `65,651` raw tokens to `33,907` ModCue tokens (**`48.35%` token reduction**), with `ECE = 0.1690` across `379` steps and `14/20 (70.0%)` Top-5 / When±5 coverage.
  - Zero GPU spend, zero Dynamic Workers dependency, and `100.0%` precision/recall across the 20-case VeriGap QuickJS-WASM audit (`TP=10, FP=0, TN=10, FN=0`).
- **Trade-offs:**
  - Browser SwiftShader (software WebGPU in headless CI) is honest-labeled `Software WebGPU` and cannot be used to claim hardware GPU speedups.
  - Free-tier Stage 1 models (`gemini-3.5-flash-lite`, `gemma-4-26b-a4b-it`) exhibit occasional timeouts/503s (`18/20` HTTP `200`, `2` fallbacks in the live slice), making deterministic ModCue fallback mandatory.
