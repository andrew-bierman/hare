// hare's own tables in the D1 `hare-db` (binding DB). Better Auth's tables are generated into auth-schema.ts
// (`bun run auth:schema`). Migrations: `bun run db:generate`, checked by `db:check`.
// Every money column is an integer in micro-USD (1 USD = 1 000 000).
import { RUN_STATUSES, RUN_TRIGGERS, SKILL_AUTHORS, SKILL_STATUSES } from '@hare/kit/browser'
import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { organization, user } from './auth-schema'

const now = sql`(cast(unixepoch('subsecond') * 1000 as integer))`
const createdAt = () => integer('created_at', { mode: 'timestamp_ms' }).default(now).notNull()
const updatedAt = () =>
	integer('updated_at', { mode: 'timestamp_ms' })
		.default(now)
		.$onUpdate(() => new Date())
		.notNull()

/** Default org markup in basis points: 12 500 = 1.25×. */
export const DEFAULT_MARKUP_BPS = 12_500

export const agentStatuses = ['active', 'suspended'] as const
export const meters = ['tokens', 'web_search', 'voice_sec', 'compaction', 'byok_fee'] as const
export const modelKinds = ['chat', 'tts', 'stt'] as const

/** Registry row. The definition itself lives in immutable `agent_versions`. */
export const agents = sqliteTable(
	'agents',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		templateId: text('template_id').notNull(),
		host: text('host', { enum: ['chat'] })
			.default('chat')
			.notNull(),
		// No FK: agent_versions references agents, and the pointer is set after the first version exists.
		activeVersionId: text('active_version_id'),
		status: text('status', { enum: agentStatuses }).default('active').notNull(),
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		templateVersion: integer('template_version').default(1).notNull(),
		/** Set while the agent is archived: hidden from lists and refused turns, with everything kept. */
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
	},
	(t) => [index('agents_organization_id_idx').on(t.organizationId)],
)

/** Immutable: every save is a new version (a trigger in migration 0000 aborts UPDATE). */
export const agentVersions = sqliteTable(
	'agent_versions',
	{
		id: text('id').primaryKey(),
		agentId: text('agent_id')
			.notNull()
			.references(() => agents.id, { onDelete: 'cascade' }),
		number: integer('number').notNull(),
		schema: text('schema').default('hare.agent/v1').notNull(),
		definition: text('definition', { mode: 'json' }).$type<unknown>().notNull(),
		// No FK: a `set null` on user delete would be an UPDATE, which the immutability trigger aborts.
		createdBy: text('created_by'),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('agent_versions_agent_id_number_uidx').on(t.agentId, t.number)],
)

/**
 * One row per org, created with the org. `balance_micro_usd` caches Σ ledger_entries.micro_usd and is
 * written only in the same batch as a ledger entry.
 */
export const orgBilling = sqliteTable('org_billing', {
	organizationId: text('organization_id')
		.primaryKey()
		.references(() => organization.id, { onDelete: 'cascade' }),
	balanceMicroUsd: integer('balance_micro_usd').default(0).notNull(),
	/** Null means no org-level daily cap. */
	dailyCapMicroUsd: integer('daily_cap_micro_usd'),
	/** Integer basis points: 12 500 = 1.25×. */
	markupBps: integer('markup_bps').default(DEFAULT_MARKUP_BPS).notNull(),
	voiceEnabled: integer('voice_enabled', { mode: 'boolean' }).default(true).notNull(),
	status: text('status', { enum: agentStatuses }).default('active').notNull(),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
	/** IANA timezone for the org's daily spend boundary (both org and agent caps). */
	timezone: text('timezone').default('UTC').notNull(),
})

/**
 * Append-only journal (triggers in migration 0000 abort UPDATE and DELETE; corrections are `adjust`
 * entries). `ref` is the idempotency key, e.g. `{orgId}:{turnId}:{step}:{meter}`.
 * The org FK has no cascade on purpose: an org with money history cannot be hard-deleted.
 */
