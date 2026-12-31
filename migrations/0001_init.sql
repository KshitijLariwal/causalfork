-- CausalFork canonical D1 (META_DB) schema
-- OWASP ASI10: policy_audit_log is append-only in D1 so Durable Object SQLite PITR
-- bookmark rollbacks can never erase security block history.

CREATE TABLE IF NOT EXISTS policy_audit_log (
  audit_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  step_idx INTEGER NOT NULL,
  principal TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('permit', 'forbid')),
  reason_policy_ids TEXT NOT NULL,
  input_sha256 TEXT NOT NULL,
  decided_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_policy_audit_session
  ON policy_audit_log (session_id, decided_at);

CREATE INDEX IF NOT EXISTS idx_policy_audit_branch
  ON policy_audit_log (session_id, branch_id, step_idx);

CREATE TABLE IF NOT EXISTS ingest_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions_index (
  session_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  step_count INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_ledger (
  provider_key TEXT NOT NULL,
  window_date TEXT NOT NULL,
  requests_used INTEGER NOT NULL DEFAULT 0,
  tokens_or_neurons_used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider_key, window_date)
);
