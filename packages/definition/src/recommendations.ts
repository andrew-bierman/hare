import type { CatalogModel } from './api-v1'
import { modelProviderOf } from './sampling'
import { type AgentDefinition, type EffortSetting, PROVIDER_DEFAULT } from './schema'

/** Minimal catalog fields needed to compute model-dependent recommendations. */
export type CatalogModelStats = Pick<CatalogModel, 'id' | 'contextWindow' | 'efforts'> &
	Partial<Pick<CatalogModel, 'label' | 'maxOutputTokens' | 'supportsReasoning'>>

export interface NumericRecommendation {
	recommended: number | null
	min: number
	max: number
}

export interface ReasoningEffortRecommendation {
	supported: boolean
	disabled: boolean
	efforts: readonly string[]
	recommended: EffortSetting
}

export interface ModelRecommendations {
	memory: {
		maxTokens: NumericRecommendation
	}
	session: {
		compactAfterTokens: NumericRecommendation
		keepRecentTokens: NumericRecommendation
		overflowGuardTokens: NumericRecommendation
	}
	model: {
		sampling: {
			maxOutputTokens: NumericRecommendation
			temperature: NumericRecommendation
		}
		reasoningEffort: ReasoningEffortRecommendation
	}
}

export const RECOMMENDED_NUMERIC_PATHS = [
	'memory.maxTokens',
	'session.compactAfterTokens',
	'session.keepRecentTokens',
	'session.overflowGuardTokens',
	'model.sampling.maxOutputTokens',
	'model.sampling.temperature',
] as const
export type RecommendedNumericPath = (typeof RECOMMENDED_NUMERIC_PATHS)[number]

const SCHEMA_BOUNDS = {
	memoryMaxTokens: { min: 100, max: 16_000, default: 4_000 },
	compactAfterTokens: { min: 4_000, max: 2_000_000, default: 80_000 },
	keepRecentTokens: { min: 1_000, max: 1_000_000, default: 20_000 },
	overflowGuardTokens: { min: 0, minEnabled: 8_000, max: 2_000_000, default: 100_000 },
	maxOutputTokens: { min: 64, max: 131_072 },
} as const

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value))
}

function roundTo(value: number, step: number): number {
	return Math.round(value / step) * step
}

function positiveInt(value: number | null | undefined): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null
}

function pickRecommendedEffort(efforts: readonly string[]): EffortSetting {
	if (efforts.includes('medium')) return 'medium'
	if (efforts.includes('low')) return 'low'
	const nonNone = efforts.find((e) => e !== 'none')
	return (nonNone ?? efforts[0] ?? PROVIDER_DEFAULT) as EffortSetting
}

/**
 * Computes model-dependent recommended values and valid ranges for memory, compaction,
 * sampling, and reasoning effort from a catalog model's context window, max output,
 * reasoning support, and provider family.
 */