export const ledgerEntries = sqliteTable(
	'ledger_entries',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id),
		kind: text('kind', { enum: ['grant', 'charge', 'adjust'] }).notNull(),
		/** Signed: grants positive, charges negative. */
		microUsd: integer('micro_usd').notNull(),
		/** Cost before markup; null for grants. */
		baseMicroUsd: integer('base_micro_usd'),
		ref: text('ref').notNull().unique(),
		agentId: text('agent_id'),
		userId: text('user_id'),
		turnId: text('turn_id'),
		step: integer('step'),
		meter: text('meter', { enum: meters }),
		/** The model that actually answered. */
		model: text('model'),
		fallback: integer('fallback', { mode: 'boolean' }).default(false).notNull(),
		credential: text('credential', { enum: ['credits', 'byok'] }),
		costSource: text('cost_source', { enum: ['catalog', 'gateway'] }),
		gatewayLogId: text('gateway_log_id'),
		qty: text('qty', { mode: 'json' }).$type<Record<string, number>>(),
		/** For `adjust`: the entry it corrects. */
		adjusts: text('adjusts'),
		createdBy: text('created_by'),
		at: integer('at', { mode: 'timestamp_ms' }).default(now).notNull(),
		/** Set when this charge was incurred by a sub-agent running on behalf of a parent agent. */
		parentAgentId: text('parent_agent_id'),
	},
	(t) => [
		index('ledger_entries_organization_id_at_idx').on(t.organizationId, t.at),
		index('ledger_entries_agent_id_at_idx').on(t.agentId, t.at),
	],
)

/**
 * One active BYOK key per org and provider (plan §6a). The secret is AES-256-GCM encrypted under
 * `BYOK_KEK` with AAD `{organizationId}:{provider}` (so a row copied to another org fails to decrypt);
 * plaintext is never stored or returned — callers only ever see `last4` and status metadata. The KEK
 * never touches D1. `verifiedAt` is set by a successful provider test; `rotatedAt` by a rotation.
 */
export const orgProviderKeys = sqliteTable(
	'org_provider_keys',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		provider: text('provider').notNull(),
		ciphertext: text('ciphertext').notNull(),
		iv: text('iv').notNull(),
		last4: text('last4').notNull(),
		status: text('status', { enum: ['active', 'revoked'] })
			.default('active')
			.notNull(),
		verifiedAt: integer('verified_at', { mode: 'timestamp_ms' }),
		rotatedAt: integer('rotated_at', { mode: 'timestamp_ms' }),
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		gatewayId: text('gateway_id'),
		baseUrl: text('base_url'),
	},
	(t) => [
		uniqueIndex('org_provider_keys_organization_provider_uidx').on(t.organizationId, t.provider),
		index('org_provider_keys_organization_id_idx').on(t.organizationId),
	],
)

/** One row per org per run of the reconcile cron; a re-run over the same window is a no-op. */
export const reconcileRuns = sqliteTable(
	'reconcile_runs',
	{
		id: text('id').primaryKey(),
		windowStart: integer('window_start', { mode: 'timestamp_ms' }).notNull(),
		windowEnd: integer('window_end', { mode: 'timestamp_ms' }).notNull(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id),
		ledgerBaseMicroUsd: integer('ledger_base_micro_usd').notNull(),
		/** Meaningful only when `gatewayChecked`. */
		gatewayMicroUsd: integer('gateway_micro_usd').notNull(),
		balanceDriftMicroUsd: integer('balance_drift_micro_usd').notNull(),
		status: text('status', { enum: ['ok', 'drift'] }).notNull(),
		at: integer('at', { mode: 'timestamp_ms' }).default(now).notNull(),
		/** False when the gateway check could not run (analytics not configured or unreachable). */
		gatewayChecked: integer('gateway_checked', { mode: 'boolean' }).default(true).notNull(),
	},
	(t) => [
		uniqueIndex('reconcile_runs_org_window_uidx').on(t.organizationId, t.windowStart, t.windowEnd),
	],
)

/** Refreshed by the hare-agents cron; the only source for every model picker. */
export const modelCatalog = sqliteTable('model_catalog', {
	id: text('id').primaryKey(),
	kind: text('kind', { enum: modelKinds }).notNull(),
	source: text('source', { enum: ['workers-ai', 'gateway'] }).notNull(),
	label: text('label').notNull(),
	/** Integers in micro-USD per million tokens (per minute or second for voice); null when unpriced. */
	price: text('price', { mode: 'json' }).$type<Record<string, number>>(),
	contextWindow: integer('context_window'),
	functionCalling: integer('function_calling', { mode: 'boolean' }).default(false).notNull(),
	efforts: text('efforts', { mode: 'json' }).$type<string[]>(),
	voices: text('voices', { mode: 'json' }).$type<string[]>(),
	deprecationDate: text('deprecation_date'),
	fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' }).notNull(),
	/** Max output tokens the provider reports; null when the catalog does not say. */
	maxOutputTokens: integer('max_output_tokens'),
	/** Whether the model accepts image input. */
	supportsVision: integer('supports_vision', { mode: 'boolean' }).default(false).notNull(),
	/** Whether the model takes a JSON Schema `response_format`. */
	supportsStructuredOutput: integer('supports_structured_output', { mode: 'boolean' })
		.default(false)
		.notNull(),
	/** Whether the model reasons (efforts or a `reasoning` catalog flag). */
	supportsReasoning: integer('supports_reasoning', { mode: 'boolean' }).default(false).notNull(),
	/** Micro-USD per million cache-write tokens; null when cache writes bill at the cached-input rate. */
	cacheWrite: integer('cache_write'),
})

