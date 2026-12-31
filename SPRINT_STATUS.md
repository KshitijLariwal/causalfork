# CausalFork — Sprint Status

> **Living Board:** Update this file as each step and sprint progresses. Keep verified model slugs strictly backed by live `scripts/probe-providers.mjs` output.

## Overall Progress

| Phase | Status | Summary |
| :--- | :--- | :--- |
| Step 0 — Bootstrap & Guardrails | `COMPLETE` | Repo hygiene, `AGENTS.md`, scoped `.agents/` rules & skills, secret scanner, live provider probe, CF Free bindings |
| Sprint 1 — Foundation & Core Schemas | `COMPLETE` | Monorepo scaffold, `packages/causal-core/`, `packages/cedar-ir/` 100/100 parity, `TraceSessionDO`, `CounterfactualReplayWorkflow`, D1 `META_DB` migration |
| Sprint 2A — Datasets, Tri-Engine & Browser ML | `COMPLETE` | 184 real Who&When + 20 curated TRAIL (`3.5M`), ModCue/AE-SCM/DTMC/TRIAGE/`pass^k`, WGSL/PII worker, QuickJS-WASM sandbox (15/15 blocked) |
| Sprint 2B — Live Inference Waterfall & APIs | `COMPLETE` | D1 `response_cache`, Pacific/UTC `quota_ledger` (`9,500` Neuron + Helium caps), 3-tier `gemini-decision-2` router, 5-tier generative waterfall, `/analyze`/`/quota`/`/escalate`, 3-step A2P Workflow, live #1 exact hit on `whowhen-demo-01` |
| Sprint 3A — Dark IDE Workbench & DAG UI | `COMPLETE` | React 19 + Vite + Tailwind v4 dark IDE, `401.4 KB` fast trace shards, lazy `cedar-wasm`, 4-viewport DAG + 4 inspector tabs, Playwright 5/5 green |
| Sprint 3B — Live API Integration & Client ML | `COMPLETE` | `/api/sessions/bootstrap` + `/drill`, WS hibernation client, PII redaction, lazy WebGPU/WASM scan, QuickJS-WASM UI, memory-only BYOK/Quota modal, Promptfoo export, 5 live drills, durable E2E `1/1` green |
| Sprint 4 — Evals, OWASP Red-Team & CI Workflows | `COMPLETE` | Track A det. (`184` Who&When + `20` TRAIL-style + `pass^3` + `20/20` VeriGap), live 20-trace slice (`gemini-decision-2` 20/20 `200`, `48.35%` tok reduction, ECE `0.1690`), Track B `10/10` OWASP ASI01–ASI10, GitHub Actions CI + nightly |
| Sprint 5A — Legal, ADRs, Post-Mortem, README & Remote Smoke | `COMPLETE` | Official Apache 2.0 `LICENSE`, `NOTICE`, `CITATION.cff`, 3 ADRs, `662`-word `POSTMORTEM.md`, `EXECUTIVE_SUMMARY.md`, evidence-only `README.md`, `tests/e2e/remote-smoke.spec.ts` |
| Sprint 5B — Live Cloudflare Workers Free Deploy | `COMPLETE` | Deployed `https://causalfork-edge.kshitij1729.workers.dev` (`44 ms` startup, `146.78 KiB` gzip, `17` static assets, 4 encrypted secrets), `APP_ENV=production`, `test:e2e:remote` green in `15.7s` |

---

## Provisioned Cloudflare Free Resources (Cardless)

- **D1 (`META_DB`):** `causalfork-meta` (`ad3fc63e-0e8d-4cfa-8726-a5475ab058d8`, region `APAC`)
- **Vectorize (`FAILURE_INDEX`):** `causalfork-patterns-384` (384 dims, cosine)
- **Workers AI (`AI`):** Deferred to `wrangler dev --remote` smoke test in Sprint 1 (no REST token needed in `.dev.vars`)

---

## Verified Model Slugs (`node scripts/probe-providers.mjs` — `2026-12-31T06:30:36Z`)

