import type { z } from 'zod'
import type { apiV1Catalog } from './api-v1'
import { agentDefinitionJsonSchema } from './json-schema'
import { type AgentDefinition, PROVIDER_DEFAULT, type ToolApprovalGroup } from './schema'
import type { EffectiveDescriptor } from './settings-effective'

export type CatalogModel = z.infer<typeof apiV1Catalog>['models'][number]

export interface SettingsElement {
	type: string
	props: Record<string, unknown>
	children?: string[]
}

export interface SettingsSpec {
	root: string
	elements: Record<string, SettingsElement>
	state: { definition: AgentDefinition }
}

/**
 * The control a client renders for a field. The server picks it from the field's kind, once, so the web app
 * and the SwiftUI app show the same control for the same setting instead of each laying the form out by hand.
 */
export const SETTINGS_CONTROLS = [
	'switch',
	'segmented',
	'radio-cards',
	'combobox',
	'slider',
	'stepper',
	'editor',
	'text',
	'list',
] as const
export type SettingsControl = (typeof SETTINGS_CONTROLS)[number]

/** Two or three options read at a glance as a segmented control; four to eight as cards; more needs search. */
export function controlForOptions(count: number): SettingsControl {
	if (count <= 3) return 'segmented'
	if (count <= 8) return 'radio-cards'
	return 'combobox'
}

/**
 * A bounded number with at most a hundred steps reads as a slider; a wide range, or one that can be left blank
 * for a provider default, is typed and stepped. `scale` converts the stored unit to the shown one.
 */
export function controlForNumber(input: {
	min: number | null
	max: number | null
	step: number
	scale: number
	nullable: boolean
}): SettingsControl {
	const { min, max, step, scale, nullable } = input
	if (nullable || min === null || max === null || step <= 0) return 'stepper'
	return (max - min) / scale / step <= 100 ? 'slider' : 'stepper'
}

type CatalogKind = 'chat' | 'tts' | 'stt'

type FieldSource =
	| { kind: 'schema' }
	| { kind: 'catalog'; catalog: CatalogKind }
	| { kind: 'speaker' }
	| { kind: 'effort' }
	| { kind: 'json' }
	| { kind: 'orgAgents' }

interface LayoutField {
	path: string
	label: string
	hint?: string
	/** A consequence worth reading before flipping a switch, shown beside it. */
	helper?: string
	source?: FieldSource
	scale?: number
	step?: number
	multiline?: boolean
	rows?: number
	placeholder?: string
	options?: Record<string, string>
	/** The effective value shown under the control. */
	effective?: EffectiveDescriptor
	/** A tool group: the boolean, plus the approval mode it uses while on (`tools.approval.<group>`). */
	approval?: string
	approvalOptions?: Record<string, string>
	/** Live connection state the web app shows for each row of a list. */
	live?: 'mcp'
}

interface LayoutSection {
	id: string
	title: string
	footer: string | null
	fields: LayoutField[]
	/** Rare settings: hidden behind the page's Advanced disclosure until asked for. */
	advanced?: boolean
	/** Filled in from the definition at build time (`blocks`), and skipped when it has no fields. */
	dynamic?: 'blocks'
	effective?: EffectiveDescriptor
}

interface LayoutPage {
	id: string
	title: string
	/** Always visible: never collapsed, never filtered out by search. */
	basics?: boolean
	sections: LayoutSection[]
}

interface ItemField {
	key: string
	label: string
	kind: 'toggle' | 'choice' | 'text'
	options?: string[]
	optionLabels?: Record<string, string>
}

/**
 * Data panels the web app renders next to the fields (a member's memory, the schedule list, webhooks). They
 * are not definition fields, so a client that doesn't know a panel simply skips it.
 */
const SETTINGS_PANELS: ReadonlyArray<{ id: string; title: string; page: string | null }> = [
	{ id: 'memory', title: 'Your memory', page: 'page-chat' },
	{ id: 'schedules', title: 'Recurring tasks', page: 'page-schedules' },
	{ id: 'webhooks', title: 'Webhooks', page: null },
]

