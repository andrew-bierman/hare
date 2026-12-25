import { GEMINI_LIVE_STT_MODEL_ID, isCustomProviderModelId } from '@hare/kit/browser'
import type { CatalogModel } from './api-v1'
import { agentDefinitionJsonSchema } from './json-schema'
import {
	type CatalogKind,
	SETTINGS_LAYOUT,
	type LayoutContext,
	type LayoutField,
	type LayoutText,
} from './settings-layout'
import { byokProviderOf } from './sampling'
import {
	isModelId,
	TOOL_APPROVAL_GROUPS,
	type AgentDefinition,
	type ToolApprovalGroup,
} from './schema'

/** Shown in place of a price for Gemini Live speech-to-text, which Google bills to the organization. */
export const GEMINI_LIVE_STT_BILLING = "Runs on your organization's own Google key"
/** Why Gemini Live speech-to-text is not offered to an organization, or can no longer be saved. */
export const GEMINI_LIVE_STT_KEY_NEEDED =
	'Gemini Live speech-to-text needs an active Google key for this organization'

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
	const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
	return words.length === 0 ? words : words[0].toUpperCase() + words.slice(1)
}

function approvalGroupFor(path: string): ToolApprovalGroup | null {
	if (!path.startsWith('tools.approval.')) return null
	const group = path.slice('tools.approval.'.length)
	return TOOL_APPROVAL_GROUPS.includes(group as ToolApprovalGroup)
		? (group as ToolApprovalGroup)
		: null
}

/** The text a layout field or section shows: fixed, or computed from the saved definition. */
function resolveText(text: LayoutText | undefined, context: LayoutContext): string | null {
	if (typeof text === 'function') return text(context)
	return text ?? null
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
	activeByokProviders?: ReadonlySet<string>
	context: LayoutContext
}): SettingsElement {
	const { field, schema, definition, canEdit, sent, catalog, activeByokProviders } = options
	const source = field.source ?? { kind: 'schema' }
	const hint = resolveText(field.hint, options.context)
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

	if (source.kind === 'notice') {
		return {
			type: 'Notice',
			props: { text: resolveText(source.text, options.context), tone: 'info' },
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
					: m.id === GEMINI_LIVE_STT_MODEL_ID
						? GEMINI_LIVE_STT_BILLING
						: price
			return { value: m.id, label: m.label, detail: detail || null }
		})
		const current = valueAt(definition, field.path)
		if (typeof current === 'string' && !models.some((m) => m.id === current)) {
			const byokProvider =
				source.catalog === 'chat' && isModelId(current) ? byokProviderOf(current) : null
			if (byokProvider && activeByokProviders?.has(byokProvider)) {
				pickerOptions.push({
					value: current,
					label: current,
					detail: 'BYOK custom model',
				})
			} else {
				const why =
					source.catalog === 'chat' && isCustomProviderModelId(current)
						? 'No AI Gateway pricing rule for this model'
						: current === GEMINI_LIVE_STT_MODEL_ID
							? GEMINI_LIVE_STT_KEY_NEEDED
							: null
				pickerOptions.push({
					value: current,
					label: `${current} (not offered)`,
					detail: why,
				})
			}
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

	if (approvalGroupFor(field.path)) {
		// The schema is authoritative for the approval modes offered (Off / Ask / Always); the layout
		// supplies their labels. The value stays bound to /definition/tools/approval/<group>.
		return { type: 'Picker', props: { ...baseProps, options: enumOptions(node, field.options) } }
	}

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

	if (node.type === 'array' && isRecord(node.items) && node.items.type === 'string') {
		return {
			type: 'ListEditor',
			props: {
				...baseProps,
				maxItems: typeof node.maxItems === 'number' ? node.maxItems : null,
				itemKind: 'string',
				minLength: typeof node.items.minLength === 'number' ? node.items.minLength : null,
				maxLength: typeof node.items.maxLength === 'number' ? node.items.maxLength : null,
			},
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
	/** The organization's billing time zone: the spend day the daily cap counts over. */
	orgTimezone: string
	/** Providers with an active BYOK key for the org; custom model IDs for these are valid. */
	activeByokProviders?: ReadonlySet<string>
}): SettingsSpec {
	const schema = agentDefinitionJsonSchema('input') as JsonSchemaNode
	const elements: Record<string, SettingsElement> = {}
	const rootChildren: string[] = []
	const context: LayoutContext = {
		definition: input.definition,
		catalog: input.catalog,
		sent: input.sent,
		orgTimezone: input.orgTimezone,
	}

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
					activeByokProviders: input.activeByokProviders,
					context,
				})
				fieldIds.push(field.path)
			}

			elements[sectionId] = {
				type: 'Section',

				props: { title: section.title, footer: resolveText(section.footer, context) },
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
