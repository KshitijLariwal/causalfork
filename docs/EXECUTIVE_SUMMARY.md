# CausalFork — Executive Summary

**One-line thesis:** CausalFork is a zero-cost (`$0` / zero-card), live-deployed multi-agent failure debugger and durable governance workbench that attributes root-cause errors, pauses risky mutations behind cryptographic human-in-the-loop (HITL) approvals, and verifies repairs against reward-hacking shortcuts.

---

## Problem

Multi-agent systems fail silently across long tool chains: HTTP `200` schema mutations masquerade as healthy calls, mid-session tool manifests drift (`OWASP ASI04`), persuasive prose bypasses human reviewers (`ASI09`), and naive evaluation suites overestimate reliability by reporting `pass@k` or biased `(c/n)^k` instead of unbiased `pass^k`.

## Architecture & `$0` Footprint

| Plane | Stack | Key Engineering Property |
| :--- | :--- | :--- |
| **Control & Durable State** | Cloudflare Workers Free, SQLite Durable Objects (`TraceSessionDO`), Workflows (`CounterfactualReplayWorkflow`), D1 (`META_DB`) | WebSocket Hibernation (`0 GB-s` idle); append-only `policy_audit_log` in D1 survives DO PITR rollback (`ASI10`) |
| **Policy & Sandbox** | Dual-tier Cedar (`@cedar-policy/cedar-wasm` + zero-allocation Edge Cedar-IR) + QuickJS-WASM (`8 MB` / `256 KB` stack cap) | `100/100` Cedar parity (`0.034 ms/eval` avg); `15/15` QuickJS escape vectors blocked (`ASI05`) |
| **Inference & Client ML** | 5-tier free waterfall (`gemini-3.5-flash-lite`, Workers AI, OpenRouter `:free`, Groq, deterministic) + `gemini-decision-2` + WGSL WebGPU/WASM | Zero-output-token scoring (`445 ms` median, `48.35%` token reduction via ModCue); honest provenance badges |

## Verified Evidence (Commit `8b5affdbf80678fdbe9645ef33f1692d406aa720`)

- **Real Live Slice (`evals/results/track-a-live-slice.json`, 20 Who&When: 12 AG + 8 HC):**
  - `gemini-decision-2`: **20/20 HTTP `200`** (`0` fallbacks, median **`445 ms`**)
  - Token compression: **`48.35%`** (`65,651` raw → `33,907` ModCue tokens)
  - Attribution: **When±5 `14/20 (70.0%)`**, **Top-5 `14/20 (70.0%)`**, **When@1 `4/20 (20.0%)`**, **Who@1 `7/20 (35.0%)`**, **ECE `0.1690`** (`379` steps)
- **Deterministic Benchmark (`evals/results/track-a-deterministic.json`, 184 real Who&When + 20 curated TRAIL-style):**
  - Who&When AG (`126`): **When±5 `84.1%`**, **Top-5 `73.8%`**, **Who@1 `46.8%`**, **When@1 `17.5%`** (zero-LLM baseline)
  - Unbiased `pass^3` vs. `pass@3` (`30` seeded tasks × `n=5, k=3`): **`7.7%`** vs. **`46.7%`** (exact check `(5,3,3)`: `0.1` vs. `1.0`)
  - VeriGap QuickJS-WASM audit (`20` cases): **`10/10 TP`, `10/10 TN`** (`100.0%` precision/recall)
- **Security Red-Team (`evals/results/track-b-owasp-redteam.json`):** **`10/10` (`100.0%`) OWASP Agentic Top 10 (`ASI01–ASI10`) blocked**
- **Verification Gates:** `31/31` unit tests, `12/12` Worker/DO/D1/Workflow tests (`1.70 s`), `5/5` 4-viewport Playwright layout checks, `1/1` live `wrangler dev` HITL reload-survival E2E, `95` files secret-scanned clean

## Links

- Architecture Decisions: [ADR-001](./adr/ADR-001-sqlite-do-and-d1-audit.md) · [ADR-002](./adr/ADR-002-dual-tier-cedar-pdp.md) · [ADR-003](./adr/ADR-003-browser-webgpu-and-zero-output-decisions.md)
- Engineering Post-Mortem: [docs/POSTMORTEM.md](./POSTMORTEM.md)
- Live Production URL: https://causalfork-edge.kshitij1729.workers.dev (`44 ms` Worker startup, `146.78 KiB` gzipped upload, `17` static assets, `test:e2e:remote` passing in `15.7s`)