/**
 * Durable Object instances whose names cannot be worked out from the other tables: an API run's or workflow
 * step's (named after a random or hashed key), a thread whose member left, and any a deletion has still to
 * destroy. A row goes once its instance is condemned, so a deletion that stops halfway can be finished. IDs
 * only. No FKs: a row must outlive its agent, member and organization until then.
 */
export const agentInstances = sqliteTable(
	'agent_instances',
	{
		/** The instance name, e.g. `{agentId}.api:{key}.{userId}`. */
		name: text('name').primaryKey(),
		agentId: text('agent_id').notNull(),
		organizationId: text('organization_id').notNull(),
		userId: text('user_id').notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		index('agent_instances_agent_id_idx').on(t.agentId),
		index('agent_instances_organization_id_idx').on(t.organizationId),
		index('agent_instances_user_id_idx').on(t.userId),
	],
)

/**
 * Hare's access to people's Apple Accounts that deleting their account has to end at Apple: a row per Apple ID
 * and client (`app` or `web`, which have different client ids; Apple revokes a token only for its own). The
 * website's token stays in `account` while it is linked, and moves here if unlinking could not revoke it.
 * Without a `refresh_token` the access exists but only the person can end it. Not columns of `account`, which
 * Better Auth reads whole.
 */
export const appleTokens = sqliteTable(
	'apple_tokens',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		/** Apple's id for the person (`sub`), as in `account.account_id`. */
		appleId: text('apple_id').notNull(),
		client: text('client', { enum: ['app', 'web'] }).notNull(),
		refreshToken: text('refresh_token'),
		updatedAt: updatedAt(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.appleId, t.client] })],
)

/** How far a deletion has got. `account_deleted`: the user row is gone and only Apple is left. */
export const accountDeletionSteps = [
	'requested',
	'left_organizations',
	'deleted_agents',
	'destroyed_instances',
	'account_deleted',
] as const

/** Access still to end at a provider once the user row, and so the tokens kept with it, is gone. */
export type PendingAccess = PendingAppleAccess | PendingGithubGrant

export type PendingAppleAccess = {
	provider: 'apple'
	appleId: string
	client: 'app' | 'web'
	refreshToken: string | null
	/** There was a token, and it was cleared before Apple confirmed. */
	dropped?: boolean
}

/** Hare's grant on a GitHub account, ended with one of the access tokens it gave. */
export type PendingGithubGrant = {
	provider: 'github'
	githubId: string
	githubToken: string | null
	/** As for Apple: the token was cleared before GitHub confirmed. */
	dropped?: boolean
}

/**
 * An account deletion its owner asked for and that is not finished, so the hourly job can finish it. The row
 * is written before anything is deleted and removed when all of it is done. No foreign key to `user`: it
 * outlives the user row while access at a provider is still to be ended.
 */
export const accountDeletions = sqliteTable('account_deletions', {
	userId: text('user_id').primaryKey(),
	step: text('step', { enum: accountDeletionSteps }).default('requested').notNull(),
	/** Runs of the job, not the person's own requests. */
	attempts: integer('attempts').default(0).notNull(),
	/** Where it failed and the kind of error; never a message with data in it. */
	lastError: text('last_error'),
	pendingAccess: text('pending_access', { mode: 'json' }).$type<PendingAccess[]>(),
	requestedAt: createdAt(),
	updatedAt: updatedAt(),
	nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp_ms' }).default(now).notNull(),
	/** One run at a time: nobody else takes it before then. */
	claimedUntil: integer('claimed_until', { mode: 'timestamp_ms' }),
	/** The quick tries ran out. It is reported every run from then on, and tried once a day. */
	failedAt: integer('failed_at', { mode: 'timestamp_ms' }),
})

export const webhookDeliveryStatuses = ['accepted', 'duplicate', 'rejected'] as const