| Provider | Model Slug | HTTP Status | Latency (ms) | JSON Mode OK | Rate-Limit Headers / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Google AI Studio | `gemma-4-26b-a4b-it` | 200 | 1528 | No | OK |
| Google AI Studio | `gemma-4-31b-it` | 200 | 18332 | No | OK |
| Google AI Studio | `gemini-3.5-flash-lite` | 200 | 739 | Yes | OK |
| Google AI Studio | `gemini-helium` | 503 | 2031 | No | This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later. |
| Google AI Studio | `gemini-decision-2` | 200 | 402 | Yes (0 out-tok) | noul=0.014045862774893838 (decisions endpoint) |
| OpenRouter | `z-ai/glm-5.3:free` | 429 | 932 | No | retry-after=5; Provider returned error |
| OpenRouter | `prime-intellect/intellect-4:free` | 429 | 354 | No | retry-after=1; Provider returned error |
| OpenRouter | `google/gemma-4-26b-a4b-it:free` | 429 | 147 | No | Provider returned error |
| Groq | `openai/gpt-oss-120b` | 200 | 483 | Yes | x-ratelimit-remaining-requests=98, x-ratelimit-limit-requests=100, x-ratelimit-remaining-tokens=7639 |
| Groq | `meta-llama/llama-prompt-guard-2-86m` | 200 | 136 | N/A (guard) | x-ratelimit-remaining-requests=98, x-ratelimit-limit-requests=100, x-ratelimit-remaining-tokens=14974 |
| Workers AI | `*` | SKIPPED | — | — | CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN missing or placeholder |

**Routing & Failover Notes:**
- **Verified Live Primaries:** `gemini-3.5-flash-lite` (JSON generative), `gemini-decision-2` (`POST /v1beta/decisions`, 0 output tokens), `meta-llama/llama-prompt-guard-2-86m` (fast prompt guard classifier). Groq `openai/gpt-oss-120b` also verified live (`200`, `483 ms`, JSON OK with `max_completion_tokens: 256`).
- **Failover Rules:** Treat `503` and request timeouts as immediate failover triggers alongside `429` for the generative waterfall—especially for `gemma-4-26b-a4b-it`, `gemma-4-31b-it` (slow cold latency ~18.3s), `gemini-helium` (`503` high demand), and OpenRouter `:free` models (`429` rate-limited).

---

## Step 0 — Bootstrap & Guardrails (`COMPLETE`)

- [x] Inspect empty workspace root and git status
- [x] Create `.gitignore` and placeholder-only `.env.example`
- [x] Create `AGENTS.md` (single source of truth) and `SPRINT_STATUS.md`
- [x] Create scoped `.agents/rules/*.md` and physical `.agents/skills/*/SKILL.md`
- [x] Create `scripts/check-secrets.sh` and `scripts/probe-providers.mjs`
- [x] Fix YAML frontmatter `globs` format in `.agents/rules/10-worker-edge.md` and `20-frontend-layout.md`
- [x] Update `scripts/probe-providers.mjs` (`POST /v1beta/decisions`, Groq `max_completion_tokens: 256`, `gemma-4-31b-it` 20s timeout) and record live probe results
- [x] Record provisioned cardless Cloudflare Free resources (`causalfork-meta`, `causalfork-patterns-384`)
- [x] Pass automated exit gates (`node --check`, `probe-providers.mjs`, `git add`, `check-secrets.sh`, `git status --short`)

## Sprint 1 — Foundation & Core Schemas (`COMPLETE`)

- [x] Initialize workspace tooling (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `wrangler.jsonc`, `vitest.config.ts`)
- [x] Create canonical D1 `META_DB` migration (`migrations/0001_init.sql`)
- [x] Implement `packages/causal-core/` Zod `.strict()` schemas, `sha256Hex`, `stripCodeFences`, `parseStrictJson`, `detectSchemaDrift`
- [x] Author `policies/agent-baseline.cedar` & `policies/causal-schema.cedarschema.json` (validated with zero errors under `@cedar-policy/cedar-wasm@4.16.0`)
- [x] Implement `packages/cedar-ir/` compiler/evaluator with 100/100 parity against `@cedar-policy/cedar-wasm`
- [x] Implement `src/worker/do/TraceSessionDO.ts` (SQLite, WebSocket Hibernation API, zero `setInterval`, FTS5, PITR bookmarks, ASI04 manifest pinning)
- [x] Implement `src/worker/workflows/CounterfactualReplayWorkflow.ts` (`step.waitForEvent("hitl-approval")` + D1 audit trail)
- [x] Implement `src/worker/index.ts` (health, HMAC-SHA256 + 300s skew + D1 idempotency ingest, session/fork/HITL/rollback/search routes)
- [x] Pass all Automated Exit Gates:
  - `pnpm run typecheck`: **exit `0`** (zero errors)
  - `pnpm run test:cedar`: **exit `0`** (`1 passed (1)`, `5 passed (5)`, **100/100** `cedar-wasm` vs `evaluateCedarIr` parity, `[cedar-ir-perf] 1000 evals in 7.914 ms (avg 0.007914 ms/eval)`)
  - `pnpm run test:worker`: **exit `0`** (`1 passed (1)`, `5 passed (5)` — `/api/health`, HMAC/skew/idempotency `401/201/200/409`, ASI04 rugpull block, Workflow HITL mismatch-reject & approved-complete, ASI10 D1 audit survival across rollback)
  - `npx wrangler deploy --dry-run`: **exit `0`** (`Total Upload: 824.93 KiB / gzip: 130.56 KiB`)
  - `bash scripts/check-secrets.sh`: **exit `0`** (clean; zero secret matches across new Sprint 1 files)

