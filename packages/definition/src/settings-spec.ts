import { isCustomProviderModelId } from '@hare/kit/browser'
import type { z } from 'zod'
import type { apiV1Catalog } from './api-v1'
import { compactionSummary, effectiveCompaction } from './compaction'
import { agentDefinitionJsonSchema } from './json-schema'
import type { AgentDefinition } from './schema'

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

type CatalogKind = 'chat' | 'tts' | 'stt'

type FieldSource =
	| { kind: 'schema' }
	| { kind: 'catalog'; catalog: CatalogKind }
	| { kind: 'speaker' }
	| { kind: 'effort' }

interface LayoutField {
	path: string
	label: string
	hint?: string
	source?: FieldSource
	scale?: number
	step?: number
	multiline?: boolean
	options?: Record<string, string>
}

interface LayoutSection {
	title: string
	/** Static copy, or a sentence computed from the definition so the section shows what the agent runs (L1). */
	footer: string | null | ((definition: AgentDefinition) => string | null)
	fields: LayoutField[]
}

interface LayoutTab {
	id: 'model' | 'chat' | 'tools' | 'voice' | 'mcp'
	title: string
	sections: LayoutSection[]
}

/**
 * Ported from `apps/hare-apple/HareKit/Sources/HareKit/SettingsLayout.swift`
 * (tabs model, chat, tools, voice, mcp; memory is omitted because it is not part of the definition).
 */
