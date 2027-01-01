// Pure metadata and problem-location helpers for agent settings tabs and collapsible groups.
import { type AgentDefinition, parseDefinition } from '@hare/definition'
import { DEFAULT_FALLBACK_MODEL_ID } from '@hare/kit/browser'
import { flushSync } from 'react-dom'

/** The settings tabs in display order, each with the definition fields it edits. */
export const SETTINGS_TABS = [
	{
		id: 'general',
		label: 'General',
		fields: ['name', 'description', 'persona', 'instructions'],
	},
	{
		id: 'capabilities',
		label: 'Capabilities',
		fields: ['tools', 'mcp', 'subAgents', 'memory', 'blocks'],
	},
	{ id: 'voice', label: 'Voice', fields: ['voice'] },
	{ id: 'automations', label: 'Automations', fields: ['schedules', 'workflows'] },
	{
		id: 'advanced',
		label: 'Advanced',
		fields: ['model', 'limits', 'timezone', 'loop', 'session', 'responseSchema', 'tracing'],
	},
] as const

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id']

/** The groups closed by default, each with the definition fields inside it. */
export const ADVANCED_GROUPS = {
	model: {
		title: 'Advanced model settings',
		summary: 'Fallback model, timeout, caching, sampling and provider options.',
		fields: [
			'model.fallbackId',
			'model.requestTimeoutMs',
			'model.sessionAffinity',
			'model.sampling.temperature',
			'model.sampling.topP',
			'model.sampling.maxOutputTokens',
			'model.sampling.presencePenalty',
			'model.sampling.frequencyPenalty',
			'model.sampling.seed',
			'model.sampling.stopSequences',
			'model.providerOptions',
		],
	},
	spending: {
		title: 'Advanced spending settings',
		summary: 'What scheduled and webhook turns do at the cap.',
		fields: ['limits.capMode', 'limits.eventHardCeilingUsd'],
	},
	conversation: {
		title: 'Conversation',
		summary: 'Messages sent during a reply, reasoning, step limit and stall timeout.',
		fields: [
			'loop.messageConcurrency',
			'loop.sendReasoning',
			'loop.maxSteps',
			'loop.stallTimeoutMs',
		],
	},
	compaction: {
		title: 'Compaction',
		summary: 'How long threads are shortened to fit the model.',
		fields: [
			'session.compaction.enabled',
			'session.compactAfterTokens',
			'session.keepRecentTokens',
			'session.summaryRoundTokens',
			'session.summaryTimeoutMs',
			'session.overflowGuardTokens',
			'session.mediaEviction',
		],
	},
	structuredOutput: {
		title: 'Structured output',
		summary: 'A JSON Schema for answers outside chat and voice.',
		fields: ['responseSchema'],
	},
	tracing: {
		title: 'Tracing (OTLP)',
		summary: 'Send spans for turns and tool calls to your own collector.',
		fields: ['tracing.enabled', 'tracing.endpoint', 'tracing.content'],
	},
	tools: {
		title: 'Advanced tool settings',
		summary: 'How much of a tool result the model reads.',
		fields: ['tools.maxResultChars'],
	},
	mcp: {
		title: 'Advanced MCP settings',
		summary: 'How long a turn waits for servers to connect.',
		fields: ['mcp.connectTimeoutMs'],
	},
	subAgents: {
		title: 'Advanced sub-agent settings',
		summary: 'Copies of this agent, their model and depth, time limits and how many run at once.',
		fields: [
			'subAgents.ephemeral',
			'subAgents.maxBudgetMs',
			'subAgents.noProgressBudgetMs',
			'subAgents.maxConcurrent',
		],
	},
	memory: {
		title: 'Advanced memory settings',
		summary: 'How much the agent keeps about each member.',
		fields: ['memory.maxTokens'],
	},
	voice: {
		title: 'Advanced voice settings',
		summary: 'Spoken text cleanup and noise filtering.',
		fields: ['voice.plainSpeech', 'voice.minTranscriptChars'],
	},
	schedules: {
		title: 'Advanced schedule settings',
		summary: 'How many tasks are allowed and how often they may run.',
		fields: ['schedules.maxPerAgent', 'schedules.minIntervalMinutes'],
	},
} as const satisfies Record<string, { title: string; summary: string; fields: readonly string[] }>

export type AdvancedGroupId = keyof typeof ADVANCED_GROUPS

const GROUP_IDS = Object.keys(ADVANCED_GROUPS) as AdvancedGroupId[]

/** Whether `name` is `field` or something inside it, e.g. `blocks[0].label` in `blocks`. */
function within(options: { field: string; name: string }) {
	const { field, name } = options
	if (name === field) return true
	if (name.length <= field.length || !name.startsWith(field)) return false
	const sep = name.charCodeAt(field.length)
	return sep === 46 || sep === 91
}