/** Why a delivery was rejected: a failed check of `verifyStandardWebhook`, or a target member who left. */
export const webhookRejectionReasons = [
	'missing_headers',
	'invalid_timestamp',
	'timestamp_out_of_window',
	'no_v1_signature',
	'invalid_secret',
	'signature_mismatch',
	'member_left',
] as const

/**
 * Per-agent inbound webhook endpoint (Standard Webhooks). Secret is AES-256-GCM encrypted under `WEBHOOK_KEK`
 * with AAD `{organizationId}:{agentId}:{id}`; plaintext is never stored or logged and is returned once on creation/rotation.
 */
export const agentWebhookEndpoints = sqliteTable(
	'agent_webhook_endpoints',
	{
		id: text('id').primaryKey(),
		agentId: text('agent_id')
			.notNull()
			.references(() => agents.id, { onDelete: 'cascade' }),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		targetUserId: text('target_user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		secretCiphertext: text('secret_ciphertext').notNull(),
		secretIv: text('secret_iv').notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).default(true).notNull(),
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		lastReceivedAt: integer('last_received_at', { mode: 'timestamp_ms' }),
		lastStatus: text('last_status', { enum: webhookDeliveryStatuses }),
		/** The latest rejection; later accepted deliveries keep it. */
		lastRejectedAt: integer('last_rejected_at', { mode: 'timestamp_ms' }),
		lastRejectionReason: text('last_rejection_reason', { enum: webhookRejectionReasons }),
	},
	(t) => [
		uniqueIndex('agent_webhook_endpoints_agent_id_uidx').on(t.agentId),
		index('agent_webhook_endpoints_organization_id_idx').on(t.organizationId),
	],
)

/**
 * Per-agent MCP server header secret. Ciphertext is AES-256-GCM encrypted under `MCP_SECRET_KEK`
 * (falling back to `WEBHOOK_KEK`) with AAD `{organizationId}:{agentId}:{serverName}`. Plaintext is never
 * stored; callers only ever see status metadata (configured, headerName, updatedAt).
 */
export const agentMcpServerSecrets = sqliteTable(
	'agent_mcp_server_secrets',
	{
		agentId: text('agent_id')
			.notNull()
			.references(() => agents.id, { onDelete: 'cascade' }),
		serverName: text('server_name').notNull(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		headerName: text('header_name').notNull(),
		ciphertext: text('ciphertext').notNull(),
		iv: text('iv').notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		primaryKey({ columns: [t.agentId, t.serverName] }),
		index('agent_mcp_server_secrets_organization_id_idx').on(t.organizationId),
	],
)

/** Replay protection table keyed by (endpoint_id, webhook_id). Pruned by `received_at` on the hourly cron. */
export const webhookDeliveries = sqliteTable(
	'webhook_deliveries',
	{
		endpointId: text('endpoint_id')
			.notNull()
			.references(() => agentWebhookEndpoints.id, { onDelete: 'cascade' }),
		webhookId: text('webhook_id').notNull(),
		receivedAt: integer('received_at', { mode: 'timestamp_ms' }).default(now).notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.endpointId, t.webhookId] }),
		index('webhook_deliveries_received_at_idx').on(t.receivedAt),
	],
)

/**
 * One Web Push subscription per browser/device. `endpoint` is unique: re-subscribing the same
 * endpoint refreshes the keys instead of duplicating the row. `p256dh`/`auth` are the browser's
 * RFC 8291 keys; `preview` is the per-user opt-in that lets a notification carry a short
 * text excerpt (default off: notifications carry no message content).
 */
export const pushSubscriptions = sqliteTable(
	'push_subscriptions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		endpoint: text('endpoint').notNull().unique(),
		p256dh: text('p256dh').notNull(),
		auth: text('auth').notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).default(true).notNull(),
		preview: integer('preview', { mode: 'boolean' }).default(false).notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('push_subscriptions_user_id_idx').on(t.userId)],
)

export const pushDevicePlatforms = ['ios', 'macos', 'watchos'] as const

/**
 * One APNs device token per native app installation. `token` is unique across all users: a second user
 * registering the same token gets a conflict instead of taking over the first user's registration.
 */
export const pushDevices = sqliteTable(
	'push_devices',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		platform: text('platform', { enum: pushDevicePlatforms }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('push_devices_user_id_idx').on(t.userId)],
)

/**
 * Per-user APNs notification preferences. A missing row means the defaults below; the row is created
 * lazily on the first update. Quiet hours only carry the on/off flag for now.
 */
