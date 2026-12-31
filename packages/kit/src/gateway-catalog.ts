import {
	type CatalogModel,
	gatewayModelEfforts,
	labelFor,
	type ModelPrice,
	supportsStructuredOutput,
} from './catalog'
import {
	amount,
	effortsOf,
	enabledUnlessDisabled,
	flag,
	priceOf,
	type RawProperty,
	structured,
} from './catalog-helpers'

const GATEWAY_MODEL_ID_PATTERN = /^(?!dynamic\/)[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.:@-]*$/
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/

/** Whether `id` is an AI Gateway catalog model id (`<author>/<model>`, never `@...` or `dynamic/...`). */
export function isGatewayModelId(id: string): boolean {
	return GATEWAY_MODEL_ID_PATTERN.test(id)
}

/**
 * The prefix AI Gateway requires on a custom provider's slug when a request names it
 * (https://developers.cloudflare.com/ai-gateway/configuration/custom-providers/).
 */
export const CUSTOM_PROVIDER_PREFIX = 'custom-'

/**
 * A custom provider slug: Cloudflare's `[a-zA-Z0-9_-]+` charset, bounded in length
 * so `custom-<slug>/<model>` can never carry a path, query or fragment.
 */
const CUSTOM_PROVIDER_SLUG_PATTERN = /^[A-Za-z0-9_-]+$/
/** The model name after the slash: the shape the definition schema allows for a gateway model id. */
const CUSTOM_PROVIDER_MODEL_PATTERN = /^[A-Za-z0-9][\w.:@-]*$/
const MAX_CUSTOM_PROVIDER_SLUG_LENGTH = 64
const MAX_CUSTOM_PROVIDER_MODEL_LENGTH = 128

function isCustomProviderSlug(slug: string): boolean {
	return (
		slug.length > 0 &&
		slug.length <= MAX_CUSTOM_PROVIDER_SLUG_LENGTH &&
		CUSTOM_PROVIDER_SLUG_PATTERN.test(slug)
	)
}

function isCustomProviderModelName(model: string): boolean {
	return (
		model.length > 0 &&
		model.length <= MAX_CUSTOM_PROVIDER_MODEL_LENGTH &&
		CUSTOM_PROVIDER_MODEL_PATTERN.test(model)
	)
}

/**
 * Splits an AI Gateway custom provider model id, `custom-<slug>/<model>`, into its
 * provider slug and model name; null for anything else. The slug and model are held
 * to plain id characters and bounded lengths, so an id can never carry a path,
 * query or fragment into the request AI Gateway builds from it.
 */
export function parseCustomProviderModelId(
	id: string,
): { providerSlug: string; model: string } | null {
	const slash = id.indexOf('/')
	if (slash < 0) return null
	const author = id.slice(0, slash)
	const model = id.slice(slash + 1)
	if (!author.startsWith(CUSTOM_PROVIDER_PREFIX)) return null
	const providerSlug = author.slice(CUSTOM_PROVIDER_PREFIX.length)
	if (!isCustomProviderSlug(providerSlug) || !isCustomProviderModelName(model)) return null
	return { providerSlug, model }
}

/** Whether `id` names a model on an AI Gateway custom provider (`custom-<slug>/<model>`). */
export function isCustomProviderModelId(id: string): boolean {
	return parseCustomProviderModelId(id) !== null
}

/** The list a Cloudflare API answer carries, whichever envelope it uses. */
export function resultList(raw: unknown): unknown[] {
	if (Array.isArray(raw)) return raw
	if (raw && typeof raw === 'object') {
		const record = raw as { result?: unknown; data?: unknown }
		if (Array.isArray(record.result)) return record.result
		if (Array.isArray(record.data)) return record.data
	}
	return []
}

/** An enabled AI Gateway custom provider, as the catalog needs it. */
export interface GatewayCustomProvider {
	id: string
	slug: string
	name: string
}

type RawCustomProvider = { id?: unknown; slug?: unknown; name?: unknown; enable?: unknown }

/**
 * Enabled custom providers from `GET /accounts/{id}/ai-gateway/custom-providers`.
 * Cloudflare's schema does not require `enable`, so a missing flag is enabled and
 * only an explicit false is skipped. Reads only the id, slug and name: the answer
 * also carries each provider's base URL and custom headers, whose values may hold
 * credentials, so neither is kept.
 */
