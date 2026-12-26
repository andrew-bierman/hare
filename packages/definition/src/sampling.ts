import { z } from 'zod'
import { parseCloudflareGatewayUrl } from './cloudflare-gateway'

/** Provider families recognized from a model id prefix (no hardcoded model ids). */
export const MODEL_PROVIDERS = [
	'workers-ai',
	'anthropic',
	'openai',
	'google',
	'minimax',
	'other',
] as const
export type ModelProvider = (typeof MODEL_PROVIDERS)[number]

/** Derives the provider family from a Workers AI (`@cf/*`, `@hf/*`) or gateway (`<author>/*`) model id. */
export function modelProviderOf(modelId: string): ModelProvider {
	if (modelId.startsWith('@cf/') || modelId.startsWith('@hf/')) return 'workers-ai'
	const slash = modelId.indexOf('/')
	if (slash <= 0) return 'other'
	const author = modelId.slice(0, slash).toLowerCase()
	if (author === 'anthropic') return 'anthropic'
	if (author === 'openai') return 'openai'
	if (author === 'google') return 'google'
	if (author === 'minimax' || author === 'custom-minimax') return 'minimax'
	return 'other'
}

/** Providers that take a customer key (known vendors or any custom provider). Workers AI (`@cf/*`) never does. */
export type ByokProvider = 'anthropic' | 'openai' | 'google' | 'minimax' | (string & {})

/** The provider a model id takes a BYOK key for, or null for Workers AI / unprefixed models. */
export function byokProviderOf(modelId: string): ByokProvider | null {
	if (modelProviderOf(modelId) === 'workers-ai') return null
	const slash = modelId.indexOf('/')
	if (slash <= 0) return null
	const author = modelId.slice(0, slash).toLowerCase()
	if (!author) return null
	return author.startsWith('custom-') ? author.slice('custom-'.length) || null : author
}

/** Vendors with an API of their own: a key for one needs no base URL. Any other provider is the org's own. */
export const BYOK_VENDORS = ['anthropic', 'openai', 'google', 'minimax'] as const
export type ByokVendor = (typeof BYOK_VENDORS)[number]

export function isByokVendor(provider: string): provider is ByokVendor {
	return (BYOK_VENDORS as readonly string[]).includes(provider)
}

const BYOK_PROVIDER_NAME = /^[a-z0-9][a-z0-9_.-]*$/
export const BYOK_PROVIDER_NAME_MAX = 64

/**
 * Why a name cannot be saved as a BYOK provider, or null. An org may save as many providers and gateways
 * as it likes, each under a name of its choosing; the only rule is that a model id can start with the
 * name, since `<name>/<model>` is how an agent selects it (`byokProviderOf`).
 */
export function byokProviderNameProblem(name: string): string | null {
	if (!name) return 'Enter a provider name.'
	if (name.length > BYOK_PROVIDER_NAME_MAX) {
		return `Provider name must be ${BYOK_PROVIDER_NAME_MAX} characters or fewer.`
	}
	if (!BYOK_PROVIDER_NAME.test(name)) {
		return 'Use lowercase letters, digits, dots, dashes or underscores: model IDs start with this name.'
	}
	// `dynamic/*` is never a model id, and `custom-<name>/*` selects the provider saved as `<name>`.
	if (name === 'dynamic') return '"dynamic" is reserved. Choose another name.'
	if (name.startsWith('custom-')) {
		return `Save it as "${name.slice('custom-'.length) || 'name'}": the custom- prefix belongs to the model ID.`
	}
	return null
}

/** The API a BYOK leg's endpoint speaks, which picks the client and where the key goes. */
export type ByokApiStyle = 'anthropic' | 'openai' | 'google' | 'openai-compatible'

/**
 * The API style of a provider's endpoint. A Cloudflare AI Gateway's unified endpoint is OpenAI-compatible
 * under any name. Otherwise a vendor speaks its own API whatever the base URL. An org's own
 * provider is OpenAI-compatible (chat completions) unless its base URL is Anthropic's API or has an
 * `/anthropic` path, as Cloudflare AI Gateway and LiteLLM name their Anthropic-compatible routes.
 */