const SETTINGS_LAYOUT: LayoutTab[] = [
	{
		id: 'model',
		title: 'Model',
		sections: [
			{
				title: 'Model',
				footer:
					'Workers AI and AI Gateway catalog models that call tools, priced from the live catalog. AI Gateway custom provider models (custom-<provider>/<model>) appear once the gateway account has a pricing rule for them; a model with no price is never offered. Changes apply from the next turn.',
				fields: [
					{ path: 'model.id', label: 'Chat model', source: { kind: 'catalog', catalog: 'chat' } },
					{ path: 'model.reasoningEffort', label: 'Reasoning effort', source: { kind: 'effort' } },
					{
						path: 'model.fallbackId',
						label: 'Fallback model',
						hint: 'Answers when the chat model fails or times out, and writes compaction summaries.',
						source: { kind: 'catalog', catalog: 'chat' },
					},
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
					},
				],
			},
			{
				title: 'Sampling',
				footer:
					'Leave blank to use the provider default. Applied per leg (primary and fallback) with fallback clamping when the fallback model belongs to a different provider.',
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
				title: 'Agent',
				footer: null,
				fields: [
					{ path: 'name', label: 'Name' },
					{ path: 'description', label: 'Description', multiline: true },
					{
						path: 'limits.dailyCapUsd',
						label: 'Daily spend cap (USD)',
						hint: 'The most this agent may be charged in a day, in its time zone, as billed (markup included). A turn stops after the step that reaches it; 0 stops every turn.',
						step: 0.5,
					},
					{
						path: 'limits.capMode',
						label: 'Cap mode',
						hint: 'Hard stops every turn at the daily cap. Soft events never blocks user turns and downgrades event/schedule turns to the fallback model until the event hard ceiling.',
						options: {
							hard: 'Hard: stop every turn at the daily cap',
							soft_events: 'Soft events: spare user turns; downgrade events until ceiling',
						},
					},
					{
						path: 'limits.eventHardCeilingUsd',
						label: 'Event hard ceiling (USD)',
						hint: 'Hard daily ceiling for event/schedule turns in soft events mode. Leave empty to use 2× the daily cap.',
						step: 0.5,
					},
					{ path: 'timezone', label: 'Time zone', hint: 'IANA name, e.g. America/New_York.' },
				],
			},
		],
	},
	{
		id: 'chat',
		title: 'Chat',
		sections: [
			{
				title: 'Instructions',
				footer: null,
				fields: [
					{
						path: 'instructions',
						label: 'Standing instructions',
						hint: 'Followed in every turn. Changes apply from the next message.',
						multiline: true,
					},
					{
						path: 'memory.enabled',
						label: 'Memory',
						hint: 'Keep durable facts about each member across conversations.',
					},
					{ path: 'memory.maxTokens', label: 'Memory size (tokens)', step: 100 },
				],
			},
			{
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
				title: 'Compaction',
				footer: (definition) => compactionSummary(effectiveCompaction(definition.session)),
				fields: [
					{
						path: 'session.compaction.enabled',
						label: 'Compaction',
						hint: 'Off keeps the whole history, so a long thread can overflow the model.',
					},
					{
						path: 'session.compactAfterTokens',
						label: 'Compact after (tokens)',
						hint: "Measured by Think's own token estimate for the thread.",
						step: 1000,
					},
					{
						path: 'session.keepRecentTokens',
						label: 'Keep recent (tokens)',
						hint: 'Left verbatim after a compaction; fewer than the trigger.',
						step: 1000,
					},
					{
						path: 'session.overflowGuardTokens',
						label: 'Overflow guard (tokens)',
						hint: 'Compact before a step whose reported input would pass this. 0 turns it off.',
						step: 1000,
					},
				],
			},
			{
				title: 'Structured output',
				footer: 'Interactive chat and voice replies always stay plain text.',
				fields: [
					{
						path: 'responseSchema',
						label: 'Response schema (JSON Schema)',
						hint: 'Optional draft 2020-12 or draft-07 JSON Schema (root object or array, max 16 KiB) enforced on scheduled, webhook event, API, and sub-agent runs.',
						multiline: true,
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
				title: 'Tools',
				footer: "What the agent may use. Hidden tools can't be searched either.",
				fields: [
					{
						path: 'tools.toolSearch',
						label: 'Tool search',
						hint: 'Find and call tools by description instead of listing them all.',
					},
					{
						path: 'tools.webSearch',
						label: 'Web search',
						hint: 'Search the web. Each search is charged.',
					},
					{ path: 'tools.webFetch', label: 'Web fetch', hint: 'Read a web page.' },
					{ path: 'tools.reminders', label: 'Reminders', hint: 'Schedule a message for later.' },
					{
						path: 'tools.historySearch',
						label: 'History search',
						hint: 'Search this thread, including compacted messages.',
					},
					{
						path: 'tools.workspace',
						label: 'Workspace',
						hint: 'Read and write files in a per-thread workspace.',
					},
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
				title: 'Voice',
				footer:
					"Speech models from Workers AI's catalog with their prices. Calls also need voice turned on for the organization.",
				fields: [
					{ path: 'voice.enabled', label: 'Voice calls' },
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
					{
						path: 'voice.minTranscriptChars',
						label: 'Shortest transcript (characters)',
						hint: 'Shorter utterances are ignored as noise.',
					},
					{ path: 'voice.turnInstructions', label: 'Voice instructions', multiline: true },
				],
			},
		],
	},
	{
		id: 'mcp',
		title: 'MCP',
		sections: [
			{
				title: 'MCP servers',
				footer:
					'Tools from remote MCP servers, found through tool search. Each member signs in for themselves where a server asks. Changes apply once saved.',
				fields: [{ path: 'mcp.servers', label: 'Servers' }],
			},
		],
	},
]

interface PickerOption {
	value: string
	label: string
	detail: string | null
}

type JsonSchemaNode = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function schemaNodeAt(root: JsonSchemaNode, path: string): JsonSchemaNode | null {
	let node: JsonSchemaNode = root
	for (const segment of path.split('.')) {
		const props: unknown = node.properties
		if (!isRecord(props)) return null
		const next: unknown = props[segment]
		if (!isRecord(next)) return null
		node = next
	}
	return node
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

function capitalize(key: string): string {
	return key.length === 0 ? key : key[0].toUpperCase() + key.slice(1)
}

function parseNumberSchema(
	node: JsonSchemaNode,
): { min: number | null; max: number | null; integer: boolean } | null {
	const t = node.type
	if (t === 'integer' || t === 'number') {
		return {
			min: typeof node.minimum === 'number' ? node.minimum : null,
			max: typeof node.maximum === 'number' ? node.maximum : null,
			integer: t === 'integer',
		}
	}

	if (Array.isArray(node.anyOf)) {
		const constants: number[] = []
		const ranges: JsonSchemaNode[] = []
		for (const branch of node.anyOf) {
			if (!isRecord(branch)) return null
			if (typeof branch.const === 'number') {
				constants.push(branch.const)
			} else if (branch.type === 'integer' || branch.type === 'number') {
				ranges.push(branch)
			} else if (branch.type === 'null') {
				// Nullable numeric field (e.g. limits.eventHardCeilingUsd).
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
			}
		}
	}

	return null
}

function buildFieldElement(options: {
	field: LayoutField
	schema: JsonSchemaNode
	definition: AgentDefinition
	canEdit: boolean
	sent: { model: string; fallback: string }
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
}): SettingsElement {
	const { field, schema, definition, canEdit, sent, catalog } = options
	const source = field.source ?? { kind: 'schema' }
	const hint = field.hint ?? null
	const baseProps: Record<string, unknown> = {
		label: field.label,
		hint,
		disabled: !canEdit,
		value: { $bindState: `/definition/${field.path.replaceAll('.', '/')}` },
	}
	// Capabilities from the live catalog: a model that cannot do structured output
	// disables the response schema; a known max output caps the stepper.
	const primary = catalog.chat.find((m) => m.id === (definition.model as { id?: string }).id)
	if (field.path === 'responseSchema' && primary?.supportsStructuredOutput === false) {
		return {
			type: 'TextField',
			props: {
				...baseProps,
				disabled: true,
				hint: `${primary.label} does not support structured output.`,
				multiline: true,
			},
		}
	}

	if (source.kind === 'catalog') {
		const models = catalog[source.catalog]
		const pickerOptions: PickerOption[] = models.map((m) => {
			const price = formatPrice(source.catalog, m.price)
			// A custom provider model is priced by the gateway account's own pricing rules, not
			// by a public catalog: say so next to the price the agent is actually charged.
			const detail =
				source.catalog === 'chat' && isCustomProviderModelId(m.id)
					? [price, 'AI Gateway custom provider'].filter(Boolean).join(' · ')
					: price
			return { value: m.id, label: m.label, detail: detail || null }
		})
		const current = valueAt(definition, field.path)
		if (typeof current === 'string' && !models.some((m) => m.id === current)) {
			const why =
				source.catalog === 'chat' && isCustomProviderModelId(current)
					? 'No AI Gateway pricing rule for this model'
					: null
			pickerOptions.push({
				value: current,
				label: `${current} (not offered)`,
				detail: why,
			})
		}
		return { type: 'Picker', props: { ...baseProps, options: pickerOptions } }
	}

	if (source.kind === 'effort') {
		const node = schemaNodeAt(schema, field.path)
		const byModel: Record<string, PickerOption[]> = {}
		for (const m of catalog.chat) {
			byModel[m.id] = m.efforts.map((effort) => ({ value: effort, label: effort, detail: null }))
		}
		return {
			type: 'Picker',
			props: {
				...baseProps,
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
				options: [],
				optionsBy: { path: '/definition/voice/tts/model', options: byModel },
			},
		}
	}

	const node = schemaNodeAt(schema, field.path)
	if (!node) return { type: 'Unknown', props: { label: field.label, hint } }

	if (node.type === 'boolean') {
		return { type: 'Toggle', props: baseProps }
	}

	const num = parseNumberSchema(node)
	if (num) {
		const max =
			field.path === 'model.sampling.maxOutputTokens' &&
			primary?.maxOutputTokens !== null &&
			primary?.maxOutputTokens !== undefined
				? Math.min(num.max ?? primary.maxOutputTokens, primary.maxOutputTokens)
				: num.max
		return {
			type: 'Stepper',
			props: {
				...baseProps,
				min: num.min,
				max,
				step: field.step ?? 1,
				scale: field.scale ?? 1,
				integer: num.integer,
			},
		}
	}

	if (node.type === 'string') {
		if (Array.isArray(node.enum)) {
			return {
				type: 'Picker',
				props: { ...baseProps, options: enumOptions(node, field.options) },
			}
		}
		return {
			type: 'TextField',
			props: { ...baseProps, multiline: field.multiline ?? false },
		}
	}

	if (node.type === 'array' && isRecord(node.items) && node.items.type === 'object') {
		const itemProps = isRecord(node.items.properties) ? node.items.properties : {}
		const itemFields = Object.entries(itemProps).map(([key, propSchema]) => {
			if (isRecord(propSchema) && propSchema.type === 'boolean') {
				return { key, label: capitalize(key), kind: 'toggle' as const }
			}
			if (isRecord(propSchema) && propSchema.type === 'string' && Array.isArray(propSchema.enum)) {
				const choices = propSchema.enum.filter((v): v is string => typeof v === 'string')
				return { key, label: capitalize(key), kind: 'choice' as const, options: choices }
			}
			return { key, label: capitalize(key), kind: 'text' as const }
		})
		return {
			type: 'ListEditor',
			props: {
				...baseProps,
				maxItems: typeof node.maxItems === 'number' ? node.maxItems : null,
				itemFields,
			},
		}
	}

	return { type: 'Unknown', props: { label: field.label, hint } }
}

/**
 * Builds the entire agent settings screen as a flat json-render spec so native clients render it
 * and layout changes ship server-side.
 */
export function buildSettingsSpec(input: {
	definition: AgentDefinition
	canEdit: boolean
	sent: { model: string; fallback: string }
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
}): SettingsSpec {
	const schema = agentDefinitionJsonSchema('input') as JsonSchemaNode
	const elements: Record<string, SettingsElement> = {}
	const rootChildren: string[] = []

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

	for (const tab of SETTINGS_LAYOUT) {
		const pageId = `page-${tab.id}`
		const sectionIds: string[] = []

		tab.sections.forEach((section, index) => {
			const sectionId = `section-${tab.id}-${index}`
			const fieldIds: string[] = []

			for (const field of section.fields) {
				elements[field.path] = buildFieldElement({
					field,
					schema,
					definition: input.definition,
					canEdit: input.canEdit,
					sent: input.sent,
					catalog: input.catalog,
				})
				fieldIds.push(field.path)
			}

			elements[sectionId] = {
				type: 'Section',
				props: {
					title: section.title,
					footer:
						typeof section.footer === 'function'
							? section.footer(input.definition)
							: section.footer,
				},
				children: fieldIds,
			}
			sectionIds.push(sectionId)
		})

		elements[pageId] = {
			type: 'Page',
			props: { title: tab.title },
			children: sectionIds,
		}
		rootChildren.push(pageId)
	}

	elements.settings = {
		type: 'Form',
		// Pages in order with their titles, so a renderer can offer a page switcher without reading children.
		props: {
			title: 'Settings',
			canEdit: input.canEdit,
			pages: SETTINGS_LAYOUT.map((tab) => ({ id: `page-${tab.id}`, title: tab.title })),
		},
		children: rootChildren,
	}

	return {
		root: 'settings',
		elements,
		state: { definition: input.definition },
	}
}
