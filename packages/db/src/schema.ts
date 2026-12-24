import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const events = pgTable(
  "events",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    stream: text("stream").notNull(),
    version: integer("version").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    actor: text("actor"),
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("events_stream_version_idx").on(t.stream, t.version),
    index("events_type_seq_idx").on(t.type, t.seq),
    index("events_created_at_idx").on(t.createdAtMs),
  ],
);

export const jobs = pgTable(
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
    stageAtMs: bigint("stage_at_ms", { mode: "number" }).notNull(),
    activeAttempt: integer("active_attempt").notNull().default(1),
    branch: text("branch").notNull(),
    workflowRunId: text("workflow_run_id"),
    driver: text("driver"),
    driverSinceMs: bigint("driver_since_ms", { mode: "number" }),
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
    claimedAtMs: bigint("claimed_at_ms", { mode: "number" }).notNull(),
    finishedAtMs: bigint("finished_at_ms", { mode: "number" }),
    archivedAtMs: bigint("archived_at_ms", { mode: "number" }),
    updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("jobs_source_ext_idx").on(t.source, t.externalId),
    index("jobs_stage_idx").on(t.stage),
    index("jobs_repo_idx").on(t.repo),
  ],
);

export const attempts = pgTable(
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
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
    updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
  },
  (t) => [uniqueIndex("attempts_job_n_idx").on(t.jobId, t.attempt)],
);

export const turns = pgTable(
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
    startedAtMs: bigint("started_at_ms", { mode: "number" }).notNull(),
    endedAtMs: bigint("ended_at_ms", { mode: "number" }),
  },
  (t) => [index("turns_job_idx").on(t.jobId, t.attempt, t.n)],
);

export const commands = pgTable(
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
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
    finishedAtMs: bigint("finished_at_ms", { mode: "number" }),
  },
  (t) => [index("commands_job_idx").on(t.jobId, t.createdAtMs)],
);

export const merges = pgTable("merges", {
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
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const secrets = pgTable("secrets", {
  id: text("id").primaryKey(),
  scope: text("scope").notNull(),
  name: text("name").notNull(),
  sealedValue: text("sealed_value").notNull(),
  allowInChecks: boolean("allow_in_checks").notNull().default(false),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const workspaceSettings = pgTable("workspace_settings", {
  id: text("id").primaryKey(),
  defaultHarness: text("default_harness").notNull().default("claude"),
  defaultModel: text("default_model"),
  maxInFlight: integer("max_in_flight").notNull().default(4),
  computeUsdPerHour: text("compute_usd_per_hour").notNull().default("0.15"),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const repos = pgTable("repos", {
  fullName: text("full_name").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  autonomy: text("autonomy").notNull().default("merge_when_confident"),
  requireReview: boolean("require_review").notNull().default(false),
  defaultHarness: text("default_harness"),
  defaultModel: text("default_model"),
  maxInFlight: integer("max_in_flight"),
  onboardingStatus: text("onboarding_status").notNull().default("pending"),
  onboardingPrUrl: text("onboarding_pr_url"),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const recipes = pgTable("recipes", {
  id: text("id").primaryKey(),
  repo: text("repo").notNull(),
  sha: text("sha").notNull(),
  rawJson: text("raw_json").notNull(),
  warmKey: text("warm_key").notNull(),
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
});

export const repoRecipes = pgTable("repo_recipes", {
  repo: text("repo").primaryKey(),
  recipeId: text("recipe_id"),
  warmKey: text("warm_key"),
  found: boolean("found").notNull().default(false),
  checkedAtMs: bigint("checked_at_ms", { mode: "number" }).notNull(),
});

export const baseSnapshots = pgTable("base_snapshots", {
  id: text("id").primaryKey(),
  scriptHash: text("script_hash").notNull(),
  imageTag: text("image_tag"),
  status: text("status").notNull(),
  leaseOwner: text("lease_owner"),
  leaseAtMs: bigint("lease_at_ms", { mode: "number" }),
  error: text("error"),
  durationMs: bigint("duration_ms", { mode: "number" }),
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const warmSnapshots = pgTable("warm_snapshots", {
  id: text("id").primaryKey(),
  repo: text("repo").notNull(),
  warmKey: text("warm_key").notNull(),
  imageTag: text("image_tag"),
  status: text("status").notNull(),
  leaseOwner: text("lease_owner"),
  leaseAtMs: bigint("lease_at_ms", { mode: "number" }),
  error: text("error"),
  durationMs: bigint("duration_ms", { mode: "number" }),
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const heartbeats = pgTable("heartbeats", {
  name: text("name").primaryKey(),
  atMs: bigint("at_ms", { mode: "number" }).notNull(),
  detailJson: text("detail_json").notNull(),
});

export const githubApp = pgTable("github_app", {
  id: text("id").primaryKey(),
  appId: integer("app_id").notNull(),
  slug: text("slug").notNull(),
  htmlUrl: text("html_url").notNull(),
  ownerLogin: text("owner_login").notNull(),
  clientId: text("client_id").notNull(),
  installationId: integer("installation_id"),
  sealedSecrets: text("sealed_secrets").notNull(),
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
});

export const harnessConnections = pgTable("harness_connections", {
  harness: text("harness").primaryKey(),
  method: text("method").notNull(),
  sealedCredential: text("sealed_credential").notNull(),
  status: text("status").notNull().default("connected"),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const sourceConnections = pgTable("source_connections", {
  kind: text("kind").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  configJson: text("config_json").notNull(),
  sealedSecrets: text("sealed_secrets"),
  cursor: text("cursor"),
  lastPollAtMs: bigint("last_poll_at_ms", { mode: "number" }),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const chatConnections = pgTable("chat_connections", {
  kind: text("kind").primaryKey(),
  mode: text("mode").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  configJson: text("config_json").notNull(),
  sealedSecrets: text("sealed_secrets").notNull(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const chatNotifications = pgTable("chat_notifications", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  kind: text("kind").notNull(),
  chatKind: text("chat_kind").notNull(),
  externalRefJson: text("external_ref_json"),
  createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
});

export const prunedJobs = pgTable("pruned_jobs", {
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
  awakeUntilMs: bigint("awake_until_ms", { mode: "number" }),
  claimedAtMs: bigint("claimed_at_ms", { mode: "number" }).notNull(),
  finishedAtMs: bigint("finished_at_ms", { mode: "number" }),
  archivedAtMs: bigint("archived_at_ms", { mode: "number" }),
  prunedAtMs: bigint("pruned_at_ms", { mode: "number" }).notNull(),
});

export const prunedTurns = pgTable("pruned_turns", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  attempt: integer("attempt").notNull(),
  n: integer("n").notNull(),
  kind: text("kind").notNull(),
  repo: text("repo").notNull(),
  harness: text("harness").notNull(),
  model: text("model"),
  outcome: text("outcome"),
  startedAtMs: bigint("started_at_ms", { mode: "number" }).notNull(),
  endedAtMs: bigint("ended_at_ms", { mode: "number" }),
  costUsd: text("cost_usd"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
});

export const retentionCursor = pgTable("retention_cursor", {
  id: text("id").primaryKey(),
  afterAtMs: bigint("after_at_ms", { mode: "number" }).notNull(),
  afterJobId: text("after_job_id").notNull(),
});