> **Note:** `@cloudflare/vitest-pool-workers@0.23.0` emitted a rename notice (`@cloudflare/vitest-plugin`) and caps local `workerd` compatibility date to `2026-08-22`; `vitest.config.ts` overrides `miniflare.compatibilityDate` to `'2026-08-22'` while `wrangler.jsonc` keeps `"compatibility_date": "2026-12-30"`.

## Sprint 2A — Datasets, Tri-Engine & Browser ML (`COMPLETE`)

- [x] Author reproducible `scripts/prepare-datasets.py` and generate `data/traces/` (`3.5M` total, strictly `< 5 MB`):
  - `catalog.json` (`72K`, 205 entries incl. `whowhen-demo-01` flagship)
  - `whowhen-featured.json` (`295K`, 20 real Who&When: 12 AG + 8 HC; `whowhen-demo-01` = 4 agents, 10 steps, `gt_step=3`)
  - `whowhen-full.json` (`3.1M`, all 184 real `Kevin355/Who_and_When`: 126 AG + 58 HC)
  - `trail-curated.json` (`35K`, 20 curated TRAIL-style multi-error fixtures explicitly tagged `curated_synthetic_trail_style`)
- [x] Add tri-engine modules to `packages/causal-core/`: `canonicalizer.ts`, `ae-scm.ts`, `dtmc.ts`, `triage.ts`, `metrics.ts` (zero breaking changes to Sprint 1 exports)
- [x] Add `packages/browser-ml/`: `cosine-similarity.wgsl`, CPU/WebGPU cosine runners, honest `classifyComputeRuntime()`, deterministic PII scrubber + optional Rampart ONNX loader, typed lazy ML Web Worker (`@huggingface/transformers` v4 default `Xenova/all-MiniLM-L6-v2` quantized 384-dim)
- [x] Add `packages/sandbox/`: QuickJS-WASM isolated transform & VeriGap isomorphic perturbation sandbox (`8 MB` memory limit, `256 KB` stack cap, gas/time interrupt handler, frozen prototypes, JSON-only boundary)
- [x] Pass all Automated Exit Gates:
  - `du -sh data/traces && ls -lh data/traces`: **exit `0`** (`3.5M` total)
  - `pnpm run typecheck`: **exit `0`** (zero errors)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)` — `wgsl-cosine` 4/4, `causal-core` 5/5, `cedar-parity` 5/5 with 100/100 parity & `0.025986 ms/eval`, `quickjs-sandbox` 17/17 with 15/15 escape vectors blocked + VeriGap)
  - `pnpm run test:worker`: **exit `0`** (`1 passed (1)`, `5 passed (5)` — zero Sprint 1 regressions)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`38 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

## Sprint 2B — Live Inference Waterfall & APIs (`COMPLETE`)

