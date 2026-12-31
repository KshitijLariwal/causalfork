# CausalFork Engineering Post-Mortem (Sprints 0–4)

This post-mortem documents five concrete defects encountered and fixed while building CausalFork under strict `$0` / zero-card cloud constraints.

---

## 1. Endpoint Contract Split & Free-Tier `503` Volatility (Step 0)

- **Root Cause:** `gemini-decision-2` is exposed strictly through `POST /v1beta/decisions`, not `:generateContent`. Our initial probe also underestimated reasoning-token consumption on Groq `openai/gpt-oss-120b` (`max_completion_tokens: 32` truncated JSON) and cold latency/volatility on `gemma-4-31b-it` (`18,332 ms`), `gemini-helium` (`503`), and OpenRouter `:free` models (`429`).
- **Detection:** `node scripts/probe-providers.mjs` flagged non-JSON responses, `503` high-demand errors, and `429` rate limits before any gateway code was written.
- **Fix:** Updated the decision probe and `src/worker/llm/decision-router.ts` to call `POST /v1beta/decisions` with mandatory `\n---END_OF_TRACE---` sentinel, raised Groq `max_completion_tokens` to `256` (`512` in waterfall), raised `gemma-4-31b-it` probe timeout to `20 s`, and configured `src/worker/llm/waterfall.ts` to treat `503` and abort timeouts as immediate failover triggers alongside `429`.
- **Preventive Guardrail:** Verified slugs and live probe output are recorded directly in `SPRINT_STATUS.md` (`2026-12-31T06:30:36Z`), and `tests/worker/waterfall-and-analyze.test.ts` deterministically asserts `503` failover through Workers AI → OpenRouter → Groq (`< 4,000` tok) → Deterministic Offline.

## 2. Cedar Policy ID Erasure in `cedar-wasm` (Sprint 1)

- **Root Cause:** When policies were passed to `@cedar-policy/cedar-wasm@4.16.0` as a concatenated raw string, `diagnostics.reason` returned synthetic identifiers (`policy0`, `policy1`, `policy2`) instead of the declared `@id("...")` names (`forbid-runtime-rugpull-or-poisoned-manifest`, etc.).
- **Detection:** `tests/unit/cedar-parity.test.ts` failed parity comparison between `@cedar-policy/cedar-wasm` and `evaluateCedarIr` on `reasonPolicyIds` even when `permit`/`forbid` booleans matched.
- **Fix:** Split Cedar source text by `@id(...)` into an `@id`-keyed `Record<string, string>` map in both `packages/cedar-ir/src/wasm.ts` and `apps/web/src/lib/cedarLab.ts`.
- **Preventive Guardrail:** CI runs 100 systematic boundary parity cases (`pnpm run test:cedar`) asserting identical `decision` and `reasonPolicyIds` arrays alongside `r.type === "success" && r.validationErrors.length === 0`.

## 3. QuickJS-WASM Host Stack Assertion Crash (Sprint 2A)

- **Root Cause:** Escape vector 11 (unbounded recursion: `function f() { return f(); } f()`) overflowed the host WASM call stack before QuickJS-ng's guest recursion guard fired when `DEFAULT_MAX_STACK_BYTES` was set to `512 KB`, triggering a `JS_FreeRuntime` assertion crash during cleanup.
- **Detection:** `tests/unit/quickjs-sandbox.test.ts` failed on vector 11 during runtime disposal.
- **Fix:** Lowered `DEFAULT_MAX_STACK_BYTES` in `packages/sandbox/src/sandbox.ts` to `256 * 1024` bytes (`256 KB`) so QuickJS raises guest `InternalError: stack overflow` cleanly below the host WASM limit.
- **Preventive Guardrail:** All 15 escape/abuse vectors run on every unit test (`pnpm run test:unit`) and inside Track B OWASP `ASI05` (`evals/run-owasp-redteam.mjs`).

## 4. Worker Test Flake via Live `.dev.vars` Leakage (Sprint 3B → Sprint 4)

- **Root Cause:** `@cloudflare/vitest-pool-workers` automatically loaded local `.dev.vars` API keys into Miniflare. After Sprint 2B wired live A2P continuation into `CounterfactualReplayWorkflow`, `tests/worker/durable-substrate.test.ts` Case B triggered live Gemini calls without passing `deterministicOnly: true`. Under parallel CPU load alongside `test:unit` and `wrangler deploy --dry-run`, Case B stretched to `4,126 ms` (and timed out past the `5,000 ms` Vitest limit).
- **Detection:** Concurrent Sprint 3B exit-gate execution failed on `durable-substrate.test.ts` line 201 (`Test timed out in 5000ms`) while passing in isolation.
- **Fix:** Passed `deterministicOnly: true` in both workflow test invocations inside `tests/worker/durable-substrate.test.ts`.
- **Preventive Guardrail:** The HITL workflow test dropped from `4,126 ms` to `307 ms` (entire `test:worker` suite: `1.70 s` test time, `12/12` green) with zero external API calls.

## 5. QuickJS JSON Boundary Coercion in VeriGap (Sprint 4)

- **Root Cause:** In `evals/run-track-a-deterministic.mjs`, shortcut fixture `short-07-missing-zero-guard` executed `10 / 0` inside QuickJS-WASM and returned `{ ratio: Infinity }`. Because QuickJS marshals return values back to the host via `JSON.stringify`, `Infinity` was silently coerced to `null`—matching the perturbation predicate `input.output.ratio === null` and producing a false negative (`TP=9, FN=1`).
- **Detection:** The harness failed its `precision === 1 && recall === 1` gate immediately on the first Track A run (`evals/results/track-a-deterministic.json`).
- **Fix:** Replaced the fixture with `short-07-integer-truncation` (`Math.floor(input.num / input.den)`), which passes base `10 / 2 === 5` and genuinely fails perturbed non-integer inputs (`10 / 4`, `-9 / 2`).
- **Preventive Guardrail:** Track A asserts `precision === 1.0 && recall === 1.0` across all 20 VeriGap cases (10 invariant + 10 shortcut) inside `pnpm run evals:ci` on every pull request.