const TOOL_GROUPS: ReadonlyArray<{
	group: ToolApprovalGroup
	label: string
	hint: string
	helper?: string
}> = [
	{
		group: 'webSearch',
		label: 'Web search',
		hint: 'Search the web.',
		helper: 'Each search is charged.',
	},
	{ group: 'webFetch', label: 'Web fetch', hint: 'Read a web page.' },
	{ group: 'reminders', label: 'Reminders', hint: 'Schedule a message for later.' },
	{
		group: 'historySearch',
		label: 'History search',
		hint: 'Search this thread, including compacted messages.',
	},
	{
		group: 'workspace',
		label: 'Workspace',
		hint: 'Read and write files in a per-thread workspace.',
	},
]

const APPROVAL_LABELS: Record<string, string> = { always: 'Always', ask: 'Ask' }

/**
 * The whole settings screen, one page (topic) per group. Layout lives here, server-side, so both clients
 * render the same form; the `control` each field gets is derived from its kind, never written per field.
 */
const SETTINGS_LAYOUT: LayoutPage[] = [
	{
		id: 'basics',
		title: 'Basics',
		basics: true,
		sections: [
			{
				id: 'agent',
				title: 'Agent',
				footer: null,
				fields: [
					{ path: 'name', label: 'Name' },
					{ path: 'description', label: 'Description', multiline: true, rows: 2 },
				],
			},
			{
				id: 'instructions',
				title: 'Instructions',
				footer: 'Followed in every turn. Changes apply from the next message.',
				fields: [
					{ path: 'instructions', label: 'Standing instructions', multiline: true, rows: 10 },
				],
			},
			{
				id: 'model',
				title: 'Model',
				footer:
					'Workers AI and AI Gateway catalog models that call tools, priced from the live catalog. Changes apply from the next turn.',
				fields: [
					{ path: 'model.id', label: 'Chat model', source: { kind: 'catalog', catalog: 'chat' } },
					{
						path: 'model.reasoningEffort',
						label: 'Reasoning effort',
						source: { kind: 'effort' },
						effective: { kind: 'effort', modelPath: 'model.id' },
					},
					{
						path: 'model.fallbackId',
						label: 'Fallback model',
						hint: 'Answers when the chat model fails or times out, and writes compaction summaries.',
						source: { kind: 'catalog', catalog: 'chat' },
						effective: { kind: 'effort', modelPath: 'model.fallbackId' },
					},
				],
			},
			{
				id: 'spend',
				title: 'Spend',
				footer: null,
				fields: [
					{
						path: 'limits.dailyCapUsd',
						label: 'Daily spend cap (USD)',
						hint: 'The most this agent may be charged in a day, in its time zone, as billed (markup included). A turn stops after the step that reaches it; 0 stops every turn.',
						step: 0.5,
						effective: { kind: 'capReset' },
					},
					{
						path: 'limits.capMode',
						label: 'Cap mode',
						hint: 'Hard stops every turn at the daily cap. Soft events never blocks user turns, and downgrades event and schedule turns to the fallback model until the event hard ceiling.',
						options: { hard: 'Hard', soft_events: 'Soft events' },
					},
				],
			},
			{
				id: 'tuning',
				title: 'Model tuning',
				footer: null,
				advanced: true,
				fields: [
					{
						path: 'model.requestTimeoutMs',
						label: 'Request timeout (seconds)',
						hint: 'After this the call is abandoned and the fallback model answers.',
						scale: 1000,
						step: 5,
					},
					{
						path: 'model.sessionAffinity',
						label: 'Session affinity',
						hint: "Route a thread's turns to the same replica so its prompt prefix stays cached.",
						helper: 'Turning this off stops prompt-prefix cache reuse across replicas.',
						effective: { kind: 'promptCaching' },
					},
				],
			},
			{
				id: 'sampling',
				title: 'Sampling',
				footer:
					'Leave blank to use the provider default. Applied per leg (primary and fallback) with fallback clamping when the fallback model belongs to a different provider.',
				advanced: true,
				effective: { kind: 'sampling' },
				fields: [
					{ path: 'model.sampling.temperature', label: 'Temperature', step: 0.1 },
					{ path: 'model.sampling.topP', label: 'Top P', step: 0.05 },
					{ path: 'model.sampling.maxOutputTokens', label: 'Max output tokens', step: 64 },
					{ path: 'model.sampling.presencePenalty', label: 'Presence penalty', step: 0.1 },
					{ path: 'model.sampling.frequencyPenalty', label: 'Frequency penalty', step: 0.1 },
					{ path: 'model.sampling.seed', label: 'Seed' },
				],
			},
			{
				id: 'spend-limits',
				title: 'Spend limits',
				footer: null,
				advanced: true,
				fields: [
					{
						path: 'limits.eventHardCeilingUsd',
						label: 'Event hard ceiling (USD)',
						hint: 'Hard daily ceiling for event and schedule turns in soft events mode. Leave empty to use 2× the daily cap.',
						step: 0.5,
						effective: { kind: 'eventCeiling' },
					},
				],
			},
			{
				id: 'time-zone',
				title: 'Time zone',
				footer: null,
				advanced: true,
				fields: [
					{
						path: 'timezone',
						label: 'Time zone',
						hint: 'IANA name, e.g. America/New_York. Recurring cron schedules run in UTC.',
					},
				],
			},
		],
	},
	{
		id: 'chat',
		title: 'Chat',
		sections: [
			{
				id: 'conversation',
				title: 'Conversation',
				footer: null,
				fields: [
					{
						path: 'loop.messageConcurrency',
						label: 'Messages sent during a reply',
						options: {
							queue: 'Queue: answer each in turn',
							latest: 'Latest: answer only the newest',
							merge: 'Merge: answer them together',
							debounce: 'Debounce: wait for a pause, then answer',
						},
					},
					{
						path: 'loop.maxSteps',
						label: 'Steps per turn',
						hint: 'Model calls and tool rounds, 1–25.',
					},
					{
						path: 'loop.stallTimeoutMs',
						label: 'Stall timeout (seconds)',
						hint: 'A turn with no progress for this long is stopped.',
						scale: 1000,
						step: 5,
					},
				],
			},
			{
				id: 'memory',
				title: 'Memory',
				footer: 'Durable facts about each member, kept across conversations.',
				fields: [
					{
						path: 'memory.enabled',
						label: 'Memory',
						hint: 'Keep durable facts about each member across conversations.',
					},
					{ path: 'memory.maxTokens', label: 'Memory size (tokens)', step: 100 },
				],
			},
			{
				id: 'blocks',
				title: 'Context blocks',
				footer:
					'Read-only context the agent sees in every turn. Edit the text a template started with.',
				fields: [],
				dynamic: 'blocks',
			},
			{
				id: 'compaction',
				title: 'Compaction',
				footer: 'Long threads are summarized by the fallback model so they fit the context window.',
				advanced: true,
				fields: [
					{ path: 'session.compactAfterTokens', label: 'Compact after (tokens)', step: 1000 },
					{
						path: 'session.keepRecentTokens',
						label: 'Keep recent (tokens)',
						hint: 'Left verbatim after a compaction; fewer than the trigger.',
						step: 1000,
					},
					{
						path: 'session.trigger',
						label: 'Measure by',
						hint: "Reported counts the model's own input tokens; an estimate counts characters.",
						options: { reported: 'Reported', estimate: 'Estimate' },
					},
					{
						path: 'session.overflowGuardTokens',
						label: 'Overflow guard (tokens)',
						hint: 'Compact before a turn whose input would pass this. 0 turns it off.',
						step: 1000,
					},
				],
			},
			{
				id: 'structured-output',
				title: 'Structured output',
				footer: 'Interactive chat and voice replies always stay plain text.',
				advanced: true,
				fields: [
					{
						path: 'responseSchema',
						label: 'Response schema (JSON Schema)',
						hint: 'Optional draft 2020-12 or draft-07 JSON Schema (root object or array, max 16 KiB) enforced on scheduled, webhook event, API, and sub-agent runs.',
						source: { kind: 'json' },
						rows: 8,
						effective: { kind: 'responseSchema' },
					},
				],
			},
			{
				id: 'tracing',
				title: 'Tracing (OTLP)',
				footer:
					"Exports OpenTelemetry GenAI spans for turns and tool calls via Think's native OTLP tracer.",
				advanced: true,
				effective: { kind: 'tracing' },
				fields: [
					{
						path: 'tracing.enabled',
						label: 'Enable OTLP tracing',
						hint: 'Active by default when an OTLP endpoint (or platform binding) is configured.',
					},
					{
						path: 'tracing.endpoint',
						label: 'OTLP HTTP endpoint',
						hint: 'Self-host / BYO OTLP/JSON traces endpoint (HTTPS, public host). Leave blank to use the platform OTLP binding if configured, or keep tracing off.',
						placeholder: 'https://otel.example.com/v1/traces',
					},
					{
						path: 'tracing.content',
						label: 'Record message & tool payloads',
						hint: 'Metadata only by default: timings, usage, status, ids.',
						helper:
							'Sends message and tool payloads to your collector. Turn on only with a trusted collector.',
					},
				],
			},
		],
	},
	{
		id: 'tools',
		title: 'Tools',
		sections: [
			{
				id: 'tools',
				title: 'Tools',
				footer: "What the agent may use. Hidden tools can't be searched either.",
				fields: [
					{
						path: 'tools.toolSearch',
						label: 'Tool search',
						hint: 'Find and call tools by description instead of listing them all.',
					},
					...TOOL_GROUPS.map((tool) => ({
						path: `tools.${tool.group}`,
						label: tool.label,
						hint: tool.hint,
						helper: tool.helper,
						approval: `tools.approval.${tool.group}`,
						approvalOptions: APPROVAL_LABELS,
						effective: { kind: 'toolApproval' as const, group: tool.group },
					})),
				],
			},
			{
				id: 'tool-limits',
				title: 'Tool limits',
				footer: null,
				advanced: true,
				fields: [
					{
						path: 'tools.maxResultChars',
						label: 'Tool result cap (characters)',
						hint: 'Longer results are cut before the model reads them.',
						step: 500,
					},
				],
			},
		],
	},
	{
		id: 'voice',
		title: 'Voice',
		sections: [
			{
				id: 'voice',
				title: 'Voice',
				footer:
					"Speech models from Workers AI's catalog with their prices. Calls also need voice turned on for the organization.",
				fields: [
					{
						path: 'voice.enabled',
						label: 'Voice calls',
						helper: 'Calls also need voice turned on for the organization.',
					},
					{
						path: 'voice.tts.model',
						label: 'Text to speech',
						source: { kind: 'catalog', catalog: 'tts' },
					},
					{ path: 'voice.tts.speaker', label: 'Speaker', source: { kind: 'speaker' } },
					{
						path: 'voice.stt.model',
						label: 'Speech to text',
						source: { kind: 'catalog', catalog: 'stt' },
					},
					{
						path: 'voice.plainSpeech',
						label: 'Plain speech',
						hint: 'Strip markdown and emoji before speaking.',
					},
					{ path: 'voice.turnInstructions', label: 'Voice instructions', multiline: true, rows: 4 },
				],
			},
			{
				id: 'voice-detection',
				title: 'Voice detection',
				footer: null,
				advanced: true,
				fields: [
					{
						path: 'voice.minTranscriptChars',
						label: 'Shortest transcript (characters)',
						hint: 'Shorter utterances are ignored as noise.',
					},
				],
			},
		],
	},
	{
		id: 'mcp',
		title: 'MCP',
		sections: [
			{
				id: 'mcp',
				title: 'MCP servers',
				footer:
					'Tools from remote MCP servers, found through tool search. Each member signs in for themselves where a server asks. Changes apply once saved.',
				fields: [{ path: 'mcp.servers', label: 'Servers', live: 'mcp' }],
			},
		],
	},
	{
		id: 'sub-agents',
		title: 'Sub-agents',
		sections: [
			{
				id: 'sub-agents',
				title: 'Sub-agents',
				footer:
					'Other agents in this organization this agent can delegate to (depth 1). Each runs its own definition and is gated and billed under both agents.',
				fields: [{ path: 'subAgents.agents', label: 'Sub-agents', source: { kind: 'orgAgents' } }],
			},
			{
				id: 'sub-agent-budgets',
				title: 'Detached budgets',
				footer: 'Limits for background runs that outlive the turn that started them.',
				advanced: true,
				fields: [
					{
						path: 'subAgents.maxBudgetMs',
						label: 'Detached time limit (minutes)',
						scale: 60_000,
						step: 1,
						effective: { kind: 'subAgentBudget', field: 'maxBudgetMs' },
					},
					{
						path: 'subAgents.noProgressBudgetMs',
						label: 'Detached no-progress limit (minutes)',
						scale: 60_000,
						step: 1,
						effective: { kind: 'subAgentBudget', field: 'noProgressBudgetMs' },
					},
					{
						path: 'subAgents.maxConcurrent',
						label: 'Max concurrent sub-agent runs',
						effective: { kind: 'subAgentBudget', field: 'maxConcurrent' },
					},
				],
			},
		],
	},
	{
		id: 'schedules',
		title: 'Schedules',
		sections: [
			{
				id: 'schedules',
				title: 'Scheduled tasks',
				footer: "Recurring prompts that run as metered turns in the agent's time zone.",
				fields: [
					{
						path: 'schedules.enabled',
						label: 'Scheduled tasks',
						hint: 'Allow recurring scheduled tasks to run as metered event turns.',
						helper: 'Every scheduled turn is charged like a turn you started.',
					},
					{
						path: 'schedules.maxPerAgent',
						label: 'Max schedules per agent',
						hint: 'Maximum number of scheduled tasks on this agent (1–50).',
					},
					{
						path: 'schedules.minIntervalMinutes',
						label: 'Minimum interval (minutes)',
						hint: 'Shortest gap allowed between scheduled runs (1–60).',
					},
				],
			},
		],
	},
]