export function parseGatewayCustomProviders(raw: unknown): GatewayCustomProvider[] {
	const providers: GatewayCustomProvider[] = []
	for (const entry of resultList(raw) as RawCustomProvider[]) {
		const id = typeof entry?.id === 'string' ? entry.id : ''
		const slug = typeof entry?.slug === 'string' ? entry.slug : ''
		if (!id || !isCustomProviderSlug(slug) || !enabledUnlessDisabled(entry.enable)) continue
		const name = typeof entry.name === 'string' && entry.name ? entry.name : slug
		providers.push({ id, slug, name })
	}
	return providers
}

/** A custom provider pricing rule for one exact model, in US dollars per token. */
export interface GatewayCustomProviderPrice {
	providerId: string
	model: string
	inputPerToken: number
	/** Dollars per cached input token, or null when the rule prices none. */
	cachedInputPerToken: number | null
	outputPerToken: number
}

type RawCustomProviderCost = {
	account_provider_id?: unknown
	model?: unknown
	model_rule?: unknown
	enable?: unknown
	cost_in?: unknown
	cost_out?: unknown
	token_pricing?: unknown
}

/** A finite amount above zero; a rule that prices nothing cannot meter a turn. */
function positiveAmount(value: unknown): number | undefined {
	const n = amount(value)
	return n !== undefined && n > 0 ? n : undefined
}

/**
 * Pricing rules from `GET /accounts/{id}/ai-gateway/custom-providers/costs`, which
 * AI Gateway documents as per-token costs (`cost_in` / `cost_out`, or the
 * `token_pricing` breakdown). Only enabled rules that name one exact model are
 * kept: a `starts-with` or `contains` rule matches ids Hare would have to guess,
 * so it prices nothing here. As with providers, a missing `enable` flag means
 * enabled and only an explicit false is skipped. A rule missing either price is
 * dropped, so an unpriced model is never offered rather than billed at nothing.
 */
export function parseGatewayCustomProviderCosts(raw: unknown): GatewayCustomProviderPrice[] {
	const prices: GatewayCustomProviderPrice[] = []
	for (const entry of resultList(raw) as RawCustomProviderCost[]) {
		const providerId =
			typeof entry?.account_provider_id === 'string' ? entry.account_provider_id : ''
		const model = typeof entry?.model === 'string' ? entry.model : ''
		if (!providerId || !isCustomProviderModelName(model)) continue
		if ((entry.model_rule ?? 'equals') !== 'equals' || !enabledUnlessDisabled(entry.enable))
			continue
		const breakdown = structured(entry.token_pricing) as Record<string, unknown> | null
		const input = positiveAmount(entry.cost_in) ?? positiveAmount(breakdown?.input_tokens)
		const output = positiveAmount(entry.cost_out) ?? positiveAmount(breakdown?.output_tokens)
		if (input === undefined || output === undefined) continue
		prices.push({
			providerId,
			model,
			inputPerToken: input,
			cachedInputPerToken: positiveAmount(breakdown?.input_cached_tokens) ?? null,
			outputPerToken: output,
		})
	}
	return prices
}

/**
 * US dollars per million tokens from a per-token rule, or null when a price would
 * round to zero in `@hare/data`'s integer micro-USD per million tokens, which would
 * bill a turn at nothing.
 */
function customProviderPrice(rule: GatewayCustomProviderPrice): ModelPrice | null {
	// toPrecision(15) drops float noise (0.0000002 * 1e6 = 0.19999999999999998), as @hare/data's
	// micro-USD conversion does, so a listed price is the price the ledger charges.
	const perMillion = (perToken: number) => Number((perToken * 1_000_000).toPrecision(15))
	const input = perMillion(rule.inputPerToken)
	const output = perMillion(rule.outputPerToken)
	const cachedInput =
		rule.cachedInputPerToken === null ? input : perMillion(rule.cachedInputPerToken)
	const priced =
		Number.isFinite(input) &&
		input >= 1e-6 &&
		Number.isFinite(cachedInput) &&
		cachedInput >= 1e-6 &&
		Number.isFinite(output) &&
		output >= 1e-6
	return priced ? { input, cachedInput, output, cacheWrite: null } : null
}

