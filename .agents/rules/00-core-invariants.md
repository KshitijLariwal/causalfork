---
trigger: always_on
---

# Core Invariants (`CausalFork`)

These rules apply unconditionally to every file and task in this repository.

## 1. Strict \$0 / Zero-Card Ban List
- **Allowed:** Cloudflare Workers Free, Workers Static Assets, SQLite Durable Objects (WebSocket Hibernation API), Cloudflare Workflows, D1 (`META_DB`), optional Vectorize (with DO FTS5 fallback), Workers AI (10K Neurons/day cap), Google AI Studio Free, OpenRouter `:free`, Groq Free.
- **Permanently forbidden:** Cloudflare R2, Dynamic Workers, Zero Trust, Hugging Face Inference API/Spaces, Cerebras, GCP/AWS/Azure paid billing, Supabase Free, Vercel Hobby.

## 2. Secret Hygiene
- Never write real API keys, tokens, account IDs, or private keys into any tracked file, test fixture, log, or error message.
- Keep `.env.example` strictly placeholder-only using `REPLACE_WITH_...` values.
- Never duplicate `vars` and encrypted `secrets` with the same name in `wrangler.jsonc`.
- Run `bash scripts/check-secrets.sh` before every commit and sprint close.

## 3. Defensive LLM Output Handling
- Strip markdown code fences (```` ```json ```` / ```` ``` ````) defensively before calling `JSON.parse`.
- Validate every LLM JSON response through a Zod `.strict()` schema.
- Sanitize error diagnostics before returning them to clients; never expose raw stack traces, Authorization headers, or API keys.

## 4. Append-Only Audit Invariant (OWASP ASI10)
- `policy_audit_log` MUST be written canonically to D1 (`META_DB`), never solely to Durable Object SQLite, so PITR bookmark rollbacks can never erase security block history.

## 5. Honest UI Provenance Badges
- Badges must strictly match runtime provenance: `Precomputed Baseline`, `Server Cache Hit` (only when `cache_hit === true`), `WebGPU Live`, `WASM Fallback`, `Live API`, `BYOK`.
- Never claim a live call or cache hit that did not occur. Disable custom live prompt controls when in static replay mode.