- [x] Create D1 migration `migrations/0002_response_cache.sql` (`cache_hit: true` strictly gated on real non-expired D1 cache hits)
- [x] Implement `src/worker/llm/quota-ledger.ts` (Pacific `08:00 UTC` vs `00:00 UTC` windows, atomic upsert, `9,500` Workers AI Neuron safety cap, `HELIUM_DAILY_RESERVE_CAP` reserve gate)
- [x] Implement `src/worker/llm/decision-router.ts` (compressed ModCue triples + mandatory `\n---END_OF_TRACE---` sentinel, `POST /v1beta/decisions` zero-out-tok primary, Workers AI `@cf/cloudflare/clef-2` → `@cf/zai-org/glm-4.7-flash` fallback, optional Groq prompt guard, honest offline DTMC fallback, VeriPhy `unknown` abstention)
- [x] Implement `src/worker/llm/waterfall.ts` (D1 `response_cache`, strict BYOK isolation without storing keys, opt-in Helium escalation with zero silent faking, `503`/`429`/`5xx`/timeout/Zod-parse failover through AI Studio → Workers AI → OpenRouter `:free` → Groq `< 4000` tok → Deterministic Offline)
- [x] Wire `GET /api/quota`, `POST /api/sessions/:id/analyze` (Vectorize with DO FTS5 fallback + WS `analysis_updated`), `POST /api/sessions/:id/escalate`, and upgrade `CounterfactualReplayWorkflow` to bounded 3-step A2P (`Abduct -> Act -> Predict`) continuation + blinded `recovery_uplift`
- [x] Add deterministic `tests/worker/waterfall-and-analyze.test.ts` (7/7 green) and live `scripts/smoke-live-waterfall.mjs` (`smoke:waterfall`)
- [x] Pass all Automated Exit Gates:
  - `pnpm run typecheck`: **exit `0`** (zero errors)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)`)
  - `pnpm run test:worker`: **exit `0`** (`2 passed (2)`, `12 passed (12)` — `waterfall-and-analyze` 7/7 + `durable-substrate` 5/5)
  - `npx wrangler deploy --dry-run`: **exit `0`** (`Total Upload: 887.29 KiB / gzip: 145.07 KiB`)
  - `node scripts/smoke-live-waterfall.mjs`: **exit `0`** — live `whowhen-demo-01` (`gt_agent=DataVerification_Expert`, `gt_step=3`): Stage 1 `gemini-3.5-flash-lite` (`200`, `3634ms`, `live_ai_studio`), Stage 2 `gemini-decision-2` (`200`, `434ms`, `live_gemini_decision_2`, `eof_sentinel=true`), **#1 `EXACT_STEP_HIT`** (`step=3`, `DataVerification_Expert`, `err_noul=0.1826`, `severity=0.1461`)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`61 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

## Sprint 3A — Dark IDE Workbench & DAG UI (`COMPLETE`)

- [x] Sync compact trace shards (`catalog.json` `71 KB`, `whowhen-featured.json` `295 KB`, `trail-curated.json` `35 KB` = `401.4 KB` total) via `scripts/sync-web-traces.mjs` (excluded `3.1 MB` `whowhen-full.json`)
- [x] Scaffold `apps/web/` (React 19, Vite 8, Tailwind v4, Zustand 5, `@xyflow/react` v12, `@dagrejs/dagre`, `react-resizable-panels` v4, locked `#0B1120` dark IDE theme)
- [x] Wire `wrangler.jsonc` `"assets"` binding to `./apps/web/dist` (`single-page-application`, no `run_worker_first`)
- [x] Build 4-viewport layout (`1440×900`, `1280×720`, `768×1024`, `390×844`) with deterministic `240×84px` Dagre DAG, MiniMap hidden `< 1360px`, overlay Telemetry Drawer closed by default, and 4 Inspector tabs (`Diff | Cedar Lab | HITL Gate | Eval & ROI`)
- [x] Verify lazy-loaded `@cedar-policy/cedar-wasm/web` bundle separation (`dist/assets/cedar_wasm_bg-BZ3oLoQZ.wasm` `4,424.53 kB / gzip: 1,500.40 kB`; `index.html` `0.54 kB`; `index.js` `667.11 kB / gzip: 203.96 kB`; `index.css` `42.20 kB / gzip: 8.25 kB`)
- [x] Pass all Automated Exit Gates:
  - `pnpm run build:web`: **exit `0`** (`built in 16.43s`, 10 static asset files)
  - `pnpm run test:e2e:layout`: **exit `0`** (`5 passed (40.5s)` — `1440×900`, `1280×720`, `768×1024`, `390×844` zero overlap/overflow/console errors, `>=44px` targets, `>=16px` mobile inputs, `PARITY MATCH` Cedar Lab, `59.0%` vs `85.9%` ROI & `?roi=` permalink reload)
  - `pnpm run typecheck`: **exit `0`** (root `tsconfig.base.json` + `apps/web/tsconfig.json`)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)`)
  - `pnpm run test:worker`: **exit `0`** (`2 passed (2)`, `12 passed (12)`)
  - `npx wrangler deploy --dry-run`: **exit `0`** (`Total Upload: 887.29 KiB / gzip: 145.07 KiB`, `env.ASSETS` bound)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`67 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

