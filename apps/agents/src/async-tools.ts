import type {
	AgentDefinition,
	AsyncToolEventFrame,
	AsyncToolRunInfo,
	AsyncToolRunStatus,
} from '@hare/definition'

export const ASYNC_TOOL_NAMES = ['tool_status', 'tool_cancel'] as const

const ASYNC_ELIGIBLE_BUILTINS = new Set(['execute', 'web_fetch', 'web_search', 'browser'])

/**
 * Detached config for a background tool run, mirroring `subAgentDetachedConfig` (`#706`).
 */
export function toolDetachedConfig(
	def: AgentDefinition,
	_toolName: string,
): {
	notify: true
	maxBudgetMs: number
	noProgressBudgetMs: number
} {
	const maxBudgetMs = Math.min(def.tools.async.defaultBudgetMs, def.tools.async.maxBudgetMs)
	return {
		notify: true,
		maxBudgetMs,
		noProgressBudgetMs: maxBudgetMs,
	}
}

/**
 * Deterministic completion message injected back into the parent thread when a background tool ends,
 * mirroring `formatDetachedCompletion` (`#706`).
 */
export function formatAsyncToolCompletion(
	run: { handleId: string; toolName: string },
	result: {
		status: Exclude<AsyncToolRunStatus, 'running'>
		summary?: string | null
		error?: string | null
	},
): string {
	if (result.status === 'timed_out') {
		return `Background tool "${run.toolName}" (run ${run.handleId}) gave up after reaching its time budget and was stopped.`
	}
	if (result.status === 'completed') {
		return result.summary
			? `Background tool "${run.toolName}" (run ${run.handleId}) finished:\n\n${result.summary}`
			: `Background tool "${run.toolName}" (run ${run.handleId}) finished successfully.`
	}
	if (result.status === 'cancelled') {
		return `Background tool "${run.toolName}" (run ${run.handleId}) was cancelled.`
	}
	return `Background tool "${run.toolName}" (run ${run.handleId}) failed${result.error ? `: ${result.error}` : '.'}`
}

/**
 * Returns true for slow tools eligible for background execution (`code-execution`, `mcp`, `web_fetch`,
 * `web_search`, `browser`, workflow/build triggers). Lightweight local reads, memory/state lookups,
 * and elicitation prompts remain strictly synchronous.
 */
export function isAsyncEligibleTool(toolName: string): boolean {
	if (ASYNC_ELIGIBLE_BUILTINS.has(toolName)) return true
	if (toolName.startsWith('tool_')) return true
	if (toolName.startsWith('workflow_') || toolName.startsWith('trigger_')) return true
	return false
}

/**
 * Resolves whether a tool call should run in the background and strips the `_async` control flag
 * before passing arguments to the underlying tool.
 */
export function resolveAsyncToolCall(options: {
	def: AgentDefinition
	toolName: string
	input: unknown
}): { async: boolean; cleanInput: unknown } {
	const { def, toolName, input } = options
	let requestedAsync: unknown
	let cleanInput = input
	if (input && typeof input === 'object' && !Array.isArray(input) && '_async' in input) {
		const { _async: requested, ...rest } = input as Record<string, unknown>
		requestedAsync = requested
		cleanInput = rest
	}
	if (!def.tools.async.enabled || !isAsyncEligibleTool(toolName)) {
		return { async: false, cleanInput }
	}
	if (requestedAsync === false) {
		return { async: false, cleanInput }
	}
	if (requestedAsync === true || def.tools.async.tools.includes(toolName)) {
		return { async: true, cleanInput }
	}
	return { async: false, cleanInput }
}

export type SqlValue = string | number | boolean | null

export type SqlExec = <T = Record<string, SqlValue>>(
	strings: TemplateStringsArray,
	...values: SqlValue[]
) => T[]

export interface AsyncToolRow extends AsyncToolRunInfo {
	scheduleId: string | null
	deliveryPending: number
	deliveryText: string | null
}