/**
 * Catalog models for the account's custom providers: one per enabled provider and
 * enabled exact-model pricing rule, as `custom-<slug>/<model>`. A rule for a
 * provider that is missing or disabled is skipped (requests to it fail), and so is
 * a model two rules price differently, because Hare cannot tell which the gateway
 * would charge. Context window, efforts and tool calling are unknown for a custom
 * provider: tools are assumed, as they are for a gateway model with no capabilities
 * listed, and no reasoning effort is offered.
 */
export function customProviderModels(options: {
	providers: readonly GatewayCustomProvider[]
	prices: readonly GatewayCustomProviderPrice[]
}): CatalogModel[] {
	const providersById = new Map<string, GatewayCustomProvider>()
	for (const provider of options.providers) providersById.set(provider.id, provider)
	// Store the sole rule per `(providerId, model)`, or `null` once a duplicate makes it ambiguous.
	const rulesByModel = new Map<string, GatewayCustomProviderPrice | null>()
	for (const rule of options.prices) {
		const key = `${rule.providerId}\u0000${rule.model}`
		rulesByModel.set(key, rulesByModel.has(key) ? null : rule)
	}
	const models: CatalogModel[] = []
	for (const rule of rulesByModel.values()) {
		if (!rule) continue
		const provider = providersById.get(rule.providerId)
		if (!provider) continue
		const id = `${CUSTOM_PROVIDER_PREFIX}${provider.slug}/${rule.model}`
		const price = customProviderPrice(rule)
		if (!isCustomProviderModelId(id) || !price) continue
		models.push({
			id,
			label: `${provider.name} · ${rule.model}`,
			price,
			contextWindow: null,
			functionCalling: true,
			efforts: [],
			effortMandatory: false,
			maxOutputTokens: null,
			supportsVision: false,
			supportsStructuredOutput: false,
			supportsReasoning: false,
			cacheWrite: null,
			deprecationDate: null,
			requiresWorkersPaid: false,
		})
	}
	return models.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Gateway catalog models plus the account's custom provider models. A model the
 * catalog already prices keeps the catalog's price; a custom provider model the
 * catalog lists without one takes its pricing rule's price.
 */
export function withCustomProviderModels(
	models: CatalogModel[],
	custom: CatalogModel[],
): CatalogModel[] {
	const byId = new Map<string, CatalogModel>()
	for (const model of models) byId.set(model.id, model)
	for (const model of custom) {
		const listed = byId.get(model.id)
		if (!listed) byId.set(model.id, model)
		else if (!listed.price)
			byId.set(model.id, { ...listed, label: model.label, price: model.price })
	}
	return [...byId.values()]
}

type RawGatewayModel = {
	id?: unknown
	name?: unknown
	label?: unknown
	properties?: unknown
	price?: unknown
	pricing?: unknown
	context_window?: unknown
	context_length?: unknown
	function_calling?: unknown
	capabilities?: unknown
	reasoning_effort?: unknown
	max_output_tokens?: unknown
	vision?: unknown
	structured_output?: unknown
	reasoning?: unknown
	planned_deprecation_date?: unknown
	deprecation_date?: unknown
}

/**
 * USD per million tokens from a gateway catalog entry. Accepts either the
 * Workers AI `properties` price array or an OpenAI-style `pricing` object
 * (`prompt` / `completion` / `input_cache_read` in USD per token). Missing or
 * incomplete prices return `null` so unpriced models are never selectable.
 */
const EMPTY_GATEWAY_PROPS: ReadonlyMap<string, unknown> = new Map()

function gatewayPriceOf(
	entry: RawGatewayModel,
	props: ReadonlyMap<string, unknown>,
): ModelPrice | null {
	const fromProps = priceOf(props.get('price') ?? entry.price)
	if (fromProps) return fromProps
	const pricing = structured(entry.pricing) as {
		prompt?: unknown
		completion?: unknown
		input?: unknown
		output?: unknown
		input_cache_read?: unknown
		input_cache_write?: unknown
		cached_input?: unknown
		cache_write?: unknown
	} | null
	if (!pricing || typeof pricing !== 'object') return null
	const perTokenInput = amount(pricing.prompt)
	const perTokenOutput = amount(pricing.completion)
	if (perTokenInput !== undefined && perTokenOutput !== undefined) {
		const perTokenCached = amount(pricing.input_cache_read)
		const perTokenWrite = amount(pricing.input_cache_write)
		return {
			input: perTokenInput * 1_000_000,
			cachedInput: (perTokenCached ?? perTokenInput) * 1_000_000,
			output: perTokenOutput * 1_000_000,
			cacheWrite: perTokenWrite === undefined ? null : perTokenWrite * 1_000_000,
		}
	}
	const perMInput = amount(pricing.input)
	const perMOutput = amount(pricing.output)
	if (perMInput !== undefined && perMOutput !== undefined) {
		const perMCached = amount(pricing.cached_input)
		const perMWrite = amount(pricing.cache_write)
		return {
			input: perMInput,
			cachedInput: perMCached ?? perMInput,
			output: perMOutput,
			cacheWrite: perMWrite ?? null,
		}
	}
	return null
}

/**
 * Parses AI Gateway catalog model entries into `CatalogModel[]`. Entries that
 * are not valid `<author>/<model>` ids (including `@cf/*`, `dynamic/*`, and
 * bare ids) are skipped. Models without a price keep `price: null` so
 * `offeredModels` excludes them (no unmetered spend).
 */
export function parseGatewayCatalog(raw: unknown): CatalogModel[] {
	const models: CatalogModel[] = []
	for (const entry of resultList(raw) as RawGatewayModel[]) {
		const id =
			typeof entry?.id === 'string' ? entry.id : typeof entry?.name === 'string' ? entry.name : ''
		if (!isGatewayModelId(id)) continue
		let props = EMPTY_GATEWAY_PROPS
		if (Array.isArray(entry.properties) && entry.properties.length > 0) {
			const map = new Map<string, unknown>()
			for (const p of entry.properties as RawProperty[]) {
				if (typeof p?.property_id === 'string') map.set(p.property_id, p.value)
			}
			props = map
		}
		const contextWindow = amount(
			props.get('context_window') ?? entry.context_window ?? entry.context_length,
		)
		const deprecation =
			props.get('planned_deprecation_date') ??
			entry.planned_deprecation_date ??
			entry.deprecation_date
		const parsedEfforts = effortsOf(props.get('reasoning_effort') ?? entry.reasoning_effort)
		const efforts =
			parsedEfforts.efforts.length > 0 ? parsedEfforts.efforts : gatewayModelEfforts(id)
		const fcProp = props.get('function_calling') ?? entry.function_calling
		const caps = Array.isArray(entry.capabilities) ? entry.capabilities : null
		const functionCalling =
			fcProp !== undefined ? flag(fcProp) : caps ? caps.includes('function_calling') : true
		const maxOutput = amount(props.get('max_output_tokens') ?? entry.max_output_tokens)
		const price = gatewayPriceOf(entry, props)
		const structuredOutputProp = props.get('structured_output') ?? entry.structured_output
		models.push({
			id,
			label: typeof entry.label === 'string' && entry.label ? entry.label : labelFor(id),
			price,
			contextWindow: contextWindow === undefined ? null : Math.floor(contextWindow),
			functionCalling,
			efforts,
			effortMandatory: parsedEfforts.mandatory,
			maxOutputTokens: maxOutput === undefined ? null : Math.floor(maxOutput),
			supportsVision:
				flag(props.get('vision') ?? entry.vision) || (caps?.includes('vision') ?? false),
			supportsStructuredOutput:
				structuredOutputProp !== undefined
					? flag(structuredOutputProp)
					: (caps?.includes('structured_output') ?? false) || supportsStructuredOutput(id),
			supportsReasoning:
				flag(props.get('reasoning') ?? entry.reasoning) ||
				parsedEfforts.efforts.length > 0 ||
				(caps?.includes('reasoning') ?? false),
			cacheWrite: price?.cacheWrite ?? null,
			deprecationDate:
				typeof deprecation === 'string' && ISO_DATE_PREFIX_RE.test(deprecation)
					? deprecation.slice(0, 10)
					: null,
			requiresWorkersPaid: false,
		})
	}
	return models
}

export * from './gateway-catalog-fetch'