export function recommendModelSettings(
	model: CatalogModelStats | null | undefined,
): ModelRecommendations {
	const contextWindow = positiveInt(model?.contextWindow)
	const modelMaxOutput = positiveInt(model?.maxOutputTokens)
	const provider = model ? modelProviderOf(model.id) : 'other'

	const efforts = model ? [...model.efforts] : []
	const supportsReasoning = Boolean(
		model &&
		(model.supportsReasoning === true || (model.supportsReasoning !== false && efforts.length > 0)),
	)
	const reasoningEnabled = supportsReasoning && efforts.length > 0

	const reasoningEffort: ReasoningEffortRecommendation = reasoningEnabled
		? {
				supported: true,
				disabled: false,
				efforts,
				recommended: pickRecommendedEffort(efforts),
			}
		: {
				supported: false,
				disabled: true,
				efforts: [],
				recommended: PROVIDER_DEFAULT,
			}

	const temperatureMax = provider === 'anthropic' ? 1 : 2
	const temperature: NumericRecommendation = {
		recommended: supportsReasoning ? null : 0.7,
		min: 0,
		max: temperatureMax,
	}

	const outputUpperBound = Math.max(
		SCHEMA_BOUNDS.maxOutputTokens.min,
		Math.min(
			SCHEMA_BOUNDS.maxOutputTokens.max,
			modelMaxOutput ?? SCHEMA_BOUNDS.maxOutputTokens.max,
			contextWindow ?? SCHEMA_BOUNDS.maxOutputTokens.max,
		),
	)
	const maxOutputRecommended =
		modelMaxOutput !== null
			? clamp(modelMaxOutput, SCHEMA_BOUNDS.maxOutputTokens.min, outputUpperBound)
			: contextWindow !== null
				? clamp(
						roundTo(contextWindow * 0.1, 64),
						SCHEMA_BOUNDS.maxOutputTokens.min,
						outputUpperBound,
					)
				: null
	const maxOutputTokens: NumericRecommendation = {
		recommended: maxOutputRecommended,
		min: SCHEMA_BOUNDS.maxOutputTokens.min,
		max: outputUpperBound,
	}

	const memoryMax =
		contextWindow !== null
			? clamp(
					roundTo(contextWindow * 0.15, 100),
					SCHEMA_BOUNDS.memoryMaxTokens.min,
					SCHEMA_BOUNDS.memoryMaxTokens.max,
				)
			: SCHEMA_BOUNDS.memoryMaxTokens.max
	const memoryRecommended =
		contextWindow !== null
			? clamp(roundTo(contextWindow * 0.03125, 100), SCHEMA_BOUNDS.memoryMaxTokens.min, memoryMax)
			: SCHEMA_BOUNDS.memoryMaxTokens.default

	const compactAfterMax =
		contextWindow !== null
			? clamp(
					contextWindow,
					SCHEMA_BOUNDS.compactAfterTokens.min,
					SCHEMA_BOUNDS.compactAfterTokens.max,
				)
			: SCHEMA_BOUNDS.compactAfterTokens.max
	const compactAfterRecommended =
		contextWindow !== null
			? clamp(
					roundTo(contextWindow * 0.625, 1000),
					SCHEMA_BOUNDS.compactAfterTokens.min,
					compactAfterMax,
				)
			: SCHEMA_BOUNDS.compactAfterTokens.default

	const keepRecentMax =
		contextWindow !== null
			? clamp(
					Math.floor(contextWindow * 0.5),
					SCHEMA_BOUNDS.keepRecentTokens.min,
					SCHEMA_BOUNDS.keepRecentTokens.max,
				)
			: SCHEMA_BOUNDS.keepRecentTokens.max
	const keepRecentRecommended =
		contextWindow !== null
			? clamp(
					roundTo(contextWindow * 0.15625, 1000),
					SCHEMA_BOUNDS.keepRecentTokens.min,
					Math.min(
						keepRecentMax,
						Math.max(SCHEMA_BOUNDS.keepRecentTokens.min, compactAfterRecommended - 1000),
					),
				)
			: SCHEMA_BOUNDS.keepRecentTokens.default

	const overflowGuardMax =
		contextWindow !== null
			? clamp(
					contextWindow,
					SCHEMA_BOUNDS.overflowGuardTokens.minEnabled,
					SCHEMA_BOUNDS.overflowGuardTokens.max,
				)
			: SCHEMA_BOUNDS.overflowGuardTokens.max
	const overflowGuardRecommended =
		contextWindow !== null
			? clamp(
					roundTo(contextWindow * 0.78125, 1000),
					SCHEMA_BOUNDS.overflowGuardTokens.minEnabled,
					overflowGuardMax,
				)
			: SCHEMA_BOUNDS.overflowGuardTokens.default

	return {
		memory: {
			maxTokens: {
				recommended: memoryRecommended,
				min: SCHEMA_BOUNDS.memoryMaxTokens.min,
				max: memoryMax,
			},
		},
		session: {
			compactAfterTokens: {
				recommended: compactAfterRecommended,
				min: SCHEMA_BOUNDS.compactAfterTokens.min,
				max: compactAfterMax,
			},
			keepRecentTokens: {
				recommended: keepRecentRecommended,
				min: SCHEMA_BOUNDS.keepRecentTokens.min,
				max: keepRecentMax,
			},
			overflowGuardTokens: {
				recommended: overflowGuardRecommended,
				min: SCHEMA_BOUNDS.overflowGuardTokens.min,
				max: overflowGuardMax,
			},
		},
		model: {
			sampling: {
				maxOutputTokens,
				temperature,
			},
			reasoningEffort,
		},
	}
}

/** Looks up the numeric recommendation for a settings field path, if model-dependent. */
export function recommendationForField(
	recommendations: ModelRecommendations,
	path: string,
): NumericRecommendation | null {
	switch (path) {
		case 'memory.maxTokens':
			return recommendations.memory.maxTokens
		case 'session.compactAfterTokens':
			return recommendations.session.compactAfterTokens
		case 'session.keepRecentTokens':
			return recommendations.session.keepRecentTokens
		case 'session.overflowGuardTokens':
			return recommendations.session.overflowGuardTokens
		case 'model.sampling.maxOutputTokens':
			return recommendations.model.sampling.maxOutputTokens
		case 'model.sampling.temperature':
			return recommendations.model.sampling.temperature
		default:
			return null
	}
}

