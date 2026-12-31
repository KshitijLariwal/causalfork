# CausalFork — AGENTS.md (Single Source of Truth)

**Project Identity:** `CausalFork` — Zero-cost, live-deployed causal multi-agent failure debugger and durable governance workbench.

This file is the canonical engineering contract for all agents and contributors working in this repository. Read this file and [SPRINT_STATUS.md](./SPRINT_STATUS.md) completely before modifying code.

---

## 1. Strict \$0 / Zero-Card Constraints

### Allowed Cloud & Inference Providers
- **Compute & Storage:** Cloudflare Workers Free, Workers Static Assets, SQLite Durable Objects (WebSocket Hibernation API only; zero `setInterval`), Cloudflare Workflows, D1 (`META_DB`), optional Vectorize (must gracefully fall back to DO FTS5).
- **Inference:** Workers AI (10,000 Neurons/day hard cap), Google AI Studio Free tier, OpenRouter `:free` tier models, Groq Free tier.

### Permanently Forbidden Services
- Cloudflare R2
- Cloudflare Dynamic Workers
- Cloudflare Zero Trust
- Hugging Face Inference API / Spaces
- Cerebras
- GCP / AWS / Azure paid billing accounts
- Supabase Free
- Vercel Hobby

### Platform Configuration Guards
- Never duplicate `vars` and encrypted `secrets` with the same name in `wrangler.jsonc`.
- Never set `run_worker_first` on static asset paths.
- Use `new_sqlite_classes` migrations for all SQLite-backed Durable Objects.
- Never commit real API keys, tokens, account IDs, or private keys. Use `.dev.vars` locally (gitignored) and `wrangler secret put` in production.

---

## 2. Architecture & Security Invariants

1. **Worker CPU Budget:** Active Worker HTTP CPU budget target is `< 3 ms` (hard platform cap `10 ms`). Heavy graph, AE-SCM, DTMC, or `pass^k` computations must run in a browser Web Worker or chunked Cloudflare Workflow steps—never synchronously inside HTTP handlers.
2. **Durable Object Lifecycle:** Use the WebSocket Hibernation API exclusively (`ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`). Zero `setInterval` timers.
3. **Dual-Tier Cedar PDP:**
   - `@cedar-policy/cedar-wasm` is authoritative in the browser Cedar Lab and CI. Always verify `r.type === "success" && r.validationErrors.length === 0`.
   - The Edge Worker evaluates compiled, zero-allocation Cedar-IR (`packages/cedar-ir/`) with 100% CI parity against `cedar-wasm`.
4. **Append-Only Audit Invariant (OWASP ASI10):** `policy_audit_log` is written canonically to D1 (`META_DB`) so Durable Object SQLite PITR bookmark rollbacks can never erase security block history.
5. **`gemini-decision-2` EOF Guard:** Always append `\n---END_OF_TRACE---` to long plain-text inputs, and compress traces via Stage 1 triples before scoring to respect the 50K TPM cap.
6. **Provider Rules:** `gemini-decision-2` MUST call `POST /v1beta/decisions` (never `generateContent`). The generative waterfall MUST treat `503` and request timeouts as immediate failover triggers alongside `429`.
7. **Defensive LLM Output Parsing:** All LLM JSON outputs must strip markdown code fences defensively and validate through Zod `.strict()`. Sanitize all error diagnostics—never leak API keys, Authorization headers, or raw stack traces to clients.
8. **Client ML Lazy Loading:** Initial load must render the bundled Who&When baseline in `< 1s` without blocking on ONNX or WASM downloads. Lazy-load WebGPU embeddings, Rampart PII redactor, and QuickJS-WASM on demand with honest provenance badges.

---

## 3. Frontend Layout & Honesty Contract

### Locked Visual Theme
Single locked high-contrast dark developer IDE theme (no marketing fluff, no decorative animations):
- Canvas: `#0B1120`
- Panes: `#111827`
- Borders: `#1E293B` (`1px`)
- Primary ink: `#F8FAFC`
- Secondary ink: `#94A3B8`
- Active accent: `#06B6D4`
- Monospace font for metrics, code, and hashes: `JetBrains Mono`

### 4-Viewport Non-Overlap Contract
- **Desktop (`1440×900`):** `48px` Top Bar + 3-pane horizontal `PanelGroup` — Left `22%` (min `240px`) / Center `48%` (min `440px`) / Right `30%` (min `320px`).
- **Laptop (`1280×720`):** Same 3-pane layout; Bottom Telemetry Drawer closed by default and overlay-docked; React Flow MiniMap hidden below `1360px`; HITL Approval Gate inside a Right Inspector tab (never floating over the DAG).
- **Tablet (`768×1024`):** 2-pane vertical layout.
- **Mobile (`390×844`):** Single stage + `56px` bottom tab bar; all touch targets `>= 44px`; all writable inputs `font-size >= 16px`.

### Layout & DAG Determinism
- Every flex/grid pane must enforce `min-w-0` and `min-h-0` to prevent overflow.
- DAG nodes use deterministic `@dagrejs/dagre` layout with fixed `240×84px` boxes.
- Flip `[data-dag-ready="1"]` only after `fitView` completes.

### Zero Misleading UI States
Badges must strictly reflect actual runtime provenance:
- `Precomputed Baseline`
- `Server Cache Hit` (ONLY when `cache_hit === true`)
- `WebGPU Live`
- `WASM Fallback`
- `Live API`
- `BYOK`

Disable custom live prompt controls when operating in static replay mode.

---

## 4. Folder Ownership Map

| Path | Ownership |
| :--- | :--- |
| `apps/web/` | React 19 + Vite + Tailwind v4 + Web Workers (DAG workbench, Cedar Lab, client ML) |
| `src/worker/` | Cloudflare Worker + `TraceSessionDO` + `CounterfactualReplayWorkflow` |
| `packages/cedar-ir/` | Cedar-IR compiler/evaluator + CI parity tests against `cedar-wasm` |
| `packages/causal-core/` | Shared Zod `.strict()` schemas, AE-SCM, DTMC, TRIAGE, `pass^k` |
| `evals/` | Track A / Track B evaluation harnesses and committed benchmark results |
| `scripts/` | Developer tooling, secret hygiene checks, provider probes |
| `docs/` | Architecture Decision Records (ADRs) and post-mortems |

---

## 5. Verification Gates

- Run `bash scripts/check-secrets.sh` before every commit and sprint close.
- Run headless Playwright overlap, overflow, console-error, and mobile font-size gates across all 4 viewports (`1440×900`, `1280×720`, `768×1024`, `390×844`) for frontend changes.
- Verify Cedar-IR parity against `@cedar-policy/cedar-wasm` in CI whenever policies or the evaluator change.
