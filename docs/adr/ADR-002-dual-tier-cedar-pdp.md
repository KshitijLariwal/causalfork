# ADR-002: Dual-Tier Cedar Policy Decision Point (WASM + Edge Cedar-IR)

- **Status:** Accepted
- **Date:** 2026-12-31
- **Scope:** `policies/agent-baseline.cedar`, `policies/causal-schema.cedarschema.json`, `packages/cedar-ir/`, `apps/web/src/lib/cedarLab.ts`

## Context

CausalFork enforces fail-closed authorization policies over agent tool invocations covering prompt injection thresholds (`ASI01`), mutating-tool HITL gates (`ASI02` / `ASI09`), delegated scope checks (`ASI03`), and mid-session manifest mutation / schema drift (`ASI04` / `ASI08`).

Running `@cedar-policy/cedar-wasm@4.16.0` directly inside the Cloudflare Worker HTTP hot path conflicts with two platform constraints:

1. **Bundle size & cold start:** `cedar_wasm_bg-BZ3oLoQZ.wasm` is `4,424.53 kB` raw (`1,500.40 kB` gzip).
2. **CPU budget:** Cloudflare Workers Free enforces a `10 ms` active CPU cap per request (CausalFork targets `< 3 ms`).

## Decision

Split policy evaluation into two synchronized tiers sharing the same policy source (`policies/agent-baseline.cedar`) and schema (`policies/causal-schema.cedarschema.json`):

1. **Authoritative Browser & CI Tier (`@cedar-policy/cedar-wasm`):**
   - Runs lazily inside the browser **Cedar Policy Lab** tab (never blocking initial `< 1s` paint).
   - Runs in CI (`pnpm run test:cedar`) to validate policies against the schema and check parity.
   - Always enforces `r.type === "success" && r.validationErrors.length === 0` because `cedar-wasm` can return `type: "success"` while carrying non-empty `validationErrors`.
   - Passes `staticPolicies` as an `@id(...)`-keyed `Record<string, string>` map so `diagnostics.reason` returns real policy IDs (`forbid-runtime-rugpull-or-poisoned-manifest`, `forbid-mutating-tools-without-signed-hitl`, `permit-readonly-tools-verified-manifest`) rather than synthetic `policy0`/`policy1`/`policy2` labels.
2. **Edge Runtime Tier (`packages/cedar-ir/`):**
   - Compiles the baseline policy set into a deterministic, zero-WASM, zero-allocation TypeScript IR (`BASELINE_CEDAR_IR`) evaluated synchronously inside Workers and Workflows via `evaluateCedarIr(...)`.

## Consequences

- **Positive:**
  - Edge Worker bundle stays lean (`899.54 KiB` total / `146.78 KiB` gzip in `wrangler deploy --dry-run`) with zero WASM instantiation cost on HTTP requests.
  - Measured Edge IR latency is `0.008–0.134 ms/eval` across 1,000-eval CI runs (`0.007914 ms/eval` Sprint 1, `0.034340 ms/eval` Sprint 4, `0.133532 ms/eval` under parallel load), well under the `< 2 ms` budget.
  - **100/100 exact parity** (`decision` and `reasonPolicyIds`) between `@cedar-policy/cedar-wasm` and `evaluateCedarIr` across boundary cases (`prompt_injection_score` 59 vs 60, `step_count` 25 vs 26, mismatched `hitl_approval_step_hash`, `delegated_scope_subset_of_requester=false`, `tool_description_changed_mid_session=true`, `schema_drift_detected=true`).
- **Trade-offs:**
  - Adding new Cedar language constructs to `policies/agent-baseline.cedar` requires updating the Cedar-IR compiler and extending `tests/unit/cedar-parity.test.ts` before shipping.