const groupHolds = (options: { group: AdvancedGroupId; name: string }) =>
	ADVANCED_GROUPS[options.group].fields.some((field) => within({ field, name: options.name }))

function readSegments(value: unknown, segments: readonly string[]): unknown {
	let at = value
	for (let i = 0; i < segments.length; i += 1) {
		if (at === null || at === undefined) return undefined
		at = (at as Record<string, unknown>)[segments[i]!]
	}
	return at
}

/** Every schema default. The three required fields are placeholders; no advanced group holds them. */
const DEFAULTS = parseDefinition({
	name: 'default',
	model: { id: DEFAULT_FALLBACK_MODEL_ID },
	instructions: '',
})

interface CompiledGroupField {
	readonly segments: readonly string[]
	readonly defaultValue: unknown
	readonly defaultJson: string | undefined
}

function compileGroupFields(): Record<AdvancedGroupId, readonly CompiledGroupField[]> {
	const result = {} as Record<AdvancedGroupId, readonly CompiledGroupField[]>
	for (const group of GROUP_IDS) {
		result[group] = ADVANCED_GROUPS[group].fields.map((path): CompiledGroupField => {
			const segments = path.split('.')
			const defaultValue = readSegments(DEFAULTS, segments)
			return {
				segments,
				defaultValue,
				defaultJson: JSON.stringify(defaultValue),
			}
		})
	}
	return result
}

const COMPILED_GROUP_FIELDS = compileGroupFields()

/** How many of a group's settings differ from their defaults. */
export function customizedCount(options: { definition: AgentDefinition; group: AdvancedGroupId }) {
	const fields = COMPILED_GROUP_FIELDS[options.group]
	let count = 0
	for (let i = 0; i < fields.length; i += 1) {
		const field = fields[i]!
		const current = readSegments(options.definition, field.segments)
		if (current === field.defaultValue) continue
		if (typeof current === 'number' && Number.isNaN(current)) {
			if (field.defaultJson !== 'null') count += 1
			continue
		}
		if (
			current === null ||
			field.defaultValue === null ||
			typeof current !== 'object' ||
			typeof field.defaultValue !== 'object'
		) {
			count += 1
			continue
		}
		if (JSON.stringify(current) !== field.defaultJson) count += 1
	}
	return count
}

/** Form field names that currently fail validation, whether or not their control is on screen. */
export function problemNames(fieldMeta: Record<string, { isValid: boolean } | undefined>) {
	const out: string[] = []
	for (const name in fieldMeta) {
		if (fieldMeta[name]?.isValid === false) out.push(name)
	}
	return out
}

/** The first message at or inside `name`, for a list row whose own fields show no message. */
export function problemMessage(options: {
	fieldMeta: Record<string, { errors: unknown[] } | undefined>
	name: string
}): string | null {
	const { fieldMeta, name: field } = options
	for (const name in fieldMeta) {
		if (!within({ field, name })) continue
		const message = fieldMeta[name]?.errors[0]
		if (typeof message === 'string') return message
	}
	return null
}

export const groupHasProblem = (options: { group: AdvancedGroupId; problems: readonly string[] }) =>
	options.problems.some((name) => groupHolds({ group: options.group, name }))

/** The tab to show and the groups to open for a failed save: the current tab if it has a problem. */
export function locateProblems(options: {
	problems: readonly string[]
	currentTab: SettingsTabId
}): { tab: SettingsTabId; groups: AdvancedGroupId[] } {
	const { problems, currentTab } = options
	const inTab = (tab: (typeof SETTINGS_TABS)[number]) =>
		problems.filter((name) => tab.fields.some((field) => within({ field, name })))
	const broken = SETTINGS_TABS.filter((tab) => inTab(tab).length > 0)
	const tab = broken.find(({ id }) => id === currentTab) ?? broken[0]
	if (!tab) return { tab: currentTab, groups: [] }
	const names = inTab(tab)
	return {
		tab: tab.id,
		groups: GROUP_IDS.filter((group) => groupHasProblem({ group, problems: names })),
	}
}

/**
 * Applies `reveal` (tab and group state) and moves focus to the first control marked `data-problem`, or to
 * the first error message when the problem has no control of its own, such as a list that is too long.
 */
export function revealAndFocusProblem(options: { form: HTMLElement | null; reveal: () => void }) {
	flushSync(options.reveal)
	const target =
		options.form?.querySelector<HTMLElement>('[data-problem]') ??
		options.form?.querySelector<HTMLElement>('[data-slot="field-error"]')
	if (!target) return
	if (!target.hasAttribute('data-problem')) target.tabIndex = -1
	target.focus({ preventScroll: true })
	target.scrollIntoView({ block: 'center' })
}