interface PickerOption {
	value: string
	label: string
	detail: string | null
	meta?: { contextWindow: number | null; deprecationDate: string | null }
}

type JsonSchemaNode = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function schemaNodeAt(root: JsonSchemaNode, path: string): JsonSchemaNode | null {
	let node: JsonSchemaNode = root
	for (const segment of path.split('.')) {
		// A numeric segment walks into an array's item schema (`blocks.0.initial`).
		if (/^\d+$/.test(segment) && isRecord(node.items)) {
			node = node.items
			continue
		}
		const props: unknown = node.properties
		if (!isRecord(props)) return null
		const next: unknown = props[segment]
		if (!isRecord(next)) return null
		node = next
	}
	return node
}

/** A string field, with the schema node that describes it when the field may also be null. */
function stringSchemaOf(
	node: JsonSchemaNode,
): { schema: JsonSchemaNode; nullable: boolean } | null {
	if (node.type === 'string') return { schema: node, nullable: false }
	if (!Array.isArray(node.anyOf)) return null
	let schema: JsonSchemaNode | null = null
	for (const branch of node.anyOf) {
		if (!isRecord(branch)) return null
		if (branch.type === 'string') {
			if (schema) return null
			schema = branch
		} else if (branch.type !== 'null') {
			return null
		}
	}
	return schema ? { schema, nullable: true } : null
}

