CREATE TABLE IF NOT EXISTS _factory_migrations (
  id TEXT PRIMARY KEY,
  applied_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  stream TEXT NOT NULL,
  version INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  actor TEXT,
  created_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS events_stream_version_idx ON events (stream, version);
CREATE INDEX IF NOT EXISTS events_type_seq_idx ON events (type, seq);
CREATE INDEX IF NOT EXISTS events_created_at_idx ON events (created_at_ms);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_url TEXT,
  repo TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  stage TEXT NOT NULL,
  stage_cause TEXT,
  stage_at_ms INTEGER NOT NULL,
  active_attempt INTEGER NOT NULL DEFAULT 1,
  branch TEXT NOT NULL,
  driver TEXT,
  driver_since_ms INTEGER,
  dismissed_item TEXT,
  open_question_json TEXT,
  stop_reason TEXT,
  pr_number INTEGER,
  pr_url TEXT,
  pr_head_sha TEXT,
  ci_state TEXT NOT NULL DEFAULT 'none',
  checks_json TEXT,
  revert_status TEXT,
  revert_reason TEXT,
  commands_unpushed INTEGER NOT NULL DEFAULT 0,
  claimed_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER,
  archived_at_ms INTEGER,
  updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_source_ext_idx ON jobs (source, external_id);
CREATE INDEX IF NOT EXISTS jobs_stage_idx ON jobs (stage);
CREATE INDEX IF NOT EXISTS jobs_repo_idx ON jobs (repo);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  branch TEXT NOT NULL,
  sandbox_id TEXT,
  snapshot_id TEXT,
  sandbox_state TEXT NOT NULL DEFAULT 'none',
  pr_number INTEGER,
  pr_url TEXT,
  head_sha TEXT,
  evidence_json TEXT,
  checks_status TEXT,
  checks_passed INTEGER NOT NULL DEFAULT 0,
  checks_total INTEGER NOT NULL DEFAULT 0,
  awake_windows_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS attempts_job_n_idx ON attempts (job_id, attempt);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  n INTEGER NOT NULL,
  kind TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  outcome TEXT,
  session_id TEXT,
  run_id TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  prompt_note TEXT,
  assessment_json TEXT,
  error TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd TEXT,
  started_at_ms INTEGER NOT NULL,
  ended_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS turns_job_idx ON turns (job_id, attempt, n);

CREATE TABLE IF NOT EXISTS commands (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  command TEXT NOT NULL,
  status TEXT NOT NULL,
  exit_code INTEGER,
  output TEXT NOT NULL DEFAULT '',
  actor TEXT,
  created_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS commands_job_idx ON commands (job_id, created_at_ms);

CREATE TABLE IF NOT EXISTS merges (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  main_before_sha TEXT,
  via TEXT NOT NULL,
  watch_state TEXT NOT NULL DEFAULT 'watching',
  revert_pr_number INTEGER,
  revert_reason TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS job_wakes (
  job_id TEXT PRIMARY KEY,
  wake_at_ms INTEGER NOT NULL,
  kicked_at_ms INTEGER,
  reason TEXT NOT NULL DEFAULT 'hint'
);

CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY,
  task_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  args_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','running','succeeded','failed','canceled')),
  attempt INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  timeout_seconds INTEGER NOT NULL DEFAULT 3600,
  run_after_ms INTEGER NOT NULL,
  worker_id TEXT,
  lease_until_ms INTEGER,
  cancel_requested_at_ms INTEGER,
  result_json TEXT,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS task_runs_pending_idx ON task_runs (status, run_after_ms, created_at_ms);
CREATE INDEX IF NOT EXISTS task_runs_lease_idx ON task_runs (status, lease_until_ms);

CREATE TABLE IF NOT EXISTS scheduler_locks (
  name TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  lease_until_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  sealed_value TEXT NOT NULL,
  allow_in_checks INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_settings (
  id TEXT PRIMARY KEY,
  default_harness TEXT NOT NULL DEFAULT 'claude',
  default_model TEXT,
  max_in_flight INTEGER NOT NULL DEFAULT 4,
  compute_usd_per_hour TEXT NOT NULL DEFAULT '0.15',
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS repos (
  full_name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  autonomy TEXT NOT NULL DEFAULT 'merge_when_confident',
  require_review INTEGER NOT NULL DEFAULT 0,
  default_harness TEXT,
  default_model TEXT,
  max_in_flight INTEGER,
  onboarding_status TEXT NOT NULL DEFAULT 'pending',
  onboarding_pr_url TEXT,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  warm_key TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_recipes (
  repo TEXT PRIMARY KEY,
  recipe_id TEXT,
  warm_key TEXT,
  found INTEGER NOT NULL DEFAULT 0,
  checked_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS base_snapshots (
  id TEXT PRIMARY KEY,
  script_hash TEXT NOT NULL,
  image_tag TEXT,
  status TEXT NOT NULL,
  lease_owner TEXT,
  lease_at_ms INTEGER,
  error TEXT,
  duration_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS warm_snapshots (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  warm_key TEXT NOT NULL,
  image_tag TEXT,
  status TEXT NOT NULL,
  lease_owner TEXT,
  lease_at_ms INTEGER,
  error TEXT,
  duration_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS heartbeats (
  name TEXT PRIMARY KEY,
  at_ms INTEGER NOT NULL,
  detail_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS github_app (
  id TEXT PRIMARY KEY,
  app_id INTEGER NOT NULL,
  slug TEXT NOT NULL,
  html_url TEXT NOT NULL,
  owner_login TEXT NOT NULL,
  client_id TEXT NOT NULL,
  installation_id INTEGER,
  sealed_secrets TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS harness_connections (
  harness TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  sealed_credential TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS source_connections (
  kind TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  sealed_secrets TEXT,
  cursor TEXT,
  last_poll_at_ms INTEGER,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_connections (
  kind TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  sealed_secrets TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_notifications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  chat_kind TEXT NOT NULL,
  external_ref_json TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pruned_jobs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  title TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  stage TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  pr_number INTEGER,
  pr_url TEXT,
  stop_reason TEXT,
  awake_json TEXT NOT NULL DEFAULT '[]',
  awake_until_ms INTEGER,
  claimed_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER,
  archived_at_ms INTEGER,
  pruned_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pruned_turns (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  n INTEGER NOT NULL,
  kind TEXT NOT NULL,
  repo TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  outcome TEXT,
  started_at_ms INTEGER NOT NULL,
  ended_at_ms INTEGER,
  cost_usd TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS retention_cursor (
  id TEXT PRIMARY KEY,
  after_at_ms INTEGER NOT NULL,
  after_job_id TEXT NOT NULL
);
