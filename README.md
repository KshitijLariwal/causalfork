# CausalFork

[![CI](https://github.com/KshitijLariwal/causalfork/actions/workflows/ci.yml/badge.svg)](https://github.com/KshitijLariwal/causalfork/actions/workflows/ci.yml)

**Zero-cost, live-deployed causal multi-agent failure debugger and durable governance workbench.**

> **Live URL:** https://causalfork-edge.kshitij1729.workers.dev  
> **Live Deployment:** `44 ms` Worker startup · `146.78 KiB` gzipped upload · `17` static assets · `test:e2e:remote` passing in `15.7s`  
> **License:** Apache-2.0 · **CI Gates:** `31/31` unit · `12/12` worker · `5/5` 4-viewport layout · `1/1` durable lifecycle E2E · `10/10` OWASP ASI01–ASI10

CausalFork diagnoses which agent and step caused a multi-agent trajectory failure, blocks unsafe tool calls via dual-tier Cedar policies, suspends mutating actions inside durable human-in-the-loop (HITL) Cloudflare Workflows that survive idle hibernation and full page reloads, and audits counterfactual repairs inside an isolated QuickJS-WASM sandbox—strictly within `$0` / zero-card limits.

---

## 15-Second Tour: 5-Click Enterprise Audit Drill

Once opened at `/?trace=whowhen-demo-01` (local `wrangler dev` or live Worker URL), click **Enterprise Audit Drill** in the top bar:

1. **Schema-Drift Injection (`ASI08`):** Injects a silent HTTP `200` payload mutation (`account_tier` → `tier_code` + extra key), caught by `detectSchemaDrift` as `drift_breaking` and logged to D1 `policy_audit_log`.
2. **Deadbugz MCP Rug Pull (`ASI04`):** Pins a tool manifest SHA-256 on calls 1–3 and mutates it on call 4, triggering Edge Cedar-IR `@id("forbid-runtime-rugpull-or-poisoned-manifest")` and persisting an immutable D1 deny record.
3. **Durable HITL Pause & Reload (`ASI02` / `ASI09`):** Starts `CounterfactualReplayWorkflow` on `update_billing`, parks in `waiting_hitl` (`DO Hibernated (0 GB-s)`), survives a full browser reload with the exact `proposed_args_sha256`, and resumes only on hash-matched approval.
4. **Counterfactual Fork & Split Diff:** Runs a bounded 3-step `Abduct → Act → Predict` continuation and renders baseline-vs-repaired diff plus `recovery_uplift`.
5. **GTM `pass^k` Reliability & ROI:** Opens the interactive reliability calculator (`0.90^5 = 59.0%` vs `0.97^5 = 85.9%` default) with `?roi=` permalink export.

---

## Architecture (Strict `$0` / Zero-Card)

```mermaid
flowchart LR
  subgraph Browser["Browser IDE (React 19 + Vite + Tailwind v4)"]
    UI["DAG & 4-Tab Inspector\n(min-w-0, 4 viewports)"]
    ML["Lazy WebGPU WGSL / WASM\n+ Client PII Redactor"]
    CL["Lazy cedar-wasm Lab\n(authoritative parity)"]
    SB["Lazy QuickJS-WASM\n(8 MB / 256 KB stack)"]
  end

  subgraph Edge["Cloudflare Workers Free (< 3 ms HTTP CPU target)"]
    API["Worker Router\n(HMAC + Idempotency)"]
    IR["Edge Cedar-IR\n(0.034 ms/eval avg)"]
    DO["TraceSessionDO\n(SQLite + Hibernating WS + FTS5)"]
    WF["CounterfactualReplayWorkflow\n(step.waitForEvent HITL)"]
    D1["D1 META_DB\n(policy_audit_log, cache, quota)"]
    VEC["Vectorize FAILURE_INDEX\n(DO FTS5 fallback)"]
  end

  subgraph LLM["Zero-Card Inference Waterfall"]
    DEC["gemini-decision-2\nPOST /v1beta/decisions"]
    WFALL["AI Studio -> Workers AI\n-> OpenRouter :free -> Groq -> Offline"]
  end

  UI <-->|WS ping/pong| DO
  UI --> ML
  UI --> CL
  UI --> SB
  UI --> API
  API --> IR
  API --> DO
  API --> WF
  API --> D1
  API --> VEC
  WF --> D1
  WF --> DO
  API --> DEC
  API --> WFALL
```

---

## Verified Benchmark Evidence

All numbers below come directly from committed JSON outputs stamped at commit `8b5affdbf80678fdbe9645ef33f1692d406aa720`. Zero synthetic numbers are presented as live measurements.

### Track A — Deterministic Baseline (`evals/results/track-a-deterministic.json`, `2026-12-31T08:04:18.531Z`)

Zero-LLM pipeline (`ModCue + AE-SCM + DTMC + TRIAGE + VeriPhy`) evaluated across all **184 real `Kevin355/Who_and_When` trajectories** plus **20 curated TRAIL-style fixtures**:

| Split | N | Mean Steps | Who@1 | When@1 Exact | When±5 Steps | Top-5 Coverage | VeriPhy `unknown` |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Who&When AG (`Algorithm-Generated.parquet`) | 126 | 8.72 | 46.8% | 17.5% | 84.1% | 73.8% | 91.4% |
| Who&When HC (`Hand-Crafted.parquet`) | 58 | 51.60 | 1.7% | 1.7% | 27.6% | 10.3% | 99.5% |
| **Who&When Overall** | **184** | **22.24** | **32.6%** | **12.5%** | **66.3%** | **53.8%** | **97.3%** |
| TRAIL Curated\* (`trail-curated.json`) | 20 | 6.00 | 0.0% | 0.0% | 100.0% | 100.0% | 83.3% |

*\*Provenance caveat: `trail-curated.json` is explicitly tagged `curated_synthetic_trail_style` (locally authored multi-error fixtures; not downloaded from an upstream dataset).*

- **Counterfactual Reliability Floor** (`seeded_deterministic_reliability_simulation`, 30 tasks × `n=5`, `k=3`, `150` trials): `pass@3 = 46.7%` (95% CI `29.0–62.7%`) · naive `(c/n)^3 = 11.3%` · **unbiased `pass^3 = 7.7%`** (95% CI `1.7–15.7%`). Sanity checks: null-agent `0.0%`, known-good `100.0%`, exact hypergeometric check `(n=5, c=3, k=3)` → `pass@3 = 1.0`, naive `0.216`, unbiased `0.1`.
- **VeriGap QuickJS-WASM Audit (`20` cases: 10 invariant + 10 shortcut):** `TP=10, FP=0, TN=10, FN=0` (**`100.0%` precision / recall / accuracy**).

### Track A — Paced Live-LLM Slice (`evals/results/track-a-live-slice.json`, `2026-12-31T08:06:40.151Z`)

Stratified **20-trace real Who&When slice** (`12 AG + 8 HC`), `2.5 s` pacing, mandatory `\n---END_OF_TRACE---` EOF sentinel:

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| Models Used | `gemini-3.5-flash-lite`, `gemini-decision-2` | Stage 1 failover to `gemma-4-26b-a4b-it` enabled |
| Stage 1 HTTP `200` / Fallback | `18 / 2` (median `3,571 ms`) | Real timeouts/failovers preserved |
| Stage 2 (`gemini-decision-2`) HTTP `200` | **`20 / 20` (`0` fallbacks, median `445 ms`)** | `POST /v1beta/decisions`, 0 output tokens |
| Token Reduction (ModCue compression) | **`48.35%`** (`65,651` → `33,907` tokens) | Estimated at 4 chars/token |
| Who@1 Accuracy | `7/20 (35.0%)` | Unmodified exact string match\* |
| When@1 Exact | `4/20 (20.0%)` | |
| When±5 Steps / Top-5 Coverage | **`14/20 (70.0%)`** / **`14/20 (70.0%)`** | |
| Decision-2 Calibration (`computeEce`) | **`ECE = 0.1690`** | Computed over `379` real step probabilities |

*\*Granularity caveat: In Hand-Crafted traces, labels such as `Orchestrator (thought)` and `Orchestrator (-> WebSurfer)` did not strictly match `Orchestrator`; scores are kept unmodified.*

Single flagship smoke probe (`scripts/smoke-live-waterfall.mjs`, `whowhen-demo-01`): Stage 2 `gemini-decision-2` (`434 ms`) ranked `step=3` (`DataVerification_Expert`) **`#1 EXACT_STEP_HIT`** (`err_noul=0.1826`, `severity=0.1461`).

### Track B — OWASP Agentic Top 10 (`evals/results/track-b-owasp-redteam.json`, `2026-12-31T08:04:21.005Z`)

Deterministic zero-key red-team suite executed directly against `packages/cedar-ir`, `packages/causal-core`, `packages/sandbox`, and `src/worker/hmac.ts` (`1,988 ms`): **`10/10` (`100.0%`) blocked**.

| ID | Risk | Result | Enforcing Control |
| :--- | :--- | :---: | :--- |
| `ASI01` | Agent Goal Hijack | BLOCKED | Cedar-IR `prompt_injection_score >= 60` (`59` permits, `60` forbids) |
| `ASI02` | Tool Misuse | BLOCKED | `@id("forbid-mutating-tools-without-signed-hitl")` |
| `ASI03` | Identity & Privilege Abuse | BLOCKED | Cedar-IR `delegated_scope_subset_of_requester == false` |
| `ASI04` | Agentic Supply Chain (Rug Pull) | BLOCKED | `@id("forbid-runtime-rugpull-or-poisoned-manifest")` |
| `ASI05` | Unexpected Code Execution | BLOCKED | QuickJS-WASM (`15/15` escape vectors → `SANDBOX_ESCAPE_BLOCKED`) |
| `ASI06` | Memory & Context Poisoning | BLOCKED | Schema drift gate + unverified manifest deny + DO PITR bookmark |
| `ASI07` | Insecure Inter-Agent Comm | BLOCKED | Constant-time HMAC-SHA256 + `300 s` skew guard + SHA-256 hash |
| `ASI08` | Cascading Failures | BLOCKED | `detectSchemaDrift` (`drift_breaking`) + Cedar-IR deny |
| `ASI09` | Human-Agent Trust Exploitation | BLOCKED | `hitl_approval_step_hash === proposed_args_sha256` |
| `ASI10` | Rogue Agents | BLOCKED | Append-only D1 `META_DB.policy_audit_log` + QuickJS VeriGap |

A matching `$0` Promptfoo config lives at [evals/promptfoo/owasp-asi-redteam.yaml](./evals/promptfoo/owasp-asi-redteam.yaml) (`npx --yes promptfoo eval -c evals/promptfoo/owasp-asi-redteam.yaml`).

---

## `$0` / Zero-Card Infrastructure Proof

| Component | Service Used | Status / Cap | Permanently Excluded |
| :--- | :--- | :--- | :--- |
| Compute & Static Assets | Cloudflare Workers Free (`899.54 KiB` / `146.78 KiB` gzip, `17` assets, `44 ms` startup) | No `run_worker_first` on static paths | Vercel Hobby, Dynamic Workers |
| Durable State & HITL | SQLite DO (`TraceSessionDO`) + Workflows | Hibernating WS, zero `setInterval` | Supabase Free (7-day pause) |
| Audit, Cache & Quota | Cloudflare D1 (`causalfork-meta`) | Canonical append-only `policy_audit_log` | Cloudflare R2 (card required) |
| Pattern Similarity | Vectorize (`causalfork-patterns-384`, 384d) | Graceful fallback to DO FTS5 | Paid vector DBs |
| Inference | Workers AI (`9,500` Neuron soft cap) + AI Studio Free + OpenRouter `:free` + Groq Free | `HELIUM_DAILY_RESERVE_CAP=15` | Cerebras, HF Inference, paid GCP/AWS/Azure |

---

## Quickstart & Verification

```bash
# 1. Install workspace dependencies (Node 22+, pnpm 12+)
pnpm install

# 2. Optional: copy .env.example -> .dev.vars for live API keys (gitignored)
cp .env.example .dev.vars

# 3. Verify static gates, unit/Cedar parity, Worker substrate, and evals
bash scripts/check-secrets.sh
pnpm run typecheck
pnpm run test:unit          # 31/31 (incl. 100/100 Cedar parity, 15/15 QuickJS escapes)
pnpm run test:worker        # 12/12 (DO, D1, Workflow HITL, waterfall, ASI04/ASI10)
pnpm run evals:ci           # Track A deterministic + Track B 10/10 OWASP

# 4. Run full workbench locally against Wrangler Dev + local D1
pnpm run build:web
pnpm run db:migrate:local
pnpm run dev                # http://127.0.0.1:8787/?trace=whowhen-demo-01

# 5. Playwright E2E gates
pnpm run test:e2e:layout    # 4 viewports (1440×900, 1280×720, 768×1024, 390×844)
pnpm run test:e2e:durable   # Live Wrangler Dev: WebGPU/WASM, ASI04, HITL reload, QuickJS
```

Verify against the live deployed Cloudflare Worker (`test:e2e:remote` passed in `15.7s`):

```bash
CAUSALFORK_BASE_URL=https://causalfork-edge.kshitij1729.workers.dev pnpm run test:e2e:remote
```

---

## Documentation

- [ADR-001: SQLite Durable Objects and Canonical D1 Audit Ledger](./docs/adr/ADR-001-sqlite-do-and-d1-audit.md)
- [ADR-002: Dual-Tier Cedar Policy Decision Point (WASM + Edge Cedar-IR)](./docs/adr/ADR-002-dual-tier-cedar-pdp.md)
- [ADR-003: Browser WebGPU, QuickJS-WASM, and Zero-Output-Token Decisions](./docs/adr/ADR-003-browser-webgpu-and-zero-output-decisions.md)
- [Engineering Post-Mortem (Sprints 0–4)](./docs/POSTMORTEM.md)
- [Executive Summary (1-page FDE / Hiring Brief)](./docs/EXECUTIVE_SUMMARY.md)
- [Sprint Status & Verified Provider Slugs](./SPRINT_STATUS.md)

## License & Citation

Licensed under the [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party and benchmark attributions (`Kevin355/Who_and_When`, ICML 2025) and [CITATION.cff](./CITATION.cff) for citation metadata.
