import type { AgentDefinition, MilestoneMode, SubAgentMode } from '@hare/definition'

export interface InlineWorkerConfig {
	name: string
	instructions: string
	modelId?: string
	toolsAllowlist: string[]
}

/** Applies inline worker overrides (instructions, model, least-privilege tools, depth-1 isolation). */
export function applyInlineWorkerOverrides(
	def: AgentDefinition,
	worker: InlineWorkerConfig,
): AgentDefinition {
	const allow = new Set(worker.toolsAllowlist)
	return {
		...def,
		instructions: worker.instructions,
		model: {
			...def.model,
			...(worker.modelId ? { id: worker.modelId as AgentDefinition['model']['id'] } : {}),
		},
		memory: {
			...def.memory,
			enabled: false,
		},
		tools: {
			...def.tools,
			toolSearch: allow.has('toolSearch'),
			webSearch: allow.has('webSearch'),
			webFetch: allow.has('webFetch'),
			reminders: allow.has('reminders'),
			historySearch: allow.has('historySearch'),
			workspace: allow.has('workspace'),
			codeExecution: allow.has('codeExecution'),
			browser: allow.has('browser'),
		},
		subAgents: {
			...def.subAgents,
			agents: [],
			workers: [],
		},
	}
}

/**
 * The definition a sub-agent run uses. It ends with its answer, so it gets nothing that reports later
 * (reminders, background tools). An inline worker also gets only its allowlist: no MCP servers.
 */
export function asSubAgentDefinition(
	def: AgentDefinition,
	worker: InlineWorkerConfig | undefined,
): AgentDefinition {
	const base = worker ? applyInlineWorkerOverrides(def, worker) : def
	return {
		...base,
		tools: {
			...base.tools,
			reminders: false,
			async: { ...base.tools.async, enabled: false, tools: [] },
		},
		...(worker && { mcp: { ...base.mcp, servers: [] } }),
	}
}

/** Whether the SDK turned a run away because `maxConcurrentAgentTools` runs were already going. */
export function isRefusedForSlots(result: { status: string; error?: string }) {
	return result.status === 'error' && !!result.error?.startsWith('maxConcurrentAgentTools')
}

/** Trusted identity persisted inside a sub-agent child facet's own SQLite table. */
export interface SubAgentIdentity {
	subAgentId: string
	parentAgentId: string
	userId: string
	orgId: string
	inlineWorker?: InlineWorkerConfig
}

/** Envelope sent from parent to child on `runAgentTool`; never part of the model's `inputSchema`. */
export interface SubAgentInput {
	__hareSubAgent: true
	task: string
	subAgentId: string
	parentAgentId: string
	userId: string
	orgId: string
	inlineWorker?: InlineWorkerConfig
}

export function isSubAgentInput(value: unknown): value is SubAgentInput {
	if (!value || typeof value !== 'object') return false
	const v = value as Record<string, unknown>
	return (
		v.__hareSubAgent === true &&
		typeof v.task === 'string' &&
		typeof v.subAgentId === 'string' &&
		typeof v.parentAgentId === 'string' &&
		typeof v.userId === 'string' &&
		typeof v.orgId === 'string'
	)
}

export function subAgentSlug(name: string, fallback: string) {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 40)
	return slug || fallback.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 24)
}

/**
 * Detached config for a background sub-agent. `onMilestones` is sent only when the entry opts in
 * (background mode and non-empty names); wait entries and empty names omit the field entirely.
 */
export function subAgentDetachedConfig(
	def: AgentDefinition,
	entry: {
		mode: SubAgentMode
		milestones?: { names: string[]; mode?: MilestoneMode }
	},
): {
	notify: true
	maxBudgetMs: number
	noProgressBudgetMs: number
	onMilestones?: { names: string[]; mode: MilestoneMode }
} {
	const names = entry.milestones?.names
	const onMilestones =
		entry.mode === 'background' && names && names.length > 0
			? { names, mode: entry.milestones?.mode ?? 'narrate' }
			: undefined
	return {
		notify: true,
		maxBudgetMs: def.subAgents.maxBudgetMs,
		noProgressBudgetMs: def.subAgents.noProgressBudgetMs,
		...(onMilestones && { onMilestones }),
	}
}

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

/**
 * Durable Object SQLite store for sub-agent facet identity and inline worker config.
 */
export class HareSubAgentStore {
	readonly #sql: SqlExec
	#identity: SubAgentIdentity | undefined
	#tableReady = false

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#tableReady) return
		this.#sql`CREATE TABLE IF NOT EXISTS hare_sub_agent (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			sub_agent_id TEXT NOT NULL,
			parent_agent_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			org_id TEXT NOT NULL)`
		this.#sql`CREATE TABLE IF NOT EXISTS hare_sub_agent_inline (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			config_json TEXT NOT NULL)`
		this.#tableReady = true
	}

	readIdentity(hasParent: boolean): SubAgentIdentity | undefined {
		if (this.#identity) return this.#identity
		if (!hasParent) return undefined
		this.ensureTable()
		const [row] = this.#sql<
			Omit<SubAgentIdentity, 'inlineWorker'> & { configJson: string | null }
		>`SELECT s.sub_agent_id AS subAgentId, s.parent_agent_id AS parentAgentId,
			s.user_id AS userId, s.org_id AS orgId, i.config_json AS configJson
			FROM hare_sub_agent s
			LEFT JOIN hare_sub_agent_inline i ON i.id = s.id
			WHERE s.id = 1`
		if (!row) return undefined
		let inlineWorker: InlineWorkerConfig | undefined
		if (row.configJson) {
			try {
				inlineWorker = JSON.parse(row.configJson) as InlineWorkerConfig
			} catch {
				// Ignore malformed inline config
			}
		}
		const resolved: SubAgentIdentity = {
			subAgentId: row.subAgentId,
			parentAgentId: row.parentAgentId,
			userId: row.userId,
			orgId: row.orgId,
			...(inlineWorker && { inlineWorker }),
		}
		this.#identity = resolved
		return resolved
	}

	saveIdentity(input: SubAgentInput): SubAgentIdentity {
		this.ensureTable()
		this
			.#sql`INSERT OR REPLACE INTO hare_sub_agent (id, sub_agent_id, parent_agent_id, user_id, org_id)
			VALUES (1, ${input.subAgentId}, ${input.parentAgentId}, ${input.userId}, ${input.orgId})`
		if (input.inlineWorker) {
			this.#sql`INSERT OR REPLACE INTO hare_sub_agent_inline (id, config_json)
				VALUES (1, ${JSON.stringify(input.inlineWorker)})`
		}
		const resolved: SubAgentIdentity = {
			subAgentId: input.subAgentId,
			parentAgentId: input.parentAgentId,
			userId: input.userId,
			orgId: input.orgId,
			...(input.inlineWorker && { inlineWorker: input.inlineWorker }),
		}
		this.#identity = resolved
		return resolved
	}
}
