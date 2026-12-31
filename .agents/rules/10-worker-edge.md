---
trigger: glob
globs: "src/worker/**, packages/cedar-ir/**, wrangler.jsonc"
---

# Worker & Edge Invariants (`CausalFork`)

Apply these rules whenever editing Edge Worker code, Cedar-IR evaluation, or `wrangler.jsonc`.

## 1. CPU Budget & Compute Offloading
- Target active HTTP Worker CPU time `< 3 ms` (hard platform cap `10 ms`).
- Never run heavy graph, AE-SCM, DTMC, or `pass^k` computations synchronously inside HTTP request handlers; offload to the browser Web Worker or chunked Cloudflare Workflow steps.

## 2. Durable Objects (SQLite + Hibernation)
- Use the WebSocket Hibernation API exclusively (`ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`).
- Zero `setInterval` timers anywhere inside Durable Objects.
- Declare SQLite-backed Durable Objects using `new_sqlite_classes` in `wrangler.jsonc` migrations. Never rename or remove an already-migrated class tag without a valid migration entry.

## 3. Workflows & Human-in-the-Loop
- Implement asynchronous approval gates in `CounterfactualReplayWorkflow` using `step.waitForEvent`.
- Keep every Workflow step idempotent and bounded so retries are safe.

## 4. `wrangler.jsonc` Safety
- Never define the same key in both `vars` and encrypted `secrets`.
- Never set `run_worker_first` on static asset paths.

## 5. Dual-Tier Cedar PDP Parity
- Edge Worker evaluates compiled, zero-allocation Cedar-IR (`packages/cedar-ir/`).
- Every change to policies, schema, or IR evaluator must preserve 100% CI parity with authoritative `@cedar-policy/cedar-wasm` (`r.type === "success" && r.validationErrors.length === 0`).

## 6. `gemini-decision-2` EOF Guard & TPM Cap
- Always append `\n---END_OF_TRACE---` to long plain-text inputs sent to `gemini-decision-2`.
- Compress traces via Stage 1 triples before scoring to stay within the 50K TPM cap.

## 7. Append-Only Audit Writes
- Write `policy_audit_log` canonically to D1 (`META_DB`) so DO SQLite PITR rollbacks cannot delete security block records.
