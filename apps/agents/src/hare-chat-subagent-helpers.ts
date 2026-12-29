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
