import {
  pgTable, text, integer, boolean, timestamp, jsonb, uuid, bigint, uniqueIndex, index, primaryKey, check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/* ---------------------------------------------------------------- identity */

// One row per Netlify Identity user. id = Identity user id.
export const profiles = pgTable("profiles", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  fullName: text("full_name"),
  role: text("role").notNull().default("user"), // super_admin | admin | user
  status: text("status").notNull().default("active"), // active | suspended
  suspendedReason: text("suspended_reason"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("profiles_email_idx").on(t.email)]);

export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  ownerId: text("owner_id").notNull().references(() => profiles.id),
  createdAt: createdAt(),
});

export const organizationMembers = pgTable("organization_members", {
  orgId: uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("developer"), // owner | admin | developer | viewer
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.orgId, t.userId] }), index("org_members_user_idx").on(t.userId)]);

/* ---------------------------------------------------------------- projects */

export const projects = pgTable("projects", {
  id: id(),
  ownerId: text("owner_id").notNull().references(() => profiles.id),
  orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description").notNull().default(""),
  projectType: text("project_type"), // e.g. business_website, saas, booking_system
  techProfile: text("tech_profile"), // registry id, e.g. static-web
  status: text("status").notNull().default("draft"),
  // draft | planning | plan_ready | building | integrating | testing | fixing | ready_for_review | published | failed | blocked
  statusDetail: text("status_detail"),
  memory: text("memory").notNull().default(""), // rolling shared project memory used by the orchestrator
  currentVersionId: uuid("current_version_id"),
  settings: jsonb("settings").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("projects_slug_idx").on(t.slug),
  index("projects_owner_idx").on(t.ownerId),
  index("projects_org_idx").on(t.orgId),
]);

export const projectSpecs = pgTable("project_specs", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  brief: jsonb("brief").notNull().default({}), // user input: idea, type, references
  requirements: jsonb("requirements"), // Product Analyst output
  architecture: jsonb("architecture"), // Solution Architect output
  status: text("status").notNull().default("draft"), // draft | approved | superseded
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("project_specs_version_idx").on(t.projectId, t.version)]);

export const projectVersions = pgTable("project_versions", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  label: text("label").notNull(),
  files: jsonb("files").notNull(), // { [path]: content } checkpoint snapshot
  fileCount: integer("file_count").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  jobId: uuid("job_id"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("project_versions_number_idx").on(t.projectId, t.number)]);

export const projectFiles = pgTable("project_files", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  content: text("content").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha: text("sha").notNull(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("project_files_path_idx").on(t.projectId, t.path)]);

export const conversations = pgTable("conversations", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("Main"),
  createdAt: createdAt(),
}, (t) => [index("conversations_project_idx").on(t.projectId)]);

export const messages = pgTable("messages", {
  id: id(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // user | assistant | system
  content: text("content").notNull(),
  jobId: uuid("job_id"),
  createdAt: createdAt(),
}, (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)]);

/* ---------------------------------------------------------------- orchestration */

export const jobRuns = pgTable("job_runs", {
  id: id(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => profiles.id),
  kind: text("kind").notNull(), // plan | build | modify | sandbox | deploy | db_provision | db_migrate
  status: text("status").notNull().default("queued"), // queued | running | succeeded | failed | cancelled
  stage: text("stage"),
  progress: integer("progress").notNull().default(0),
  idempotencyKey: text("idempotency_key"),
  input: jsonb("input").notNull().default({}),
  output: jsonb("output"),
  events: jsonb("events").notNull().default([]),
  error: text("error"),
  coinsReserved: integer("coins_reserved").notNull().default(0),
  coinsCharged: integer("coins_charged").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("job_runs_idem_idx").on(t.userId, t.idempotencyKey),
  // Only one AI generation job may be active per project: prevents duplicate generation.
  uniqueIndex("job_runs_one_active_ai_idx").on(t.projectId)
    .where(sql`status in ('queued','running') and kind in ('plan','build','modify')`),
  index("job_runs_project_idx").on(t.projectId, t.createdAt),
  index("job_runs_status_idx").on(t.status),
]);