function valueAt(obj: unknown, path: string): unknown {
	let cur: unknown = obj
	for (const segment of path.split('.')) {
		if (!isRecord(cur)) return undefined
		cur = cur[segment]
	}
	return cur
}

function formatUsd(microUsd: number): string {
	return `$${(microUsd / 1_000_000).toFixed(2)}`
}

function formatPrice(kind: CatalogKind, price: Record<string, number>): string | null {
	const entries = Object.entries(price)
	if (entries.length === 0) return null

	if (kind === 'chat') {
		const parts: string[] = []
		if (typeof price.input === 'number') parts.push(`${formatUsd(price.input)} in`)
		if (typeof price.output === 'number') parts.push(`${formatUsd(price.output)} out`)
		for (const [key, value] of entries) {
			if (key !== 'input' && key !== 'output') {
				parts.push(`${formatUsd(value)} ${key}`)
			}
		}
		return `${parts.join(' · ')} per M tokens`
	}

	return entries
		.map(([unit, value]) =>
			unit.startsWith('per ') ? `${formatUsd(value)} ${unit}` : `${formatUsd(value)} per ${unit}`,
		)
		.join(' · ')
}

function enumOptions(node: JsonSchemaNode | null, labels?: Record<string, string>): PickerOption[] {
	const raw = node?.enum
	if (!Array.isArray(raw)) return []
	return raw
		.filter((v): v is string => typeof v === 'string')
		.map((value) => ({ value, label: labels?.[value] ?? value, detail: null }))
}