/** DO SQLite persistence for background tool runs (`hare_async_tools`). */
export class AsyncToolStore {
	readonly #sql: SqlExec
	readonly #emptyDeliveryThreads = new Set<string>()
	#ready = false

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_async_tools (
			handle_id TEXT PRIMARY KEY,
			thread_id TEXT NOT NULL,
			tool_call_id TEXT NOT NULL,
			tool_name TEXT NOT NULL,
			server_id TEXT,
			status TEXT NOT NULL,
			started_at INTEGER NOT NULL,
			deadline_at INTEGER NOT NULL,
			ended_at INTEGER,
			summary TEXT,
			error TEXT,
			schedule_id TEXT,
			delivery_pending INTEGER NOT NULL DEFAULT 0,
			delivery_text TEXT
		)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_async_tools_thread_idx
			ON hare_async_tools (thread_id, started_at DESC)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_async_tools_server_running_idx
			ON hare_async_tools (server_id) WHERE status = 'running'`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_async_tools_thread_running_idx
			ON hare_async_tools (thread_id) WHERE status = 'running'`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_async_tools_pending_delivery_idx
			ON hare_async_tools (thread_id, ended_at ASC) WHERE delivery_pending = 1`
		this.#ready = true
	}

	insert(row: {
		handleId: string
		threadId: string
		toolCallId: string
		toolName: string
		serverId: string | null
		startedAt: number
		deadlineAt: number
		scheduleId: string | null
	}) {
		this.ensureTable()
		void this.#sql`INSERT INTO hare_async_tools (
			handle_id, thread_id, tool_call_id, tool_name, server_id,
			status, started_at, deadline_at, schedule_id
		) VALUES (
			${row.handleId}, ${row.threadId}, ${row.toolCallId}, ${row.toolName}, ${row.serverId},
			'running', ${row.startedAt}, ${row.deadlineAt}, ${row.scheduleId}
		)`
	}

	get(handleId: string): AsyncToolRow | undefined {
		this.ensureTable()
		return this.#sql<AsyncToolRow>`SELECT
			handle_id AS handleId,
			thread_id AS threadId,
			tool_call_id AS toolCallId,
			tool_name AS toolName,
			server_id AS serverId,
			status,
			started_at AS startedAt,
			deadline_at AS deadlineAt,
			ended_at AS endedAt,
			summary,
			error,
			schedule_id AS scheduleId,
			delivery_pending AS deliveryPending,
			delivery_text AS deliveryText
		FROM hare_async_tools WHERE handle_id = ${handleId} LIMIT 1`.at(0)
	}

	list(threadId: string, limit = 50): AsyncToolRunInfo[] {
		this.ensureTable()
		return this.#sql<AsyncToolRunInfo>`SELECT
			handle_id AS handleId,
			thread_id AS threadId,
			tool_call_id AS toolCallId,
			tool_name AS toolName,
			server_id AS serverId,
			status,
			started_at AS startedAt,
			deadline_at AS deadlineAt,
			ended_at AS endedAt,
			summary,
			error
		FROM hare_async_tools
		WHERE thread_id = ${threadId}
		ORDER BY started_at DESC
		LIMIT ${limit}`
	}

	countRunning(threadId: string): number {
		this.ensureTable()
		return (
			this.#sql<{ n: number }>`
				SELECT COUNT(*) AS n FROM hare_async_tools
				WHERE thread_id = ${threadId} AND status = 'running'
			`.at(0)?.n ?? 0
		)
	}

	listRunningByServer(serverId: string): AsyncToolRow[] {
		this.ensureTable()
		return this.#sql<AsyncToolRow>`SELECT
			handle_id AS handleId,
			thread_id AS threadId,
			tool_call_id AS toolCallId,
			tool_name AS toolName,
			server_id AS serverId,
			status,
			started_at AS startedAt,
			deadline_at AS deadlineAt,
			ended_at AS endedAt,
			summary,
			error,
			schedule_id AS scheduleId,
			delivery_pending AS deliveryPending,
			delivery_text AS deliveryText
		FROM hare_async_tools
		WHERE server_id = ${serverId} AND status = 'running'`
	}

	finish(options: {
		handleId: string
		status: Exclude<AsyncToolRunStatus, 'running'>
		endedAt: number
		summary?: string | null
		error?: string | null
	}): boolean {
		this.ensureTable()
		const updated = this.#sql<{ handleId: string }>`UPDATE hare_async_tools
			SET status = ${options.status},
				ended_at = ${options.endedAt},
				summary = ${options.summary ?? null},
				error = ${options.error ?? null}
			WHERE handle_id = ${options.handleId} AND status = 'running'
			RETURNING handle_id AS handleId`
		return updated.length > 0
	}

	queueDelivery(handleId: string, text: string) {
		this.ensureTable()
		this.#emptyDeliveryThreads.clear()
		void this.#sql`UPDATE hare_async_tools
			SET delivery_pending = 1, delivery_text = ${text}
			WHERE handle_id = ${handleId}`
	}

	listPendingDeliveries(threadId: string): { handleId: string; text: string }[] {
		this.ensureTable()
		if (this.#emptyDeliveryThreads.has(threadId)) return []
		const rows = this.#sql<{ handleId: string; text: string }>`SELECT
			handle_id AS handleId,
			delivery_text AS text
		FROM hare_async_tools
		WHERE thread_id = ${threadId} AND delivery_pending = 1 AND delivery_text IS NOT NULL
		ORDER BY ended_at ASC`
		if (rows.length === 0) this.#emptyDeliveryThreads.add(threadId)
		return rows
	}

	clearPendingDelivery(handleId: string) {
		this.ensureTable()
		void this.#sql`UPDATE hare_async_tools
			SET delivery_pending = 0
			WHERE handle_id = ${handleId}`
	}
}

export function makeAsyncToolEventFrame(row: {
	handleId: string
	threadId: string
	toolCallId: string
	toolName: string
	serverId?: string | null
	status: AsyncToolRunStatus
	startedAt: number
	deadlineAt: number
	endedAt?: number | null
	summary?: string | null
	error?: string | null
}): AsyncToolEventFrame {
	return {
		type: 'hare_async_tool_event',
		event: {
			kind: row.status === 'running' ? 'started' : row.status,
			handleId: row.handleId,
			threadId: row.threadId,
			toolCallId: row.toolCallId,
			toolName: row.toolName,
			serverId: row.serverId ?? null,
			status: row.status,
			startedAt: row.startedAt,
			deadlineAt: row.deadlineAt,
			endedAt: row.endedAt ?? null,
			summary: row.summary ?? null,
			error: row.error ?? null,
		},
	}
}
