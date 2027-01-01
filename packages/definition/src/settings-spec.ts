import { isCustomProviderModelId } from '@hare/kit/browser'
import type { CatalogModel } from './api-v1'
import {
	byokBillingText,
	byokKeyNeededText,
	type ByokModelOption,
	byokModelProblem,
	type ByokModels,
	byokModels as byokModelsOf,
	byokProvidersOf,
	type ByokProviders,
} from './byok-models'
import { agentDefinitionJsonSchema } from './json-schema'
import {
	type ModelRecommendations,
	overflowWarningForField,
	recommendationForField,
	recommendModelSettings,
} from './recommendations'
import {
	type CatalogKind,
	SETTINGS_LAYOUT,
	type LayoutContext,
	type LayoutField,
	type LayoutText,
} from './settings-layout'
import { byokProviderOf } from './sampling'
import { TOOL_APPROVAL_GROUPS, type AgentDefinition, type ToolApprovalGroup } from './schema'

export interface SettingsElement {
	type: string
	props: Record<string, unknown>
	children?: string[]
	/** json-render's condition on the form's state. */
	visible?: { $state: string; eq?: string; neq?: string }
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

/** A model picker's free entry: any id of a provider the organization has a key for. */
const CUSTOM_MODEL_ENTRY = {
	label: 'Custom Model',
	placeholder: 'provider/model',
	hint: 'Enter any model ID as <provider>/<model>. It runs on the key your organization saved for that provider.',
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const schemaPathCache = new WeakMap<JsonSchemaNode, Map<string, JsonSchemaNode | null>>()

function schemaNodeAt(root: JsonSchemaNode, path: string): JsonSchemaNode | null {
	let cache = schemaPathCache.get(root)
	if (!cache) {
		cache = new Map()
		schemaPathCache.set(root, cache)
	}
	if (cache.has(path)) return cache.get(path) ?? null
	let node: JsonSchemaNode = root
	for (const segment of path.split('.')) {
		const props: unknown = node.properties
		if (!isRecord(props)) {
			cache.set(path, null)
			return null
		}
		const next: unknown = props[segment]
		if (!isRecord(next)) {
			cache.set(path, null)
			return null
		}
		node = next
	}
	cache.set(path, node)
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

function contextText(tokens: number | null): string | null {
	if (!tokens) return null
	return tokens >= 1_000_000
		? `${Number((tokens / 1_000_000).toFixed(1))}M context`
		: `${Math.round(tokens / 1000)}K context`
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

/** Upper-cases only the first letter, so names inside the text keep theirs. */
function sentence(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1)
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

function stringSchemaOf(node: JsonSchemaNode): JsonSchemaNode | null {
	if (node.type === 'string') return node
	if (!Array.isArray(node.anyOf)) return null
	let stringBranch: JsonSchemaNode | null = null
	let hasNull = false
	for (const branch of node.anyOf) {
		if (!isRecord(branch)) return null
		if (branch.type === 'string' && !stringBranch) {
			stringBranch = branch
		} else if (branch.type === 'null') {
			hasNull = true
		} else {
			return null
		}
	}
	return stringBranch && hasNull ? stringBranch : null
}

interface SpecBuildCache {
	primary: CatalogModel | undefined
	primaryRec: ModelRecommendations
	recommendationsByModel: Record<string, ModelRecommendations>
	byokModels: ByokModels
	unlistedByok: Map<CatalogKind, ByokModelOption[]>
	baseCatalogOptions: Map<CatalogKind, PickerOption[]>
}

/** The own-key models of `kind` that the catalog does not already offer at a price. */
function getUnlistedByok(
	kind: CatalogKind,
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] },
	cache: SpecBuildCache,
): ByokModelOption[] {
	let hit = cache.unlistedByok.get(kind)
	if (!hit) {
		const models = kind === 'live' ? [] : catalog[kind]
		const listedIds = new Set(models.map((m) => m.id))
		hit = cache.byokModels[kind].filter((m) => !listedIds.has(m.id))
		cache.unlistedByok.set(kind, hit)
	}
	return hit
}

function getBaseCatalogOptions(
	kind: CatalogKind,
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] },
	cache: SpecBuildCache,
): PickerOption[] {
	let hit = cache.baseCatalogOptions.get(kind)
	if (!hit) {
		const models = kind === 'live' ? [] : catalog[kind]
		const options: PickerOption[] = models.map((m) => {
			const price = formatPrice(kind, m.price)
			const context = kind === 'chat' ? contextText(m.contextWindow) : null
			// A custom provider model is priced by the gateway account's own pricing rules, not
			// by a public catalog: say so next to the price the agent is actually charged.
			const detail =
				kind === 'chat' && isCustomProviderModelId(m.id)
					? [price, context, 'AI Gateway custom provider'].filter(Boolean).join(' · ')
					: [price, context].filter(Boolean).join(' · ')
			return { value: m.id, label: m.label, detail: detail || null }
		})
		for (const m of getUnlistedByok(kind, catalog, cache)) {
			options.push({
				value: m.id,
				label: m.label,
				detail: m.hasKey ? byokBillingText(m.provider) : sentence(byokKeyNeededText(m.provider)),
			})
		}
		hit = options
		cache.baseCatalogOptions.set(kind, hit)
	}
	return hit
}