function formatContext(kind: CatalogKind, contextWindow: number | null): string | null {
	if (kind !== 'chat' || contextWindow === null) return null
	return `${Math.round(contextWindow / 1000)}K context`
}

function capitalize(key: string): string {
	if (key.length === 0) return key
	if (key === 'url') return 'URL'
	return key[0].toUpperCase() + key.slice(1)
}

function parseNumberSchema(
	node: JsonSchemaNode,
): { min: number | null; max: number | null; integer: boolean; nullable: boolean } | null {
	const t = node.type
	if (t === 'integer' || t === 'number') {
		return {
			min: typeof node.minimum === 'number' ? node.minimum : null,
			max: typeof node.maximum === 'number' ? node.maximum : null,
			integer: t === 'integer',
			nullable: false,
		}
	}

	if (Array.isArray(node.anyOf)) {
		const constants: number[] = []
		const ranges: JsonSchemaNode[] = []
		let nullable = false
		for (const branch of node.anyOf) {
			if (!isRecord(branch)) return null
			if (typeof branch.const === 'number') {
				constants.push(branch.const)
			} else if (branch.type === 'integer' || branch.type === 'number') {
				ranges.push(branch)
			} else if (branch.type === 'null') {
				nullable = true
			} else {
				return null
			}
		}
		if (ranges.length === 1) {
			const range = ranges[0]
			const mins = [...constants]
			const maxs = [...constants]
			if (typeof range.minimum === 'number') mins.push(range.minimum)
			if (typeof range.maximum === 'number') maxs.push(range.maximum)
			return {
				min: mins.length > 0 ? Math.min(...mins) : null,
				max: maxs.length > 0 ? Math.max(...maxs) : null,
				integer: range.type === 'integer',
				nullable,
			}
		}
	}

	return null
}

