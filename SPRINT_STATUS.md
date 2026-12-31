# CausalFork — Sprint Status

> **Living Board:** Update this file as each step and sprint progresses. Keep verified model slugs strictly backed by live `scripts/probe-providers.mjs` output.

## Overall Progress

| Phase | Status | Summary |
| :--- | :--- | :--- |
| Step 0 — Bootstrap & Guardrails | `COMPLETE` | Repo hygiene, `AGENTS.md`, scoped `.agents/` rules & skills, secret scanner, live provider probe, CF Free bindings |
| Sprint 1 — Foundation & Core Schemas | `COMPLETE` | Monorepo scaffold, `packages/causal-core/`, `packages/cedar-ir/` 100/100 parity, `TraceSessionDO`, `CounterfactualReplayWorkflow`, D1 `META_DB` migration |
| Sprint 2 — Edge Worker & Durable Governance | `NOT STARTED` | `src/worker/`, `TraceSessionDO`, D1 `META_DB` audit log, `CounterfactualReplayWorkflow` |
| Sprint 3 — Dark IDE Workbench & DAG UI | `NOT STARTED` | `apps/web/`, bundled Who&When baseline, deterministic Dagre DAG, 4-viewport layout |
| Sprint 4 — Live Inference, Cedar Lab & Client ML | `NOT STARTED` | Provider routing, `gemini-decision-2` EOF guard, lazy WebGPU/WASM modules, honest badges |
| Sprint 5 — Evals, E2E Gates & Deployment | `NOT STARTED` | Track A/B evals, Playwright 4-viewport overlap gate, live Cloudflare Workers Free deploy |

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

## Sprint 2 — Edge Worker & Durable Governance (`NOT STARTED`)

- [ ] Configure `wrangler.jsonc` (no duplicate `vars`/`secrets`, no `run_worker_first` on static assets)
- [ ] Implement `TraceSessionDO` (SQLite, WebSocket Hibernation API, zero `setInterval`)
- [ ] Implement D1 (`META_DB`) append-only `policy_audit_log` (OWASP ASI10)
- [ ] Implement `CounterfactualReplayWorkflow` with `step.waitForEvent`

## Sprint 3 — Dark IDE Workbench & DAG UI (`NOT STARTED`)

- [ ] Scaffold `apps/web/` (React 19, Vite, Tailwind v4, `#0B1120` dark IDE theme, `JetBrains Mono`)
- [ ] Render bundled Who&When baseline in `< 1s` without blocking on ONNX/WASM
- [ ] Build deterministic `@dagrejs/dagre` DAG (`240×84px` nodes, `[data-dag-ready="1"]` post-`fitView`)
- [ ] Verify 4-viewport non-overlap layout (`1440×900`, `1280×720`, `768×1024`, `390×844`)

## Sprint 4 — Live Inference, Cedar Lab & Client ML (`NOT STARTED`)

- [ ] Wire live provider adapters with fence-stripping, Zod `.strict()`, and `\n---END_OF_TRACE---` sentinel
- [ ] Integrate browser Cedar Lab (`@cedar-policy/cedar-wasm` authoritative check)
- [ ] Lazy-load WebGPU embeddings, Rampart PII redactor, and QuickJS-WASM with honest badges

## Sprint 5 — Evals, E2E Gates & Deployment (`NOT STARTED`)

- [ ] Run Track A/B evaluation harnesses in `evals/` and commit results
- [ ] Pass headless Playwright overlap, overflow, console-error, and mobile font-size gates
- [ ] Deploy to Cloudflare Workers Free and complete final `docs/` post-mortem