const US_NUMBER_FORMAT = new Intl.NumberFormat('en-US')

/** Formats a concise recommendation + range hint shared by web and native settings UIs. */
export function recommendationHint(
	rec: NumericRecommendation,
	options?: { unit?: string },
): string {
	const suffix = options?.unit ? ` ${options.unit}` : ''
	const recommendedText =
		rec.recommended === null
			? 'provider default'
			: `${US_NUMBER_FORMAT.format(rec.recommended)}${suffix}`
	return `Recommended: ${recommendedText} (range ${US_NUMBER_FORMAT.format(rec.min)}–${US_NUMBER_FORMAT.format(rec.max)}${suffix}).`
}

/**
 * Returns an inline warning when a configured numeric setting exceeds the selected model's
 * context window, max output tokens, or provider limit.
 */
export function overflowWarningForField(options: {
	path: string
	value: number | null | undefined
	model: CatalogModelStats | null | undefined
	recommendations?: ModelRecommendations
}): string | null {
	const { path, value, model } = options
	if (typeof value !== 'number' || !Number.isFinite(value) || !model) return null

	const rec =
		options.recommendations !== undefined
			? recommendationForField(options.recommendations, path)
			: recommendationForField(recommendModelSettings(model), path)
	if (!rec) return null

	const modelName = model.label ?? model.id
	const contextWindow = positiveInt(model.contextWindow)
	const maxOutput = positiveInt(model.maxOutputTokens)

	if (path === 'model.sampling.maxOutputTokens') {
		if (maxOutput !== null && value > maxOutput) {
			return `Exceeds ${modelName}'s max output (${US_NUMBER_FORMAT.format(maxOutput)} tokens).`
		}
		if (contextWindow !== null && value > contextWindow) {
			return `Exceeds ${modelName}'s context window (${US_NUMBER_FORMAT.format(contextWindow)} tokens).`
		}
		return null
	}

	if (path === 'model.sampling.temperature') {
		if (value > rec.max) {
			return `Exceeds ${modelName}'s maximum (${rec.max}).`
		}
		return null
	}

	if (contextWindow !== null && value > contextWindow) {
		return `Exceeds ${modelName}'s context window (${US_NUMBER_FORMAT.format(contextWindow)} tokens).`
	}
	if (value > rec.max) {
		return `Exceeds recommended maximum (${US_NUMBER_FORMAT.format(rec.max)} tokens) for ${modelName}.`
	}
	return null
}

/** Returns a new definition with all model-dependent settings updated to the model's recommendations. */
export function applyModelRecommendations(
	definition: AgentDefinition,
	model: CatalogModelStats | null | undefined,
): AgentDefinition {
	const rec = recommendModelSettings(model)
	return {
		...definition,
		model: {
			...definition.model,
			reasoningEffort: rec.model.reasoningEffort.recommended,
			sampling: {
				...definition.model.sampling,
				maxOutputTokens: rec.model.sampling.maxOutputTokens.recommended,
				temperature: rec.model.sampling.temperature.recommended,
			},
		},
		memory: {
			...definition.memory,
			maxTokens: rec.memory.maxTokens.recommended ?? definition.memory.maxTokens,
		},
		session: {
			...definition.session,
			compactAfterTokens:
				rec.session.compactAfterTokens.recommended ?? definition.session.compactAfterTokens,
			keepRecentTokens:
				rec.session.keepRecentTokens.recommended ?? definition.session.keepRecentTokens,
			overflowGuardTokens:
				rec.session.overflowGuardTokens.recommended ?? definition.session.overflowGuardTokens,
		},
	}
}

/** True when applying recommendations for `model` would change at least one field on `definition`. */
export function hasRecommendationDiff(
	definition: AgentDefinition,
	model: CatalogModelStats | null | undefined,
): boolean {
	const rec = recommendModelSettings(model)
	return (
		(rec.memory.maxTokens.recommended ?? definition.memory.maxTokens) !==
			definition.memory.maxTokens ||
		(rec.session.compactAfterTokens.recommended ?? definition.session.compactAfterTokens) !==
			definition.session.compactAfterTokens ||
		(rec.session.keepRecentTokens.recommended ?? definition.session.keepRecentTokens) !==
			definition.session.keepRecentTokens ||
		(rec.session.overflowGuardTokens.recommended ?? definition.session.overflowGuardTokens) !==
			definition.session.overflowGuardTokens ||
		rec.model.sampling.maxOutputTokens.recommended !== definition.model.sampling.maxOutputTokens ||
		rec.model.sampling.temperature.recommended !== definition.model.sampling.temperature ||
		rec.model.reasoningEffort.recommended !== definition.model.reasoningEffort
	)
}