/** The most options a dependent picker can show at once (efforts per model, speakers per voice model). */
function widestOptionSet(byKey: Record<string, PickerOption[]>): number {
	return Object.values(byKey).reduce((widest, options) => Math.max(widest, options.length), 0)
}

function itemFieldsOf(
	node: JsonSchemaNode,
	source: FieldSource,
	orgAgents: ReadonlyArray<{ id: string; name: string }>,
): ItemField[] {
	const itemProps =
		isRecord(node.items) && isRecord(node.items.properties) ? node.items.properties : {}
	const fields: ItemField[] = Object.entries(itemProps).map(([key, propSchema]) => {
		if (isRecord(propSchema) && propSchema.type === 'boolean') {
			return { key, label: capitalize(key), kind: 'toggle' }
		}
		if (isRecord(propSchema) && propSchema.type === 'string' && Array.isArray(propSchema.enum)) {
			return {
				key,
				label: capitalize(key),
				kind: 'choice',
				options: propSchema.enum.filter((v): v is string => typeof v === 'string'),
			}
		}
		return { key, label: capitalize(key), kind: 'text' }
	})
	if (source.kind !== 'orgAgents') return fields
	// Sub-agents are other agents in the caller's org: offer them by name instead of asking for an id.
	return fields.map((field) =>
		field.key === 'agentId'
			? {
					key: 'agentId',
					label: 'Agent',
					kind: 'choice',
					options: orgAgents.map((agent) => agent.id),
					optionLabels: Object.fromEntries(orgAgents.map((agent) => [agent.id, agent.name])),
				}
			: field,
	)
}