export function byokApiStyle(options: { provider: string; baseUrl?: string | null }): ByokApiStyle {
	const { provider } = options
	if (parseCloudflareGatewayUrl(options.baseUrl)?.unified) return 'openai-compatible'
	if (provider === 'anthropic' || provider === 'openai' || provider === 'google') return provider
	if (provider === 'minimax') return 'openai-compatible'
	const baseUrl = options.baseUrl?.trim()
	if (!baseUrl) return 'openai-compatible'
	let url: URL
	try {
		url = new URL(baseUrl)
	} catch {
		return 'openai-compatible'
	}
	const host = url.hostname.toLowerCase()
	const anthropic =
		host === 'anthropic.com' ||
		host.endsWith('.anthropic.com') ||
		/\/anthropic(?:\/|$)/i.test(url.pathname)
	return anthropic ? 'anthropic' : 'openai-compatible'
}

/** Effective prompt-caching mode for a model and session-affinity setting. */
export const PROMPT_CACHING_MODES = [
	'replica-affinity',
	'implicit-breakpoints',
	'automatic',
	'off',
	'unsupported',
] as const
export type PromptCachingMode = (typeof PROMPT_CACHING_MODES)[number]

export function effectivePromptCaching(options: {
	modelId: string
	sessionAffinity: boolean
}): PromptCachingMode {
	const provider = modelProviderOf(options.modelId)
	if (provider === 'workers-ai') return options.sessionAffinity ? 'replica-affinity' : 'off'
	if (provider === 'anthropic') return 'implicit-breakpoints'
	if (provider === 'openai' || provider === 'google') return 'automatic'
	return 'unsupported'
}

export function promptCachingLabel(mode: PromptCachingMode): string {
	switch (mode) {
		case 'replica-affinity':
			return 'Replica affinity (x-session-affinity)'
		case 'implicit-breakpoints':
			return 'Implicit breakpoints (Anthropic)'
		case 'automatic':
			return 'Automatic (provider)'
		case 'off':
			return 'Off (session affinity disabled)'
		case 'unsupported':
			return 'Unsupported'
	}
}

export const SAMPLING_SETTING_KEYS = [
	'temperature',
	'topP',
	'topK',
	'maxOutputTokens',
	'presencePenalty',
	'frequencyPenalty',
	'seed',
	'stopSequences',
] as const
export type SamplingSettingKey = (typeof SAMPLING_SETTING_KEYS)[number]

/** Per-agent sampling overrides. Every field defaults to null / [] (= provider default). */
export const ModelSampling = z
	.strictObject({
		temperature: z.number().min(0).max(2).nullable().default(null),
		topP: z.number().min(0).max(1).nullable().default(null),
		topK: z.number().int().min(1).max(500).nullable().default(null),
		maxOutputTokens: z.number().int().min(64).max(131_072).nullable().default(null),
		presencePenalty: z.number().min(-2).max(2).nullable().default(null),
		frequencyPenalty: z.number().min(-2).max(2).nullable().default(null),
		seed: z.number().int().min(0).max(2_147_483_647).nullable().default(null),
		stopSequences: z.array(z.string().min(1).max(64)).max(4).default([]),
	})
	.prefault({})
export type ModelSampling = z.output<typeof ModelSampling>
export type ModelSamplingInput = z.input<typeof ModelSampling>

/**
 * Per-vendor provider options. `cloudflare` is intentionally absent from this strictObject
 * so tenants can never inject gateway options (`id`, `metadata`, `collectLog`, `byokAlias`, `skipCache`).
 */
export const ModelProviderOptions = z
	.strictObject({
		anthropic: z
			.strictObject({
				thinkingBudgetTokens: z.number().int().min(1024).max(64_000).nullable().default(null),
			})
			.prefault({}),
		openai: z
			.strictObject({
				parallelToolCalls: z.boolean().nullable().default(null),
				textVerbosity: z.enum(['low', 'medium', 'high']).nullable().default(null),
			})
			.prefault({}),
		google: z
			.strictObject({
				thinkingBudget: z.number().int().min(0).max(32_768).nullable().default(null),
			})
			.prefault({}),
	})
	.prefault({})
