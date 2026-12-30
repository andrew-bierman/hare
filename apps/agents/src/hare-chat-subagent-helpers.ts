import type { AgentDefinition } from '@hare/definition'

export interface InlineWorkerConfig {
	name: string
	instructions: string
	modelId?: string
	toolsAllowlist: string[]
}

/** Instructions added for a copy of the agent working on one task. */
export const EPHEMERAL_BRIEFING = `You are now a subagent: a copy of yourself handling one task from the main conversation, which you cannot see. Do only the task you are given. Nobody can answer questions while you work, so make reasonable assumptions and say which. Your final reply is returned to the main conversation: put the result there, complete and concise.`

/** Where a run sits below the member's thread, saved by the parent that started it. */
export interface SubAgentScope {
	/** 1 for a run started by a top-level thread. */
	depth: number
	/** The deepest a run may go, from the settings of the agent in the thread. */
	maxDepth: number
	/** Runs this one may start over its life, out of the request's allowance; null is no cap. */
	spawnAllowance: number | null
	/** Set for a copy of the agent: the only MCP servers it may use, those its parent had. */
	ephemeral?: { mcpServers: string[] }
}

/** A run saved before scopes existed: one level, and no subagents of its own. */
export const DEFAULT_SCOPE: SubAgentScope = { depth: 1, maxDepth: 1, spawnAllowance: null }

/**
 * A copy of the agent: its own model (or the override), tools, connectors and limits. Memory is the
 * member's, but the copy's thread is new and ends with its answer, so history search has nothing to
 * read, and it may start copies of itself only, never other agents or workers.
 */
export function applyEphemeralOverrides(
	def: AgentDefinition,
	mcpServers: readonly string[],
): AgentDefinition {
	const allowed = new Set(mcpServers)
	const { model } = def.subAgents.ephemeral
	return {
		...def,
		instructions: [def.instructions, EPHEMERAL_BRIEFING].filter(Boolean).join('\n\n'),
		model: {
			...def.model,
			...(model !== 'inherit' && { id: model }),
		},
		// Its answer goes back to the parent as text, not to an API caller.
		responseSchema: null,
		tools: { ...def.tools, historySearch: false },
		mcp: { ...def.mcp, servers: def.mcp.servers.filter((s) => allowed.has(s.name)) },
	}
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
			ephemeral: { ...def.subAgents.ephemeral, enabled: false },
			agents: [],
			workers: [],
		},
	}
}

/**
 * The definition a sub-agent run uses. It ends with its answer, so it gets nothing that reports later
 * (reminders, background tools), and it never hands work to other agents or workers: at most, when
 * the depth allows, to copies of itself. An inline worker also gets only its allowlist: no MCP servers.
 */
export function asSubAgentDefinition(
	def: AgentDefinition,
	{ worker, scope }: { worker?: InlineWorkerConfig; scope?: SubAgentScope } = {},
): AgentDefinition {
	const base = worker
		? applyInlineWorkerOverrides(def, worker)
		: scope?.ephemeral
			? applyEphemeralOverrides(def, scope.ephemeral.mcpServers)
			: def
	return {
		...base,
		subAgents: { ...base.subAgents, agents: [], workers: [] },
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
	scope: SubAgentScope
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
	scope: SubAgentScope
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
		typeof v.orgId === 'string' &&
		typeof v.scope === 'object' &&
		v.scope !== null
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

/** The detached run options of a background sub-agent; `onTaskFinished` reports how it ended. */
export function subAgentDetachedConfig(def: AgentDefinition) {
	return {
		onFinish: 'onTaskFinished',
		maxBudgetMs: def.subAgents.maxBudgetMs,
		noProgressBudgetMs: def.subAgents.noProgressBudgetMs,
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
		this.#sql`CREATE TABLE IF NOT EXISTS hare_sub_agent_scope (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			scope_json TEXT NOT NULL)`
		this.#tableReady = true
	}

	readIdentity(hasParent: boolean): SubAgentIdentity | undefined {
		if (this.#identity) return this.#identity
		if (!hasParent) return undefined
		this.ensureTable()
		const [row] = this.#sql<
			Omit<SubAgentIdentity, 'inlineWorker' | 'scope'> & {
				configJson: string | null
				scopeJson: string | null
			}
		>`SELECT s.sub_agent_id AS subAgentId, s.parent_agent_id AS parentAgentId,
			s.user_id AS userId, s.org_id AS orgId, i.config_json AS configJson,
			p.scope_json AS scopeJson
			FROM hare_sub_agent s
			LEFT JOIN hare_sub_agent_inline i ON i.id = s.id
			LEFT JOIN hare_sub_agent_scope p ON p.id = s.id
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
			// Unlike the worker config, a scope that does not parse throws: it limits what the run may do.
			scope: row.scopeJson ? (JSON.parse(row.scopeJson) as SubAgentScope) : DEFAULT_SCOPE,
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
		this.#sql`INSERT OR REPLACE INTO hare_sub_agent_scope (id, scope_json)
			VALUES (1, ${JSON.stringify(input.scope)})`
		const resolved: SubAgentIdentity = {
			subAgentId: input.subAgentId,
			parentAgentId: input.parentAgentId,
			userId: input.userId,
			orgId: input.orgId,
			...(input.inlineWorker && { inlineWorker: input.inlineWorker }),
			scope: input.scope,
		}
		this.#identity = resolved
		return resolved
	}
}