function buildFieldElement(options: {
	field: LayoutField
	schema: JsonSchemaNode
	definition: AgentDefinition
	canEdit: boolean
	sent: { model: string; fallback: string }
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
	orgAgents: ReadonlyArray<{ id: string; name: string }>
}): SettingsElement {
	const { field, schema, definition, canEdit, sent, catalog, orgAgents } = options
	const source = field.source ?? { kind: 'schema' }
	const hint = field.hint ?? null
	const baseProps: Record<string, unknown> = {
		label: field.label,
		hint,
		helper: field.helper ?? null,
		effective: field.effective ?? null,
		disabled: !canEdit,
		value: { $bindState: `/definition/${field.path.replaceAll('.', '/')}` },
	}

	if (source.kind === 'catalog') {
		const models = catalog[source.catalog]
		const pickerOptions: PickerOption[] = models.map((m) => ({
			value: m.id,
			label: m.label,
			// Price and context window, so choosing a model never needs a second screen.
			detail: [formatPrice(source.catalog, m.price), formatContext(source.catalog, m.contextWindow)]
				.filter((part): part is string => part !== null)
				.join(' · '),
			meta: { contextWindow: m.contextWindow, deprecationDate: m.deprecationDate },
		}))
		const current = valueAt(definition, field.path)
		if (typeof current === 'string' && !models.some((m) => m.id === current)) {
			pickerOptions.push({ value: current, label: `${current} (not offered)`, detail: null })
		}
		return { type: 'Picker', props: { ...baseProps, control: 'combobox', options: pickerOptions } }
	}

	if (source.kind === 'effort') {
		const node = schemaNodeAt(schema, field.path)
		const byModel: Record<string, PickerOption[]> = {}
		for (const m of catalog.chat) {
			// Sending nothing is always offered: it is the one choice that needs no knowledge of the model.
			byModel[m.id] = [
				{ value: PROVIDER_DEFAULT, label: 'Provider default', detail: null },
				...m.efforts.map((effort) => ({ value: effort, label: effort, detail: null })),
			]
		}
		return {
			type: 'Picker',
			props: {
				...baseProps,
				control: controlForOptions(widestOptionSet(byModel)),
				options: enumOptions(node, field.options),
				optionsBy: { path: '/definition/model/id', options: byModel },
				sentValue: sent.model,
			},
		}
	}

	if (source.kind === 'speaker') {
		const byModel: Record<string, PickerOption[]> = {}
		for (const m of catalog.tts) {
			byModel[m.id] = m.voices.map((voice) => ({ value: voice, label: voice, detail: null }))
		}
		return {
			type: 'Picker',
			props: {
				...baseProps,
				control: controlForOptions(widestOptionSet(byModel)),
				options: [],
				optionsBy: { path: '/definition/voice/tts/model', options: byModel },
			},
		}
	}

	if (source.kind === 'json') {
		return {
			type: 'TextField',
			props: {
				...baseProps,
				control: 'editor',
				format: 'json',
				multiline: true,
				nullable: true,
				rows: field.rows ?? 8,
			},
		}
	}

	const node = schemaNodeAt(schema, field.path)
	if (!node) return { type: 'Unknown', props: { label: field.label, hint } }

	if (node.type === 'boolean') {
		if (!field.approval) return { type: 'Toggle', props: { ...baseProps, control: 'switch' } }
		const modes = enumOptions(schemaNodeAt(schema, field.approval), field.approvalOptions)
		return {
			type: 'Toggle',
			props: {
				...baseProps,
				control: 'segmented',
				composite: {
					modePath: `/definition/${field.approval.replaceAll('.', '/')}`,
					options: [{ value: 'off', label: 'Off', detail: null }, ...modes],
				},
			},
		}
	}

	const num = parseNumberSchema(node)
	if (num) {
		const step = field.step ?? 1
		const scale = field.scale ?? 1
		return {
			type: 'Stepper',
			props: {
				...baseProps,
				control: controlForNumber({ ...num, step, scale }),
				min: num.min,
				max: num.max,
				step,
				scale,
				integer: num.integer,
				nullable: num.nullable,
				placeholder: field.placeholder ?? (num.nullable ? 'provider default' : null),
			},
		}
	}

	const text = stringSchemaOf(node)
	if (text) {
		const { schema: stringNode, nullable } = text
		if (Array.isArray(stringNode.enum)) {
			const pickerOptions = enumOptions(stringNode, field.options)
			return {
				type: 'Picker',
				props: {
					...baseProps,
					control: controlForOptions(pickerOptions.length),
					options: pickerOptions,
				},
			}
		}
		const maxLength = typeof stringNode.maxLength === 'number' ? stringNode.maxLength : null
		const multiline = field.multiline ?? false
		return {
			type: 'TextField',
			props: {
				...baseProps,
				control: multiline || (maxLength !== null && maxLength >= 500) ? 'editor' : 'text',
				multiline,
				nullable,
				format: typeof stringNode.format === 'string' ? stringNode.format : null,
				rows: field.rows ?? null,
				maxLength,
				placeholder: field.placeholder ?? null,
			},
		}
	}

	if (node.type === 'array' && isRecord(node.items) && node.items.type === 'object') {
		return {
			type: 'ListEditor',
			props: {
				...baseProps,
				control: 'list',
				maxItems: typeof node.maxItems === 'number' ? node.maxItems : null,
				itemFields: itemFieldsOf(node, source, orgAgents),
				live: field.live ?? null,
			},
		}
	}

	return { type: 'Unknown', props: { label: field.label, hint } }
}