export const notificationPreferences = sqliteTable('notification_preferences', {
	userId: text('user_id')
		.primaryKey()
		.references(() => user.id, { onDelete: 'cascade' }),
	runCompleted: integer('run_completed', { mode: 'boolean' }).default(true).notNull(),
	approvalRequired: integer('approval_required', { mode: 'boolean' }).default(true).notNull(),
	scheduledTaskFailed: integer('scheduled_task_failed', { mode: 'boolean' })
		.default(true)
		.notNull(),
	quietHoursEnabled: integer('quiet_hours_enabled', { mode: 'boolean' }).default(false).notNull(),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
})

/**
 * One row per agent turn, mirrored from the agent's own `hare_turns` so an org can see its runs without waking
 * every agent. Counts and timings only: never message content, tool input or tool output. Best effort, so
 * nothing is billed or gated from it; money lives in `ledger_entries`.
 */
export const agentRuns = sqliteTable(
	'agent_runs',
	{
		/** The turn's request id, prefixed with the agent instance that ran it. */
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		agentId: text('agent_id')
			.notNull()
			.references(() => agents.id, { onDelete: 'cascade' }),
		trigger: text('trigger', { enum: RUN_TRIGGERS }).notNull(),
		status: text('status', { enum: RUN_STATUSES }).default('running').notNull(),
		/** The model the turn asked for. */
		model: text('model').notNull(),
		startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
		/** Moves with every step, so a run whose agent died without closing it can be told from a live one. */
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
		endedAt: integer('ended_at', { mode: 'timestamp_ms' }),
		inputTokens: integer('input_tokens').default(0).notNull(),
		outputTokens: integer('output_tokens').default(0).notNull(),
		toolCalls: integer('tool_calls').default(0).notNull(),
		toolFailures: integer('tool_failures').default(0).notNull(),
	},
	(t) => [
		index('agent_runs_organization_id_started_at_idx').on(t.organizationId, t.startedAt),
		index('agent_runs_agent_id_idx').on(t.agentId),
	],
)

/** Calls per tool within one run. */
export const agentRunTools = sqliteTable(
	'agent_run_tools',
	{
		runId: text('run_id')
			.notNull()
			.references(() => agentRuns.id, { onDelete: 'cascade' }),
		/** The MCP server that offers the tool; empty for one of Hare's own. */
		server: text('server').default('').notNull(),
		tool: text('tool').notNull(),
		calls: integer('calls').default(0).notNull(),
		failures: integer('failures').default(0).notNull(),
	},
	(t) => [primaryKey({ columns: [t.runId, t.server, t.tool] })],
)

export const contentReportReasons = [
	'abuse',
	'harassment',
	'hate',
	'sexual',
	'violence',
	'self_harm',
	'spam',
	'illegal',
	'misinformation',
	'other',
] as const

export const contentReportStatuses = ['open', 'reviewing', 'resolved', 'dismissed'] as const

/**
 * User-submitted moderation reports for a chat message. `conversationId` identifies the agent thread
 * being reported. Deleting an account deletes the reports it filed.
 */
export const contentReports = sqliteTable(
	'content_reports',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		reporterId: text('reporter_id').references(() => user.id, { onDelete: 'set null' }),
		conversationId: text('conversation_id').notNull(),
		messageId: text('message_id').notNull(),
		reason: text('reason', { enum: contentReportReasons }).notNull(),
		details: text('details'),
		status: text('status', { enum: contentReportStatuses }).default('open').notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		index('content_reports_organization_id_idx').on(t.organizationId),
		index('content_reports_conversation_id_idx').on(t.conversationId),
		index('content_reports_message_id_idx').on(t.messageId),
	],
)

export const skillStatuses = SKILL_STATUSES
export const skillAuthors = SKILL_AUTHORS

/**
 * Agent-authored (or admin-curated) reusable markdown skills invocable via `/slug` in chat.
 * Active skills are summarized concisely in the agent's prompt; unused skills are automatically
 * archived after 90 days based on `lastUsedAt` / `updatedAt`.
 */
export const agentSkills = sqliteTable(
	'agent_skills',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		agentId: text('agent_id')
			.notNull()
			.references(() => agents.id, { onDelete: 'cascade' }),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		description: text('description').notNull(),
		body: text('body').notNull(),
		status: text('status', { enum: skillStatuses }).default('active').notNull(),
		authoredBy: text('authored_by', { enum: skillAuthors }).default('agent').notNull(),
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		uniqueIndex('agent_skills_agent_id_slug_uidx').on(t.agentId, t.slug),
		index('agent_skills_agent_id_status_idx').on(t.agentId, t.status),
		index('agent_skills_organization_id_idx').on(t.organizationId),
	],
)