## Sprint 3B — Live API Integration & Client ML (`COMPLETE`)

- [x] Add `POST /api/sessions/bootstrap` (`<= 150` steps, Cedar-IR eval, D1 `policy_audit_log`, `sessions_index`) and `POST /api/sessions/:id/drill` (`schema_drift`, `deadbugz_rugpull` with `ASI04_MANIFEST_DRIFT`, `hitl_pause`) in `src/worker/index.ts`, plus `pending_hitl` persistence in `TraceSessionDO.ts` and `deterministicOnly` flag in `CounterfactualReplayWorkflow.ts`
- [x] Add `staticPreviewHealthPlugin()` in `apps/web/vite.config.ts` so `vite preview` serves HTTP `200` `{ ok: false, mode: "static_preview" }` for `/api/health` with zero `404 console.error`
- [x] Connect `apps/web` to live `/api/health`, `/api/quota`, PII-redacted `bootstrapSession`, `?session=` URL hydration, hibernating WebSocket (`ping`/`pong` + `DO Connected` / `DO Hibernated (0 GB-s)` status pill), and honest runtime provenance badges (`Precomputed Baseline`, `Server Cache Hit`, `Live API`, `BYOK Live`, `Deterministic Offline`)
- [x] Wire lazy `@causalfork/browser-ml` WGSL cosine runner (`WebGPU Live` / `Software WebGPU` / `WASM Fallback`, `[data-webgpu-ready="1"]`), lazy `@causalfork/sandbox` QuickJS-WASM & VeriGap panel (`SANDBOX_ESCAPE_BLOCKED`), Promptfoo-compatible YAML regression fixture export, memory-only `ByokModal` (keys never persisted), opt-in Helium escalation, and all 5 live Enterprise Audit Drills
- [x] Add `db:migrate:local` (`CI=true wrangler d1 migrations apply causalfork-meta --local`) and `test:e2e:durable` scripts + `tests/e2e/durable-lifecycle.spec.ts` (SwiftShader WebGPU flags against live `wrangler dev --port 8787 --local`)
- [x] Build bundle sizes (`apps/web/dist`, 19 files): `index.html` `0.54 kB / gzip 0.37 kB`, `index-C4OIu9a0.js` `693.90 kB / gzip 211.68 kB`, `index-CC-iaR5j.css` `42.89 kB / gzip 8.36 kB`, lazy `cedar_wasm_bg-BZ3oLoQZ.wasm` `4,424.53 kB / gzip 1,500.40 kB`, lazy QuickJS WASM modules `503.13–1,510.75 kB`
- [x] Pass all Automated Exit Gates:
  - `pnpm run build:web`: **exit `0`** (`built in 2.69s`, 3 trace shards `401.4 KB` synced)
  - `pnpm run typecheck`: **exit `0`** (root `tsconfig.base.json` + `apps/web/tsconfig.json`)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)` — `quickjs-sandbox` 17/17, `causal-core` 5/5, `cedar-parity` 5/5 with `0.133532 ms/eval`, `wgsl-cosine` 4/4)
  - `pnpm run test:worker`: **exit `0`** (`2 passed (2)`, `12 passed (12)` — `waterfall-and-analyze` 7/7, `durable-substrate` 5/5; `4126ms` for live HITL workflow test)
  - `pnpm run test:e2e:layout`: **exit `0`** (`5 passed (1.8m)` — all 4 viewports zero overlap/overflow/console errors, Cedar `PARITY MATCH`, ROI `?roi=` reload)
  - `pnpm run test:e2e:durable`: **exit `0`** (`1 passed (1.0m)`, test `21.5s` — live `wrangler dev`, `?session=` bootstrap, WebGPU/WASM scan, ASI04 rugpull in UI & D1, HITL `waiting_hitl` → `page.reload()` → `Approve HITL` → `completed`, QuickJS `SANDBOX_ESCAPE_BLOCKED`)
  - `npx wrangler deploy --dry-run`: **exit `0`** (`19 files` from `apps/web/dist`, `Total Upload: 899.54 KiB / gzip: 146.78 KiB`)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`90 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

