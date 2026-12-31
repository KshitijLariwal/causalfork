-- CausalFork response cache for deterministic replay / live LLM deduplication.
-- cache_hit: true may ONLY be returned when a non-expired row is served from this table.

CREATE TABLE IF NOT EXISTS response_cache (
  cache_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_response_cache_expires
  ON response_cache (expires_at);