export type ModelProviderOptions = z.output<typeof ModelProviderOptions>

/** Returns the first vendor name that has any non-null option set, or null. */
export function hasVendorProviderOptions(
	options: ModelProviderOptions | undefined,
): 'anthropic' | 'openai' | 'google' | null {
	if (!options) return null
	if (options.anthropic.thinkingBudgetTokens !== null) return 'anthropic'
	if (options.openai.parallelToolCalls !== null || options.openai.textVerbosity !== null) {
		return 'openai'
	}
	if (options.google.thinkingBudget !== null) return 'google'
	return null
}

/** True when at least one sampling field overrides the provider default. */
export function hasAnySampling(sampling: ModelSampling | undefined): boolean {
	if (!sampling) return false
	return (
		sampling.temperature !== null ||
		sampling.topP !== null ||
		sampling.topK !== null ||
		sampling.maxOutputTokens !== null ||
		sampling.presencePenalty !== null ||
		sampling.frequencyPenalty !== null ||
		sampling.seed !== null ||
		sampling.stopSequences.length > 0
	)
}

/**
 * Save-time validation against what we know without a per-model schema column (B15):
 * - All string-id models today run on the `chat-completions` run path (`env.AI.run`), where
 *   `topK` is dropped and vendor `providerOptions.{anthropic,openai,google}` are ignored.
 * - Provider-family constraints (Anthropic temperature [0,1], no penalties, no seed, no temp+topP).
 * - Live catalog `contextWindow` caps `maxOutputTokens` when known.
 */
export function samplingProblem(options: {
	modelId: string
	label: string
	contextWindow: number | null
	/** Catalog max output tokens for the model, when known; `null`/`undefined` means unknown. */
	maxOutputTokens?: number | null
	sampling: ModelSampling
	providerOptions: ModelProviderOptions
}): string | null {
	const { modelId, label, contextWindow, sampling, providerOptions } = options
	const provider = modelProviderOf(modelId)

	if (sampling.topK !== null) {
		return `${label} runs on the chat-completions path, which does not support topK.`
	}

	const vendor = hasVendorProviderOptions(providerOptions)
	if (vendor !== null) {
		if (vendor !== provider) {
			return `providerOptions.${vendor} does not apply to ${label} (${provider}).`
		}
		return `providerOptions.${vendor} requires a provider-native transport and is ignored on the chat-completions path.`
	}

	if (
		sampling.maxOutputTokens !== null &&
		contextWindow !== null &&
		sampling.maxOutputTokens > contextWindow
	) {
		return `${label} maxOutputTokens (${sampling.maxOutputTokens}) exceeds its context window (${contextWindow}).`
	}

	if (
		sampling.maxOutputTokens !== null &&
		options.maxOutputTokens !== null &&
		options.maxOutputTokens !== undefined &&
		sampling.maxOutputTokens > options.maxOutputTokens
	) {
		return `${label} maxOutputTokens (${sampling.maxOutputTokens}) exceeds the model's maximum output tokens (${options.maxOutputTokens}).`
	}

	if (provider === 'anthropic') {
		if (sampling.temperature !== null && sampling.temperature > 1) {
			return `${label} accepts temperature between 0 and 1.`
		}
		if (sampling.temperature !== null && sampling.topP !== null) {
			return `${label} does not allow setting both temperature and topP.`
		}
		if (sampling.presencePenalty !== null || sampling.frequencyPenalty !== null) {
			return `${label} does not support presencePenalty or frequencyPenalty.`
		}
		if (sampling.seed !== null) {
			return `${label} does not support seed.`
		}
	}

	return null
}

/** Clamped sampling settings ready for AI SDK `defaultSettingsMiddleware`. */
export interface SamplingCallSettings {
	temperature?: number
	topP?: number
	maxOutputTokens?: number
	presencePenalty?: number
	frequencyPenalty?: number
	seed?: number
	stopSequences?: string[]
}