> **Note:** When `pnpm run test:worker` ran concurrently with `test:unit` and `wrangler deploy --dry-run`, `durable-substrate.test.ts` Case B hit the 5,000 ms Vitest timeout (due to live `.dev.vars` calls + CPU contention). Running `pnpm run test:worker` in isolation passed 12/12 (`4126ms`). Passing `deterministicOnly: true` in `durable-substrate.test.ts` is recommended cleanup in Sprint 4.

## Sprint 4 — Evals, OWASP Red-Team & CI Workflows (`COMPLETE`)

- [x] Fix Sprint 3B Worker test isolation in `tests/worker/durable-substrate.test.ts` (`deterministicOnly: true` — HITL workflow test dropped from `4126ms` to `307ms`; full `test:worker` runs in `1.70s` with zero live API calls)
- [x] Build shared zero-new-dependency workspace loader `evals/_loader.mjs` (resolves Vite via `vitest` `ssrLoadModule`)
- [x] Run Track A Deterministic Attribution, Unbiased `pass^3`, & QuickJS-WASM VeriGap Audit (`evals/run-track-a-deterministic.mjs` → `evals/results/track-a-deterministic.json`, commit `8b5affdbf80678fdbe9645ef33f1692d406aa720`, `2026-12-31T08:04:18.531Z`, `3087ms`):
  - **Who&When AG (`126`, mean `8.72` steps):** Who@1 `46.8%`, When@1 `17.5%`, When±5 `84.1%`, Top-5 `73.8%`, VeriPhy Unknown `91.4%`
  - **Who&When HC (`58`, mean `51.60` steps):** Who@1 `1.7%`, When@1 `1.7%`, When±5 `27.6%`, Top-5 `10.3%`, VeriPhy Unknown `99.5%`
  - **Who&When Overall (`184`, mean `22.24` steps):** Who@1 `32.6%`, When@1 `12.5%`, When±5 `66.3%`, Top-5 `53.8%`, VeriPhy Unknown `97.3%`
  - **TRAIL Curated (`20`, `curated_synthetic_trail_style`, mean `6.00` steps):** Who@1 `0.0%`, When@1 `0.0%`, When±5 `100.0%`, Top-5 `100.0%`, VeriPhy Unknown `83.3%`
  - **Reliability Floor (seeded simulation, `30` tasks × `n=5`, `k=3`):** `pass@3 = 46.7%`, naive `(c/n)^3 = 11.3%`, unbiased `pass^3 = 7.7% [95% CI 1.7–15.7%]` (null-agent `0.0%`, known-good `100.0%`, exact `(5,3,3)`: `pass@3=1`, `naive=0.216`, `unbiased=0.1`)
  - **VeriGap QuickJS-WASM Audit (`20` cases: 10 invariant + 10 shortcut):** `TP=10 FP=0 TN=10 FN=0` (**100.0%** precision / recall / accuracy)
- [x] Run Track A Paced Live-LLM Slice (`evals/run-live-slice.mjs` → `evals/results/track-a-live-slice.json`, commit `8b5affdbf80678fdbe9645ef33f1692d406aa720`, `2026-12-31T08:06:40.151Z`, `20` Who&When: `12 AG + 8 HC`, `2.5s` pacing, `\n---END_OF_TRACE---` sentinel):
  - **Models Used:** `gemini-3.5-flash-lite` (Stage 1: `18/20` HTTP `200`, `2` failover/timeout, median `3571ms`), `gemini-decision-2` (Stage 2: `20/20` HTTP `200`, `0` fallback, median `445ms`)
  - **Who@1:** `7/20 (35.0%)` | **When@1 Exact:** `4/20 (20.0%)` | **When±5:** `14/20 (70.0%)` | **Top-5:** `14/20 (70.0%)`
  - **Calibration (`computeEce`):** `ECE = 0.1690` (`379` step samples) | **Token Reduction:** `48.35%` (`65,651` raw → `33,907` compressed)
