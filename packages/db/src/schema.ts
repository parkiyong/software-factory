import { integer, sqliteTable, text, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const events = sqliteTable(
  "events",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    stream: text("stream").notNull(),
    version: integer("version").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    actor: text("actor"),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  (t) => [
    uniqueIndex("events_stream_version_idx").on(t.stream, t.version),
    index("events_type_seq_idx").on(t.type, t.seq),
    index("events_created_at_idx").on(t.createdAtMs),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull().unique(),
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    sourceUrl: text("source_url"),
    repo: text("repo").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    harness: text("harness").notNull(),
    model: text("model"),
    stage: text("stage").notNull(),
    stageCause: text("stage_cause"),
    stageAtMs: integer("stage_at_ms").notNull(),
    activeAttempt: integer("active_attempt").notNull().default(1),
    branch: text("branch").notNull(),
    driver: text("driver"),
    driverSinceMs: integer("driver_since_ms"),
    dismissedItem: text("dismissed_item"),
    openQuestionJson: text("open_question_json"),
    stopReason: text("stop_reason"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    prHeadSha: text("pr_head_sha"),
    ciState: text("ci_state").notNull().default("none"),
    checksJson: text("checks_json"),
    revertStatus: text("revert_status"),
    revertReason: text("revert_reason"),
    commandsUnpushed: integer("commands_unpushed").notNull().default(0),
    claimedAtMs: integer("claimed_at_ms").notNull(),
    finishedAtMs: integer("finished_at_ms"),
    archivedAtMs: integer("archived_at_ms"),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  (t) => [
    uniqueIndex("jobs_source_ext_idx").on(t.source, t.externalId),
    index("jobs_stage_idx").on(t.stage),
    index("jobs_repo_idx").on(t.repo),
  ],
);

export const attempts = sqliteTable(
  "attempts",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull(),
    attempt: integer("attempt").notNull(),
    branch: text("branch").notNull(),
    sandboxId: text("sandbox_id"),
    snapshotId: text("snapshot_id"),
    sandboxState: text("sandbox_state").notNull().default("none"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    headSha: text("head_sha"),
    evidenceJson: text("evidence_json"),
    checksStatus: text("checks_status"),
    checksPassed: integer("checks_passed").notNull().default(0),
    checksTotal: integer("checks_total").notNull().default(0),
    awakeWindowsJson: text("awake_windows_json").notNull().default("[]"),
    note: text("note"),
    createdAtMs: integer("created_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  (t) => [uniqueIndex("attempts_job_n_idx").on(t.jobId, t.attempt)],
);

export const turns = sqliteTable(
  "turns",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull(),
    attempt: integer("attempt").notNull(),
    n: integer("n").notNull(),
    kind: text("kind").notNull(),
    harness: text("harness").notNull(),
    model: text("model"),
    status: text("status").notNull(),
    outcome: text("outcome"),
    sessionId: text("session_id"),
    runId: text("run_id"),
    generation: integer("generation").notNull().default(0),
    promptNote: text("prompt_note"),
    assessmentJson: text("assessment_json"),
    error: text("error"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: text("cost_usd"),
    startedAtMs: integer("started_at_ms").notNull(),
    endedAtMs: integer("ended_at_ms"),
  },
  (t) => [index("turns_job_idx").on(t.jobId, t.attempt, t.n)],
);

export const commands = sqliteTable(
  "commands",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull(),
    attempt: integer("attempt").notNull(),
    command: text("command").notNull(),
    status: text("status").notNull(),
    exitCode: integer("exit_code"),
    output: text("output").notNull().default(""),
    actor: text("actor"),
    createdAtMs: integer("created_at_ms").notNull(),
    finishedAtMs: integer("finished_at_ms"),
  },
  (t) => [index("commands_job_idx").on(t.jobId, t.createdAtMs)],
);

export const merges = sqliteTable("merges", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  attempt: integer("attempt").notNull(),
  prNumber: integer("pr_number").notNull(),
  sha: text("sha").notNull(),
  headSha: text("head_sha").notNull(),
  mainBeforeSha: text("main_before_sha"),
  via: text("via").notNull(),
  watchState: text("watch_state").notNull().default("watching"),
  revertPrNumber: integer("revert_pr_number"),
  revertReason: text("revert_reason"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const jobWakes = sqliteTable("job_wakes", {
  jobId: text("job_id").primaryKey(),
  wakeAtMs: integer("wake_at_ms").notNull(),
  kickedAtMs: integer("kicked_at_ms"),
  reason: text("reason").notNull().default("hint"),
});

export const taskRuns = sqliteTable(
  "task_runs",
  {
    id: text("id").primaryKey(),
    taskName: text("task_name").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    argsJson: text("args_json").notNull(),
    status: text("status").notNull(),
    attempt: integer("attempt").notNull().default(0),
    maxRetries: integer("max_retries").notNull().default(3),
    timeoutSeconds: integer("timeout_seconds").notNull().default(3600),
    runAfterMs: integer("run_after_ms").notNull(),
    workerId: text("worker_id"),
    leaseUntilMs: integer("lease_until_ms"),
    cancelRequestedAtMs: integer("cancel_requested_at_ms"),
    resultJson: text("result_json"),
    lastError: text("last_error"),
    createdAtMs: integer("created_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  (t) => [
    index("task_runs_pending_idx").on(t.status, t.runAfterMs, t.createdAtMs),
    index("task_runs_lease_idx").on(t.status, t.leaseUntilMs),
  ],
);

export const schedulerLocks = sqliteTable("scheduler_locks", {
  name: text("name").primaryKey(),
  ownerId: text("owner_id").notNull(),
  leaseUntilMs: integer("lease_until_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const secrets = sqliteTable("secrets", {
  id: text("id").primaryKey(), // e.g. "repo:acme/app:NPM_TOKEN"
  scope: text("scope").notNull(),
  name: text("name").notNull(),
  sealedValue: text("sealed_value").notNull(),
  allowInChecks: integer("allow_in_checks").notNull().default(0),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const workspaceSettings = sqliteTable("workspace_settings", {
  id: text("id").primaryKey(), // "default"
  defaultHarness: text("default_harness").notNull().default("claude"),
  defaultModel: text("default_model"),
  maxInFlight: integer("max_in_flight").notNull().default(4),
  computeUsdPerHour: text("compute_usd_per_hour").notNull().default("0.15"),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const repos = sqliteTable("repos", {
  fullName: text("full_name").primaryKey(),
  enabled: integer("enabled").notNull().default(1),
  autonomy: text("autonomy").notNull().default("merge_when_confident"),
  requireReview: integer("require_review").notNull().default(0),
  defaultHarness: text("default_harness"),
  defaultModel: text("default_model"),
  maxInFlight: integer("max_in_flight"),
  onboardingStatus: text("onboarding_status").notNull().default("pending"),
  onboardingPrUrl: text("onboarding_pr_url"),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const recipes = sqliteTable("recipes", {
  id: text("id").primaryKey(),
  repo: text("repo").notNull(),
  sha: text("sha").notNull(),
  rawJson: text("raw_json").notNull(),
  warmKey: text("warm_key").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
});

export const repoRecipes = sqliteTable("repo_recipes", {
  repo: text("repo").primaryKey(),
  recipeId: text("recipe_id"),
  warmKey: text("warm_key"),
  found: integer("found").notNull().default(0),
  checkedAtMs: integer("checked_at_ms").notNull(),
});

export const baseSnapshots = sqliteTable("base_snapshots", {
  id: text("id").primaryKey(),
  scriptHash: text("script_hash").notNull(),
  imageTag: text("image_tag"),
  status: text("status").notNull(),
  leaseOwner: text("lease_owner"),
  leaseAtMs: integer("lease_at_ms"),
  error: text("error"),
  durationMs: integer("duration_ms"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const warmSnapshots = sqliteTable("warm_snapshots", {
  id: text("id").primaryKey(),
  repo: text("repo").notNull(),
  warmKey: text("warm_key").notNull(),
  imageTag: text("image_tag"),
  status: text("status").notNull(),
  leaseOwner: text("lease_owner"),
  leaseAtMs: integer("lease_at_ms"),
  error: text("error"),
  durationMs: integer("duration_ms"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const heartbeats = sqliteTable("heartbeats", {
  name: text("name").primaryKey(),
  atMs: integer("at_ms").notNull(),
  detailJson: text("detail_json").notNull(),
});

export const githubApp = sqliteTable("github_app", {
  id: text("id").primaryKey(), // "default"
  appId: integer("app_id").notNull(),
  slug: text("slug").notNull(),
  htmlUrl: text("html_url").notNull(),
  ownerLogin: text("owner_login").notNull(),
  clientId: text("client_id").notNull(),
  installationId: integer("installation_id"),
  sealedSecrets: text("sealed_secrets").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
});

export const harnessConnections = sqliteTable("harness_connections", {
  harness: text("harness").primaryKey(),
  method: text("method").notNull(),
  sealedCredential: text("sealed_credential").notNull(),
  status: text("status").notNull().default("connected"),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const sourceConnections = sqliteTable("source_connections", {
  kind: text("kind").primaryKey(),
  enabled: integer("enabled").notNull().default(1),
  configJson: text("config_json").notNull(),
  sealedSecrets: text("sealed_secrets"),
  cursor: text("cursor"),
  lastPollAtMs: integer("last_poll_at_ms"),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const chatConnections = sqliteTable("chat_connections", {
  kind: text("kind").primaryKey(),
  mode: text("mode").notNull(), // "outbound_webhook" | "bot"
  enabled: integer("enabled").notNull().default(1),
  configJson: text("config_json").notNull(),
  sealedSecrets: text("sealed_secrets").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const chatNotifications = sqliteTable("chat_notifications", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  kind: text("kind").notNull(),
  chatKind: text("chat_kind").notNull(),
  externalRefJson: text("external_ref_json"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const prunedJobs = sqliteTable("pruned_jobs", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  externalId: text("external_id").notNull(),
  repo: text("repo").notNull(),
  title: text("title").notNull(),
  harness: text("harness").notNull(),
  model: text("model"),
  stage: text("stage").notNull(),
  attempts: integer("attempts").notNull(),
  prNumber: integer("pr_number"),
  prUrl: text("pr_url"),
  stopReason: text("stop_reason"),
  awakeJson: text("awake_json").notNull().default("[]"),
  awakeUntilMs: integer("awake_until_ms"),
  claimedAtMs: integer("claimed_at_ms").notNull(),
  finishedAtMs: integer("finished_at_ms"),
  archivedAtMs: integer("archived_at_ms"),
  prunedAtMs: integer("pruned_at_ms").notNull(),
});

export const prunedTurns = sqliteTable("pruned_turns", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  attempt: integer("attempt").notNull(),
  n: integer("n").notNull(),
  kind: text("kind").notNull(),
  repo: text("repo").notNull(),
  harness: text("harness").notNull(),
  model: text("model"),
  outcome: text("outcome"),
  startedAtMs: integer("started_at_ms").notNull(),
  endedAtMs: integer("ended_at_ms"),
  costUsd: text("cost_usd"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
});

export const retentionCursor = sqliteTable("retention_cursor", {
  id: text("id").primaryKey(), // "retention"
  afterAtMs: integer("after_at_ms").notNull(),
  afterJobId: text("after_job_id").notNull(),
});