/** Every listed text-to-speech model's voices. */
function speakersByModel(options: {
	models: readonly CatalogModel[]
	byok: readonly ByokModelOption[]
}): Record<string, string[]> {
	return Object.fromEntries([
		...options.models.map((m) => [m.id, m.voices] as const),
		...options.byok.map((m) => [m.id, m.speakers] as const),
	])
}

function buildFieldElement(options: {
	field: LayoutField
	schema: JsonSchemaNode
	definition: AgentDefinition
	canEdit: boolean
	sent: { model: string; fallback: string }
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
	byokProviders: ByokProviders
	context: LayoutContext
	cache: SpecBuildCache
}): SettingsElement {
	const { field, schema, definition, canEdit, sent, catalog, byokProviders, cache } = options
	const source = field.source ?? { kind: 'schema' }
	const hint = resolveText(field.hint, options.context)
	const baseProps: Record<string, unknown> = {
		label: field.label,
		hint,
		disabled: !canEdit,
		value: { $bindState: `/definition/${field.path.replaceAll('.', '/')}` },
		...(field.searchable && { searchable: true }),
	}
	// Capabilities from the live catalog: a model that cannot do structured output
	// disables the response schema; a known max output caps the stepper.
	const { primary, primaryRec } = cache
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
		const kind = source.catalog
		const models = kind === 'live' ? [] : catalog[kind]
		const pickerOptions: PickerOption[] = [...getBaseCatalogOptions(kind, catalog, cache)]
		const byok = getUnlistedByok(kind, catalog, cache)
		if (source.inherit) {
			pickerOptions.unshift({
				value: 'inherit',
				label: 'Same as this agent',
				detail: primary?.label ?? definition.model.id,
			})
		}
		const current = valueAt(definition, field.path)
		if (typeof current === 'string' && !pickerOptions.some((o) => o.value === current)) {
			const provider = byokProviderOf(current)
			const problem = byokModelProblem({
				kind,
				modelId: current,
				...byokProviders,
			})
			pickerOptions.push(
				problem === null
					? { value: current, label: current, detail: 'BYOK custom model' }
					: {
							value: current,
							label: `${current} (not offered)`,
							detail:
								kind === 'chat' && isCustomProviderModelId(current)
									? 'No AI Gateway pricing rule for this model'
									: provider
										? problem
										: null,
						},
			)
		}
		return {
			type: 'Picker',
			props: {
				...baseProps,
				options: pickerOptions,
				custom: CUSTOM_MODEL_ENTRY,
				// The voices of the old model mean nothing to the new one.
				...((kind === 'tts' || kind === 'live') && {
					resets: {
						path:
							kind === 'live' ? '/definition/voice/live/speaker' : '/definition/voice/tts/speaker',
						options: speakersByModel({ models, byok }),
					},
				}),
			},
		}
	}

	if (source.kind === 'effort') {
		const node = schemaNodeAt(schema, field.path)
		const byModel: Record<string, PickerOption[]> = {}
		for (const m of catalog.chat) {
			const modelRec = cache.recommendationsByModel[m.id] ?? recommendModelSettings(m)
			byModel[m.id] = modelRec.model.reasoningEffort.disabled
				? []
				: m.efforts.map((effort) => ({ value: effort, label: effort, detail: null }))
		}
		return {
			type: 'Picker',
			props: {
				...baseProps,
				disabled: !canEdit || primaryRec.model.reasoningEffort.disabled,
				recommended: primaryRec.model.reasoningEffort.recommended,
				options: enumOptions(node, field.options),
				optionsBy: { path: '/definition/model/id', options: byModel },
				sentValue: sent.model,
			},
		}
	}

	if (source.kind === 'speaker') {
		const kind = source.catalog ?? 'tts'
		const models = kind === 'live' ? [] : catalog.tts
		const byok = getUnlistedByok(kind, catalog, cache)
		const byModel = Object.entries(speakersByModel({ models, byok })).map(([id, voices]) => [
			id,
			voices.map((voice): PickerOption => ({ value: voice, label: voice, detail: null })),
		])
		return {
			type: 'Picker',
			props: {
				...baseProps,
				options: [],
				optionsBy: {
					path: kind === 'live' ? '/definition/voice/live/model' : '/definition/voice/tts/model',
					options: Object.fromEntries(byModel) as Record<string, PickerOption[]>,
				},
				// Only the provider knows a custom model's voices, so its speaker is typed.
				textWhenUnlisted: true,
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

	// A colour is any hex value, so its choices are the layout's swatches rather than a schema enum.
	if (field.customColor) {
		return {
			type: 'Picker',
			props: {
				...baseProps,
				customColor: true,
				options: Object.entries(field.options ?? {}).map(([value, label]): PickerOption => ({
					value,
					label,
					detail: null,
				})),
			},
		}
	}

	if (node.type === 'boolean') {
		return { type: 'Toggle', props: baseProps }
	}

	const num = parseNumberSchema(node)
	if (num) {
		const fieldRec = field.recommendation
			? field.recommendation(options.context)
			: recommendationForField(primaryRec, field.path)
		const currentValue = valueAt(definition, field.path)
		const min = fieldRec ? Math.max(num.min ?? fieldRec.min, fieldRec.min) : num.min
		const max = fieldRec ? Math.min(num.max ?? fieldRec.max, fieldRec.max) : num.max
		const warning = fieldRec
			? overflowWarningForField({
					path: field.path,
					value: typeof currentValue === 'number' ? currentValue : null,
					model: primary,
					recommendations: primaryRec,
				})
			: null
		return {
			type: 'Stepper',
			props: {
				...baseProps,
				min,
				max,
				...(fieldRec ? { recommended: fieldRec.recommended } : {}),
				...(warning ? { warning } : {}),
				step: field.step ?? 1,
				scale: field.scale ?? 1,
				integer: num.integer,
			},
		}
	}

	const stringNode = stringSchemaOf(node)
	if (stringNode) {
		if (Array.isArray(stringNode.enum)) {
			return {
				type: 'Picker',
				props: { ...baseProps, options: enumOptions(stringNode, field.options) },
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
		const configuredSubAgentIds =
			field.path === 'subAgents.agents'
				? definition.subAgents.agents.map((entry) => entry.agentId)
				: []
		const subAgentChoices =
			field.path === 'subAgents.agents'
				? Array.from(
						new Set([
							...(options.context.availableSubAgents ?? []).map((agent) => agent.id),
							...configuredSubAgentIds,
						]),
					)
				: []
		type ListItemField =
			| { key: string; label: string; kind: 'toggle' }
			| { key: string; label: string; kind: 'choice'; options: string[] }
			| { key: string; label: string; kind: 'text' }
		const itemFields = Object.entries(itemProps).flatMap<ListItemField>(([key, propSchema]) => {
			if (field.path === 'subAgents.agents' && key === 'agentId' && subAgentChoices.length > 0) {
				return [{ key, label: 'Agent', kind: 'choice' as const, options: subAgentChoices }]
			}
			if (isRecord(propSchema) && propSchema.type === 'boolean') {
				return [{ key, label: capitalize(key), kind: 'toggle' as const }]
			}
			if (isRecord(propSchema) && propSchema.type === 'string' && Array.isArray(propSchema.enum)) {
				const choices = propSchema.enum.filter((v): v is string => typeof v === 'string')
				return [{ key, label: capitalize(key), kind: 'choice' as const, options: choices }]
			}
			// Nested object/array sub-fields (e.g. subAgents.agents[].milestones) are not scalar ListEditor
			// controls; omitting them keeps existing values intact on save without writing empty strings.
			if (isRecord(propSchema) && (propSchema.type === 'object' || propSchema.type === 'array')) {
				return []
			}
			return [{ key, label: capitalize(key), kind: 'text' as const }]
		})
		return {
			type: 'ListEditor',
			props: {
				...baseProps,
				maxItems: typeof node.maxItems === 'number' ? node.maxItems : null,
				itemFields,
				...(field.path === 'subAgents.agents' ? { supportsMilestones: true } : {}),
				...(field.path === 'subAgents.workers' ? { supportsToolsAllowlist: true } : {}),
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
	byokProviders?: ByokProviders
	/** Models to offer on the organization's own keys; without them, only those Hare names itself. */
	byokModels?: ByokModels
	/** Sibling agents in the same organization that this agent may delegate to. */
	availableSubAgents?: ReadonlyArray<{ id: string; name: string }>
	subrequestBudget?: LayoutContext['subrequestBudget']
}): SettingsSpec {
	const schema = agentDefinitionJsonSchema('input') as JsonSchemaNode
	const elements: Record<string, SettingsElement> = {}
	const rootChildren: string[] = []
	const context: LayoutContext = {
		definition: input.definition,
		catalog: input.catalog,
		sent: input.sent,
		orgTimezone: input.orgTimezone,
		availableSubAgents: input.availableSubAgents,
		subrequestBudget: input.subrequestBudget,
	}
	const byokProviders = input.byokProviders ?? byokProvidersOf([])
	const recommendationsByModel: Record<string, ModelRecommendations> = {}
	let primary: CatalogModel | undefined
	const primaryModelId = (input.definition.model as { id?: string }).id
	for (const m of input.catalog.chat) {
		recommendationsByModel[m.id] = recommendModelSettings(m)
		if (primary === undefined && m.id === primaryModelId) primary = m
	}
	const primaryRec =
		(primary ? recommendationsByModel[primary.id] : undefined) ?? recommendModelSettings(primary)
	const cache: SpecBuildCache = {
		primary,
		primaryRec,
		recommendationsByModel,
		byokModels: input.byokModels ?? byokModelsOf(byokProviders),
		unlistedByok: new Map(),
		baseCatalogOptions: new Map(),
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
					byokProviders,
					context,
					cache,
				})
				if (field.showWhen) {
					const { path, ...is } = field.showWhen
					elements[field.path]!.visible = {
						$state: `/definition/${path.replaceAll('.', '/')}`,
						...is,
					}
				}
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
			recommendationsByModel,
			modelStatsByModel: Object.fromEntries(
				input.catalog.chat.map((m) => [
					m.id,
					{
						label: m.label,
						contextWindow: m.contextWindow,
						maxOutputTokens: m.maxOutputTokens ?? null,
					},
				]),
			),
		},
		children: rootChildren,
	}

	return {
		root: 'settings',
		elements,
		state: { definition: input.definition },
	}
}