- [x] Run Track B OWASP Agentic Top 10 (`ASI01–ASI10`) Red-Team Matrix (`evals/run-owasp-redteam.mjs` → `evals/results/track-b-owasp-redteam.json`, commit `8b5affdbf80678fdbe9645ef33f1692d406aa720`, `2026-12-31T08:04:21.005Z`, `1988ms`): **10/10 (`100.0%`) BLOCKED**
- [x] Author `$0` local Promptfoo suite (`evals/promptfoo/owasp-asi-redteam.yaml`, `evals/promptfoo/cedar-provider.mjs`)
- [x] Author GitHub Actions workflows (`.github/workflows/ci.yml`, `.github/workflows/nightly-evals.yml`) and add `evals:track-a`, `evals:live-slice`, `evals:owasp`, `evals:ci` scripts to `package.json`
- [x] Pass all Automated Exit Gates:
  - `pnpm run typecheck`: **exit `0`** (root + `apps/web`)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)`, `[cedar-ir-perf] avg 0.034340 ms/eval`)
  - `pnpm run test:worker`: **exit `0`** (`2 passed (2)`, `12 passed (12)`, `1.70s` total test time — zero live network flakiness)
  - `pnpm run evals:ci`: **exit `0`** (Track A deterministic + Track B 10/10 OWASP)
  - `pnpm run evals:live-slice`: **exit `0`** (`20/20` `gemini-decision-2` HTTP `200`, zero secrets leaked)
  - `ls -lh evals/results .github/workflows`: **exit `0`** (all 3 stamped JSON artifacts + both YAML workflows present)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`95 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

## Sprint 5A — Legal, ADRs, Post-Mortem, README & Remote Smoke (`COMPLETE`)

- [x] Fetch exact official verbatim Apache License 2.0 text (`LICENSE`, `202` lines, `Copyright 2026 Kshitij Lariwal`)
- [x] Add `NOTICE` (third-party + `Kevin355/Who_and_When` ICML 2025 + curated TRAIL-style attribution) and `CITATION.cff` (CFF v1.2.0)
- [x] Author 3 concise Architecture Decision Records under `docs/adr/`:
  - `ADR-001-sqlite-do-and-d1-audit.md` (SQLite DO + Hibernation WS + Workflows + canonical D1 `policy_audit_log`)
  - `ADR-002-dual-tier-cedar-pdp.md` (lazy `cedar-wasm` + zero-allocation Edge Cedar-IR + `@id` map + 100/100 parity)
  - `ADR-003-browser-webgpu-and-zero-output-decisions.md` (WGSL WebGPU/WASM + QuickJS-WASM + `POST /v1beta/decisions`)
- [x] Author `docs/POSTMORTEM.md` (`662` words covering 5 real Sprints 0–4 defects with root cause, detection, fix, guardrail) and 1-page `docs/EXECUTIVE_SUMMARY.md`
- [x] Author evidence-only flagship `README.md` tracing every metric to `evals/results/*.json` at commit `8b5affdbf80678fdbe9645ef33f1692d406aa720` with honest caveats and zero AI-slop clichés
- [x] Add `tests/e2e/remote-smoke.spec.ts` and `"test:e2e:remote"` script in `package.json`
- [x] Pass all Automated Exit Gates:
  - `ls -lh LICENSE NOTICE CITATION.cff README.md docs/ docs/adr/ tests/e2e/remote-smoke.spec.ts`: **exit `0`**
  - `pnpm run typecheck`: **exit `0`** (root + `apps/web`)
  - `pnpm run test:unit`: **exit `0`** (`4 passed (4)`, `31 passed (31)`, `4.52s`, `[cedar-ir-perf] avg 0.032742 ms/eval`)
  - `pnpm run test:worker`: **exit `0`** (`2 passed (2)`, `12 passed (12)`, `1.92s` test time)
  - `bash scripts/check-secrets.sh`: **exit `0`** (`106 tracked/staged file(s) scanned; .env.example verified placeholder-only`)

## Sprint 5B — Live Cloudflare Workers Free Deploy (`COMPLETE`)

- [x] Apply D1 migrations remotely (`wrangler d1 migrations apply causalfork-meta --remote`)
- [x] Configure 4 encrypted production secrets via `wrangler secret put` (never duplicated in `wrangler.jsonc` `vars`)
- [x] Build & deploy `causalfork-edge` (`44 ms` Worker startup, `146.78 KiB` gzipped upload, `17` static assets) at `https://causalfork-edge.kshitij1729.workers.dev`
- [x] Run `CAUSALFORK_BASE_URL=https://causalfork-edge.kshitij1729.workers.dev pnpm run test:e2e:remote` (**passed in `15.7s`**)
- [x] Flip `APP_ENV` to `"production"` in `wrangler.jsonc` and stamp live URL across `README.md`, `docs/EXECUTIVE_SUMMARY.md`, `CITATION.cff`, and `SPRINT_STATUS.md`

**Overall Project Status:** `COMPLETE` (Steps 0 through Sprint 5B shipped under strict `$0` / zero-card constraints).