/** The fields a section shows: the layout's own, or the definition's context blocks. */
function sectionFields(section: LayoutSection, definition: AgentDefinition): LayoutField[] {
	if (section.dynamic !== 'blocks') return section.fields
	return definition.blocks.map((block, index) => ({
		path: `blocks.${index}.initial`,
		label: block.label,
		hint: block.description || undefined,
		multiline: true,
		rows: 4,
	}))
}

/**
 * Builds the entire agent settings screen as a flat json-render spec so native clients render it and layout
 * changes ship server-side. Every field carries the `control` its kind calls for; clients map that to a native
 * control instead of laying fields out themselves.
 */
export function buildSettingsSpec(input: {
	definition: AgentDefinition
	canEdit: boolean
	sent: { model: string; fallback: string }
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
	/** The org's other agents, offered as sub-agents (scoped by the caller's org, never by the request). */
	orgAgents?: ReadonlyArray<{ id: string; name: string }>
	orgTimezone?: string
}): SettingsSpec {
	const schema = agentDefinitionJsonSchema('input') as JsonSchemaNode
	const elements: Record<string, SettingsElement> = {}
	const rootChildren: string[] = []
	const orgAgents = input.orgAgents ?? []

	if (!input.canEdit) {
		elements['notice-readonly'] = {
			type: 'Notice',
			props: {
				text: 'Only owners and admins can change these settings.',
				tone: 'info',
			},
		}
		rootChildren.push('notice-readonly')
	}

	const pages: Array<{ id: string; title: string }> = []

	for (const page of SETTINGS_LAYOUT) {
		const pageId = `page-${page.id}`
		const sectionIds: string[] = []

		for (const section of page.sections) {
			const fields = sectionFields(section, input.definition)
			if (fields.length === 0) continue
			const sectionId = `section-${page.id}-${section.id}`
			const fieldIds: string[] = []

			for (const field of fields) {
				elements[field.path] = buildFieldElement({
					field,
					schema,
					definition: input.definition,
					canEdit: input.canEdit,
					sent: input.sent,
					catalog: input.catalog,
					orgAgents,
				})
				fieldIds.push(field.path)
			}

			elements[sectionId] = {
				type: 'Section',
				props: {
					id: sectionId,
					title: section.title,
					footer: section.footer,
					advanced: section.advanced ?? false,
					effective: section.effective ?? null,
				},
				children: fieldIds,
			}
			sectionIds.push(sectionId)
		}

		elements[pageId] = {
			type: 'Page',
			props: { id: pageId, title: page.title, basics: page.basics ?? false },
			children: sectionIds,
		}
		rootChildren.push(pageId)
		pages.push({ id: pageId, title: page.title })
	}

	elements.settings = {
		type: 'Form',
		// Pages in order with their titles, so a renderer can offer a page switcher without reading children.
		props: {
			title: 'Settings',
			canEdit: input.canEdit,
			pages,
			panels: SETTINGS_PANELS,
			orgTimezone: input.orgTimezone ?? 'UTC',
		},
		children: rootChildren,
	}

	return {
		root: 'settings',
		elements,
		state: { definition: input.definition },
	}
}