export const tasks = pgTable("tasks", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").notNull().references(() => jobRuns.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  agentRole: text("agent_role").notNull(), // frontend | backend | database | integration | qa | debug
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  files: jsonb("files").notNull().default([]),
  status: text("status").notNull().default("pending"), // pending | running | done | failed | skipped
  result: jsonb("result"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("tasks_job_idx").on(t.jobId, t.seq)]);

export const agentRuns = pgTable("agent_runs", {
  id: id(),
  jobId: uuid("job_id").references(() => jobRuns.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id"),
  agentRole: text("agent_role").notNull(),
  routeKey: text("route_key").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  durationMs: integer("duration_ms").notNull().default(0),
  cacheHit: boolean("cache_hit").notNull().default(false),
  status: text("status").notNull(), // succeeded | failed
  error: text("error"),
  createdAt: createdAt(),
}, (t) => [index("agent_runs_job_idx").on(t.jobId), index("agent_runs_created_idx").on(t.createdAt)]);

export const approvals = pgTable("approvals", {
  id: id(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => profiles.id),
  kind: text("kind").notNull(), // production_deploy | dns_change | destructive_migration | paid_service | domain_alias | database_delete
  status: text("status").notNull().default("pending"), // pending | approved | rejected | consumed | expired
  summary: text("summary").notNull(),
  payload: jsonb("payload").notNull(),
  payloadHash: text("payload_hash").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [index("approvals_user_idx").on(t.userId, t.status)]);

/* ---------------------------------------------------------------- project infrastructure */

export const databases = pgTable("databases", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  provider: text("provider").notNull().default("supabase"),
  environment: text("environment").notNull().default("development"), // development | production
  name: text("name").notNull(),
  status: text("status").notNull().default("requested"), // requested | provisioning | active | failed | disconnected
  externalRef: text("external_ref"),
  region: text("region"),
  apiUrl: text("api_url"),
  anonKey: text("anon_key"), // public (browser-safe) key only
  secretsEnc: text("secrets_enc"), // encrypted: db password, service key
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("databases_env_idx").on(t.projectId, t.environment)]);

export const databaseMigrations = pgTable("database_migrations", {
  id: id(),
  databaseId: uuid("database_id").notNull().references(() => databases.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  checksum: text("checksum").notNull(),
  sql: text("sql").notNull(),
  destructive: boolean("destructive").notNull().default(false),
  status: text("status").notNull().default("pending"), // pending | applied | failed
  error: text("error"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("database_migrations_name_idx").on(t.databaseId, t.name)]);

export const domains = pgTable("domains", {
  id: id(),
  ownerId: text("owner_id").notNull().references(() => profiles.id),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  hostname: text("hostname").notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  verificationToken: text("verification_token").notNull(),
  status: text("status").notNull().default("pending_dns"), // pending_dns | verifying | verified | connected | failed
  dnsProvider: text("dns_provider").notNull().default("manual"), // manual | cloudflare
  cloudflareZoneId: text("cloudflare_zone_id"),
  ownershipVerifiedAt: timestamp("ownership_verified_at", { withTimezone: true }),
  dnsVerifiedAt: timestamp("dns_verified_at", { withTimezone: true }),
  hostingAttachedAt: timestamp("hosting_attached_at", { withTimezone: true }),
  sslStatus: text("ssl_status").notNull().default("unknown"), // unknown | pending | active | failed
  sslExpiresAt: timestamp("ssl_expires_at", { withTimezone: true }),
  lastCheck: jsonb("last_check"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("domains_hostname_idx").on(t.hostname), index("domains_owner_idx").on(t.ownerId)]);

export const dnsRecords = pgTable("dns_records", {
  id: id(),
  domainId: uuid("domain_id").notNull().references(() => domains.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // A | AAAA | CNAME | TXT
  name: text("name").notNull(),
  value: text("value").notNull(),
  ttl: integer("ttl").notNull().default(3600),
  purpose: text("purpose").notNull(), // ownership | routing
  status: text("status").notNull().default("required"), // required | applied | verified | mismatch
  providerRecordId: text("provider_record_id"),
  observedValues: jsonb("observed_values"),
  createdAt: createdAt(),
}, (t) => [index("dns_records_domain_idx").on(t.domainId)]);

export const deployments = pgTable("deployments", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => profiles.id),
  versionId: uuid("version_id").references(() => projectVersions.id),
  provider: text("provider").notNull(), // kikoa | netlify | vercel
  environment: text("environment").notNull(), // preview | production
  status: text("status").notNull().default("queued"),
  // queued | checking | awaiting_approval | deploying | verifying | live | failed | superseded | rolled_back
  url: text("url"),
  providerSiteId: text("provider_site_id"),
  providerDeployId: text("provider_deploy_id"),
  approvalId: uuid("approval_id"),
  logs: jsonb("logs").notNull().default([]),
  error: text("error"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("deployments_project_idx").on(t.projectId, t.createdAt)]);

export const buildRuns = pgTable("build_runs", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").references(() => jobRuns.id, { onDelete: "set null" }),
  versionId: uuid("version_id"),
  kind: text("kind").notNull(), // static_check | sandbox_command | production_build
  command: text("command"),
  status: text("status").notNull(), // running | passed | failed | skipped
  exitCode: integer("exit_code"),
  logs: text("logs").notNull().default(""),
  durationMs: integer("duration_ms"),
  createdAt: createdAt(),
}, (t) => [index("build_runs_project_idx").on(t.projectId, t.createdAt)]);

export const testRuns = pgTable("test_runs", {
  id: id(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").references(() => jobRuns.id, { onDelete: "set null" }),
  versionId: uuid("version_id"),
  status: text("status").notNull(), // passed | failed | partial
  checks: jsonb("checks").notNull(), // [{ id, name, status, detail }]
  summary: text("summary").notNull(),
  createdAt: createdAt(),
}, (t) => [index("test_runs_project_idx").on(t.projectId, t.createdAt)]);

// Connected third-party accounts. scope=user rows belong to one customer;
// scope=platform rows (owner_id null) are configured by Super Admin.
export const integrations = pgTable("integrations", {
  id: id(),
  ownerId: text("owner_id").references(() => profiles.id, { onDelete: "cascade" }),
  scope: text("scope").notNull().default("user"),
  provider: text("provider").notNull(), // cloudflare | netlify | vercel | supabase | github | vercel_sandbox | openrouter | netlify_platform
  label: text("label"),
  status: text("status").notNull().default("connected"), // connected | invalid
  secretEnc: text("secret_enc").notNull(),
  config: jsonb("config").notNull().default({}),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("integrations_owner_provider_idx").on(t.scope, t.ownerId, t.provider)]);

/* ---------------------------------------------------------------- billing */

export const subscriptionPlans = pgTable("subscription_plans", {
  id: text("id").primaryKey(), // free | starter | pro | business | unlimited
  name: text("name").notNull(),
  priceTzs: integer("price_tzs").notNull(),
  initialCredits: integer("initial_credits").notNull().default(0),
  monthlyCredits: integer("monthly_credits"), // null = not configured yet by Super Admin
  dailyCap: integer("daily_cap"), // null = not configured
  maxProjects: integer("max_projects"),
  maxConcurrentRuns: integer("max_concurrent_runs").notNull().default(1),
  maxSandboxMinutes: integer("max_sandbox_minutes").notNull().default(0),
  maxStorageMb: integer("max_storage_mb").notNull().default(10),
  maxTeamMembers: integer("max_team_members").notNull().default(1),
  features: jsonb("features").notNull().default([]),
  renewalBehavior: text("renewal_behavior").notNull().default("rollover"), // rollover | reset
  graceDays: integer("grace_days").notNull().default(3),
  isActive: boolean("is_active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  updatedAt: updatedAt(),
});

export const subscriptions = pgTable("subscriptions", {
  id: id(),
  userId: text("user_id").notNull().references(() => profiles.id),
  planId: text("plan_id").notNull().references(() => subscriptionPlans.id),
  status: text("status").notNull().default("active"), // active | past_due | expired | cancelled
  currentPeriodStart: timestamp("current_period_start", { withTimezone: true }),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  scheduledPlanId: text("scheduled_plan_id"), // downgrade applied at period end
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("subscriptions_user_idx").on(t.userId)]);

export const payments = pgTable("payments", {
  id: id(),
  userId: text("user_id").notNull().references(() => profiles.id),
  planId: text("plan_id").references(() => subscriptionPlans.id),
  provider: text("provider").notNull().default("snippe"),
  method: text("method").notNull(), // mobile_money | checkout
  purpose: text("purpose").notNull(), // new | renewal | upgrade | coin_topup
  coinQuantity: integer("coin_quantity"), // immutable purchased quantity for a top-up
  amount: integer("amount").notNull(),
  currency: text("currency").notNull().default("TZS"),
  status: text("status").notNull().default("created"), // created | pending | completed | failed | voided | expired
  providerReference: text("provider_reference"),
  checkoutUrl: text("checkout_url"),
  idempotencyKey: text("idempotency_key").notNull(),
  phoneMasked: text("phone_masked"),
  channelProvider: text("channel_provider"),
  failureReason: text("failure_reason"),
  appliedAt: timestamp("applied_at", { withTimezone: true }), // subscription activated or coins granted
  reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("payments_ref_idx").on(t.providerReference),
  uniqueIndex("payments_idem_idx").on(t.idempotencyKey),
  index("payments_user_idx").on(t.userId, t.createdAt),
  check("payments_purchase_shape", sql`(
    (${t.purpose} = 'coin_topup' AND ${t.planId} IS NULL AND ${t.coinQuantity} IS NOT NULL
      AND ${t.coinQuantity} BETWEEN 1 AND 1000 AND ${t.amount} > 0
      AND ${t.provider} = 'snippe' AND ${t.method} = 'checkout' AND ${t.currency} = 'TZS') OR
    (${t.purpose} <> 'coin_topup' AND ${t.planId} IS NOT NULL AND ${t.coinQuantity} IS NULL)
  )`),
]);

// Webhook replay / duplicate protection.
export const webhookEvents = pgTable("webhook_events", {
  id: text("id").primaryKey(), // provider event id
  provider: text("provider").notNull(),
  type: text("type").notNull(),
  reference: text("reference"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

export const coinAccounts = pgTable("coin_accounts", {
  userId: text("user_id").primaryKey().references(() => profiles.id),
  balance: integer("balance").notNull().default(0),
  lifetimeGranted: integer("lifetime_granted").notNull().default(0),
  lifetimeSpent: integer("lifetime_spent").notNull().default(0),
  updatedAt: updatedAt(),
}, (t) => [check("coin_balance_non_negative", sql`${t.balance} >= 0`)]);

// Append-only ledger. Never updated or deleted.
export const coinTransactions = pgTable("coin_transactions", {
  id: id(),
  userId: text("user_id").notNull().references(() => profiles.id),
  type: text("type").notNull(), // initial_grant | monthly_grant | topup_grant | charge | refund | adjustment | expire
  amount: integer("amount").notNull(), // signed
  balanceAfter: integer("balance_after").notNull(),
  jobId: uuid("job_id"),
  projectId: uuid("project_id"),
  paymentId: uuid("payment_id"),
  reason: text("reason").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  createdBy: text("created_by"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("coin_tx_idem_idx").on(t.idempotencyKey),
  index("coin_tx_user_idx").on(t.userId, t.createdAt),
]);

// Token-level usage record for every AI call (chargeable or not).
export const usageLedger = pgTable("usage_ledger", {
  id: id(),
  userId: text("user_id"),
  projectId: uuid("project_id"),
  jobId: uuid("job_id"),
  agentRunId: uuid("agent_run_id"),
  routeKey: text("route_key").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  estimatedCostMicroUsd: bigint("estimated_cost_micro_usd", { mode: "number" }).notNull().default(0),
  chargeable: boolean("chargeable").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [index("usage_user_idx").on(t.userId, t.createdAt)]);

/* ---------------------------------------------------------------- platform */

export const auditLogs = pgTable("audit_logs", {
  id: id(),
  actorId: text("actor_id"),
  actorRole: text("actor_role"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  metadata: jsonb("metadata").notNull().default({}),
  ip: text("ip"),
  createdAt: createdAt(),
}, (t) => [index("audit_created_idx").on(t.createdAt), index("audit_actor_idx").on(t.actorId)]);

export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: updatedAt(),
});