export const EffectiveLegSamplingSchema = z.object({
	temperature: z.number().nullable(),
	topP: z.number().nullable(),
	maxOutputTokens: z.number().nullable(),
	presencePenalty: z.number().nullable(),
	frequencyPenalty: z.number().nullable(),
	seed: z.number().nullable(),
	stopSequences: z.array(z.string()),
	clamped: z.array(z.string()),
})
export type EffectiveLegSampling = z.output<typeof EffectiveLegSamplingSchema>

/**
 * Computes effective sampling settings for one leg (primary or fallback).
 * Clamps or drops values the leg's provider family cannot accept so a fallback
 * to a different provider never fails on an inherited sampling parameter.
 */
export function effectiveSampling(options: {
	modelId: string
	contextWindow: number | null
	/** Catalog max output tokens for the model, when known; clamps `maxOutputTokens` to it. */
	maxOutputTokens?: number | null
	sampling: ModelSampling | undefined
}): { settings: SamplingCallSettings; effective: EffectiveLegSampling } {
	const sampling = options.sampling
	const clamped: string[] = []
	const settings: SamplingCallSettings = {}
	const effective: EffectiveLegSampling = {
		temperature: null,
		topP: null,
		maxOutputTokens: null,
		presencePenalty: null,
		frequencyPenalty: null,
		seed: null,
		stopSequences: [],
		clamped,
	}
	if (!sampling) return { settings, effective }

	const provider = modelProviderOf(options.modelId)

	if (sampling.temperature !== null) {
		const maxTemp = provider === 'anthropic' ? 1 : 2
		if (sampling.temperature > maxTemp) {
			clamped.push(`temperature ${sampling.temperature} → ${maxTemp}`)
			settings.temperature = maxTemp
			effective.temperature = maxTemp
		} else {
			settings.temperature = sampling.temperature
			effective.temperature = sampling.temperature
		}
	}

	if (sampling.topP !== null) {
		if (provider === 'anthropic' && settings.temperature !== undefined) {
			clamped.push('topP omitted (Anthropic disallows temperature + topP)')
		} else {
			settings.topP = sampling.topP
			effective.topP = sampling.topP
		}
	}

	if (sampling.topK !== null) {
		clamped.push('topK omitted (unsupported on chat-completions path)')
	}

	if (sampling.maxOutputTokens !== null) {
		const cap =
			options.maxOutputTokens !== null && options.maxOutputTokens !== undefined
				? Math.min(options.maxOutputTokens, options.contextWindow ?? Number.POSITIVE_INFINITY)
				: options.contextWindow
		if (cap !== null && cap !== undefined && sampling.maxOutputTokens > cap) {
			clamped.push(`maxOutputTokens ${sampling.maxOutputTokens} → ${cap}`)
			settings.maxOutputTokens = cap
			effective.maxOutputTokens = cap
		} else {
			settings.maxOutputTokens = sampling.maxOutputTokens
			effective.maxOutputTokens = sampling.maxOutputTokens
		}
	}

	if (sampling.presencePenalty !== null) {
		if (provider === 'anthropic') {
			clamped.push('presencePenalty omitted (Anthropic)')
		} else {
			settings.presencePenalty = sampling.presencePenalty
			effective.presencePenalty = sampling.presencePenalty
		}
	}

	if (sampling.frequencyPenalty !== null) {
		if (provider === 'anthropic') {
			clamped.push('frequencyPenalty omitted (Anthropic)')
		} else {
			settings.frequencyPenalty = sampling.frequencyPenalty
			effective.frequencyPenalty = sampling.frequencyPenalty
		}
	}

	if (sampling.seed !== null) {
		if (provider === 'anthropic') {
			clamped.push('seed omitted (Anthropic)')
		} else {
			settings.seed = sampling.seed
			effective.seed = sampling.seed
		}
	}

	if (sampling.stopSequences.length > 0) {
		settings.stopSequences = [...sampling.stopSequences]
		effective.stopSequences = [...sampling.stopSequences]
	}

	return { settings, effective }
}
