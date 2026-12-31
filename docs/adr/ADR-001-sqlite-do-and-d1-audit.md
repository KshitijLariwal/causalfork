# ADR-001: SQLite Durable Objects and Canonical D1 Audit Ledger

- **Status:** Accepted
- **Date:** 2026-12-31
- **Scope:** `src/worker/do/TraceSessionDO.ts`, `src/worker/workflows/CounterfactualReplayWorkflow.ts`, `migrations/0001_init.sql`, `migrations/0002_response_cache.sql`

## Context

CausalFork stores per-session multi-agent trajectories, speculative counterfactual branches, full-text step search indexes, mid-session tool manifest pins, and asynchronous human-in-the-loop (HITL) approval gates. Every storage choice had to satisfy two constraints:

1. **Strict `$0` / Zero-Card Footprint:** No payment card on file. That rules out Cloudflare R2, GCP/AWS/Azure paid tiers, and any managed service with billing friction. Supabase Free pauses inactive databases after 7 days, which breaks a live portfolio workbench.
2. **OWASP ASI10 Append-Only Audit Survival:** Branch rollbacks and time-travel debugging must rewind mutable workspace state without erasing prior security deny decisions.

## Decision

1. **SQLite-Backed Durable Objects (`TraceSessionDO`)** hold mutable per-session state:
   - `branches`, `trace_steps`, `causal_edges`, `manifest_pins`, `pending_hitl`, and `trace_steps_fts` (`fts5`).
   - WebSockets use the **Hibernation API exclusively** (`ctx.acceptWebSocket`, `setWebSocketAutoResponse("ping", "pong")`, `webSocketMessage`, `webSocketClose`) with zero `setInterval` timers, allowing idle sessions (including those waiting on HITL approval) to hibernate at `0 GB-s` duration cost.
   - Branch creation records a SQLite PITR bookmark via `ctx.storage.getCurrentBookmark()` (falling back cleanly in local simulators if unavailable).
2. **Cloudflare Workflows (`CounterfactualReplayWorkflow`)** coordinate durable replay and HITL pause/resume using `step.do(...)` and `step.waitForEvent("hitl-approval", { timeout: "24 hours" })`.
3. **Cloudflare D1 (`META_DB`)** is the **canonical, append-only store** for:
   - `policy_audit_log` (every Cedar-IR permit/forbid decision, written outside Durable Object SQLite)
   - `ingest_idempotency` (SHA-256 payload conflict detection)
   - `sessions_index`
   - `quota_ledger` (Pacific `08:00 UTC` and `00:00 UTC` provider windows)
   - `response_cache` (`cache_hit: true` returned only on real non-expired D1 hits)

## Consequences

- **Positive:**
  - Rolling back a branch rewinds `trace_steps` in `TraceSessionDO` while `META_DB.policy_audit_log` retains 100% of prior security blocks (verified in `tests/worker/durable-substrate.test.ts` and `evals/results/track-b-owasp-redteam.json`, ASI10).
  - Pending HITL gates (`waiting_hitl` + exact `proposedArgsSha256`) survive full browser reloads and idle DO hibernation (verified in `tests/e2e/durable-lifecycle.spec.ts`).
  - Zero paid storage bindings (`R2` absent from `wrangler.jsonc`).
- **Trade-offs:**
  - Every security decision performs a D1 write alongside DO state updates, adding modest I/O latency outside the synchronous CPU budget.
  - Cross-session analytics require D1 queries (`sessions_index`, `policy_audit_log`) rather than scanning individual Durable Objects.
