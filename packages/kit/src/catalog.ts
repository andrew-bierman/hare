/**
 * The Workers AI model catalog as plain data: which chat models exist, what
 * they cost, whether they call tools, which reasoning efforts they take, when
 * they retire; and which speech models (TTS, STT) exist and what they cost.
 * Read from the AI binding's model search (the same data as the account's
 * `ai/models/search` REST endpoint). Storage and refresh scheduling belong to
 * the caller (A3 keeps it in D1); a failed fetch throws so the caller keeps
 * its last good catalog. Ported from Tern `src/agent/catalog.ts`.
 */

/** US dollars per million tokens. Cached input is billed at `cachedInput`. */
export interface ModelPrice {
	input: number
	cachedInput: number
	output: number
}

/** Reasoning efforts in increasing order, as the AI SDK's `reasoning` call option spells them. */
export const REASONING_EFFORTS = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export interface CatalogModel {
	/** Workers AI id, `@cf/author/model`. */
	id: string
	label: string
	/** US dollars per million tokens; null when the catalog lists no input or output price. */
	price: ModelPrice | null
	contextWindow: number | null
	functionCalling: boolean
	/** Efforts the model takes, lowest first; empty when it takes no effort setting. */
	efforts: ReasoningEffort[]
	/** Whether reasoning stays on: "none" is never offered for such a model. */
	effortMandatory: boolean
	/** `YYYY-MM-DD` the model is due to be retired, if one is planned. */
	deprecationDate: string | null
	requiresWorkersPaid: boolean
}

/** A speech model's price: US dollars per the catalog's unit, such as "per 1k characters". */
export interface VoicePrice {
	usd: number
	unit: string
}

export interface VoiceModel {
	/** Workers AI id, `@cf/author/model`. */
	id: string
	label: string
	price: VoicePrice | null
}

/** A stored catalog's freshness, as a settings screen shows it. */
export interface CatalogState {
	models: CatalogModel[]
	/** Text-to-speech models. */
	tts: VoiceModel[]
	/** Speech-to-text models. */
	stt: VoiceModel[]
	/** "live" once a refresh has succeeded; "seed" until then. */
	source: 'live' | 'seed'
	/** When the stored catalog was fetched (ms since epoch); null for the seed. */
	fetchedAt: number | null
	/** The last refresh's error, cleared by a successful one. */
	lastError: string | null
	lastAttemptAt: number | null
}

/** The catalog is refreshed once it is this old (and daily on a schedule). */
export const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Text-generation models per catalog page; the binding pages like the REST API. */
const PAGE_SIZE = 100
/** A guard against a catalog that never stops paging. */
const MAX_PAGES = 10

type RawProperty = { property_id?: unknown; value?: unknown }
type RawModel = { name?: unknown; properties?: unknown }

/**
 * The binding types every property value as a string, but structured ones
 * (price, reasoning_effort) arrive as JSON values; accept both spellings.
 */
function structured(value: unknown): unknown {
	if (typeof value !== 'string') return value
	try {
		return JSON.parse(value)
	} catch {
		return value
	}
}

function flag(value: unknown) {
	return value === true || value === 'true'
}

function amount(value: unknown) {
	const n = typeof value === 'string' ? Number(value) : value
	return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
}

function priceOf(value: unknown): ModelPrice | null {
	const entries = structured(value)
	if (!Array.isArray(entries)) return null
	const per = (unit: string) =>
		amount(
			(entries as Array<{ unit?: unknown; price?: unknown; currency?: unknown }>).find(
				(e) => e?.unit === unit && (e.currency === undefined || e.currency === 'USD'),
			)?.price,
		)
	const input = per('per M input tokens')
	const output = per('per M output tokens')
	if (input === undefined || output === undefined) return null
	return { input, cachedInput: per('per M cached input tokens') ?? input, output }
}

function effortsOf(value: unknown) {
	const given = structured(value) as { supported_efforts?: unknown; mandatory?: unknown } | null
	const mandatory = flag(given?.mandatory)
	const listed = Array.isArray(given?.supported_efforts) ? given.supported_efforts : []
	const efforts = REASONING_EFFORTS.filter(
		(effort) => listed.includes(effort) && !(mandatory && effort === 'none'),
	)
	return { efforts, mandatory }
}

/** A readable label from an id: its last path segment. */
export function labelFor(id: string) {
	return id.split('/').at(-1) || id
}

/** Catalog entries from the model search response; entries without a usable id are skipped. */
export function parseCatalog(raw: unknown): CatalogModel[] {
	if (!Array.isArray(raw)) return []
	const models: CatalogModel[] = []
	for (const entry of raw as RawModel[]) {
		const id = typeof entry?.name === 'string' ? entry.name : ''
		if (!id.startsWith('@cf/')) continue
		const props = new Map<string, unknown>()
		for (const p of (Array.isArray(entry.properties) ? entry.properties : []) as RawProperty[]) {
			if (typeof p?.property_id === 'string') props.set(p.property_id, p.value)
		}
		const contextWindow = amount(props.get('context_window'))
		const deprecation = props.get('planned_deprecation_date')
		const { efforts, mandatory } = effortsOf(props.get('reasoning_effort'))
		models.push({
			id,
			label: labelFor(id),
			price: priceOf(props.get('price')),
			contextWindow: contextWindow === undefined ? null : Math.floor(contextWindow),
			functionCalling: flag(props.get('function_calling')),
			efforts,
			effortMandatory: mandatory,
			deprecationDate:
				typeof deprecation === 'string' && /^\d{4}-\d{2}-\d{2}/.test(deprecation)
					? deprecation.slice(0, 10)
					: null,
			requiresWorkersPaid: flag(props.get('require_workers_paid')),
		})
	}
	return models
}

/**
 * Speech models from the model search response. A call streams audio over a
 * WebSocket, so a model priced per WebSocket minute is shown at that price.
 */
export function parseVoiceCatalog(raw: unknown): VoiceModel[] {
	if (!Array.isArray(raw)) return []
	return (raw as RawModel[]).flatMap((entry) => {
		const id = typeof entry?.name === 'string' ? entry.name : ''
		if (!id.startsWith('@cf/')) return []
		const props = (Array.isArray(entry.properties) ? entry.properties : []) as RawProperty[]
		const listed = structured(props.find((p) => p?.property_id === 'price')?.value)
		const prices = (Array.isArray(listed) ? listed : []).flatMap(
			(e: { unit?: unknown; price?: unknown; currency?: unknown }) => {
				const usd = amount(e?.price)
				return typeof e?.unit === 'string' && usd !== undefined && (e.currency ?? 'USD') === 'USD'
					? [{ usd, unit: e.unit }]
					: []
			},
		)
		const price = prices.find((p) => p.unit.includes('websocket')) ?? prices[0] ?? null
		return [{ id, label: labelFor(id), price }]
	})
}

/**
 * Efforts an AI Gateway catalog model takes, known from its id. Gemini models
 * take chat completions' `reasoning_effort`, which the AI SDK provider sends
 * to gateway models as low, medium or high. Other prefixes are proved in A9.
 */
export function gatewayModelEfforts(id: string): ReasoningEffort[] {
	return id.startsWith('google/gemini-') ? ['low', 'medium', 'high'] : []
}

/**
 * The effort a chat turn uses when none is chosen: the lowest the model takes
 * that the request can carry as a level. "none" is skipped because Workers
 * AI's reasoning-off switch differs by model; it stays selectable.
 */
export function defaultEffort(model: Pick<CatalogModel, 'efforts'>): ReasoningEffort | null {
	return model.efforts.find((effort) => effort !== 'none') ?? model.efforts[0] ?? null
}

/** Default chat model and fallback for new agents/templates (cheapest priced tool-calling pair). */
export const DEFAULT_CHAT_MODEL_ID = '@cf/google/gemma-4-26b-a4b-it'
export const DEFAULT_FALLBACK_CHAT_MODEL_ID = '@cf/meta/llama-4-scout-17b-16e-instruct'
/** Placeholder model id used before an agent definition has loaded. */
export const UNSET_MODEL_ID = '@cf/hare/unset'
/** Speech-to-text model id that selects the Nova-3 transcriber over Flux. */
export const NOVA3_STT_MODEL_ID = '@cf/deepgram/nova-3'

/**
 * Built-in catalog used only until the first successful refresh: the models
 * Tern shipped with, at their Workers AI list prices when this was written.
 */
export const SEED_CATALOG: readonly CatalogModel[] = [
	{
		id: '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
		label: 'deepseek-v4.1-flash-1214',
		price: { input: 0.3, cachedInput: 0.006, output: 1.2 },
		contextWindow: 1_048_576,
		functionCalling: true,
		efforts: ['none', 'low', 'high', 'max'],
		effortMandatory: false,
		deprecationDate: null,
		requiresWorkersPaid: true,
	},
	{
		id: '@cf/google/gemma-4-26b-a4b-it',
		label: 'gemma-4-26b-a4b-it',
		price: { input: 0.1, cachedInput: 0.05, output: 0.3 },
		contextWindow: 256_000,
		functionCalling: true,
		efforts: [],
		effortMandatory: false,
		deprecationDate: null,
		requiresWorkersPaid: false,
	},
	{
		id: '@cf/openai/gpt-oss-120b',
		label: 'gpt-oss-120b',
		price: { input: 0.35, cachedInput: 0.35, output: 0.75 },
		contextWindow: 128_000,
		functionCalling: true,
		efforts: ['low', 'medium', 'high'],
		effortMandatory: true,
		deprecationDate: null,
		requiresWorkersPaid: false,
	},
	{
		id: '@cf/zai-org/glm-5.3',
		label: 'glm-5.3',
		price: { input: 1.4, cachedInput: 0.26, output: 4.4 },
		contextWindow: 1_048_576,
		functionCalling: true,
		efforts: ['low', 'high', 'max'],
		effortMandatory: true,
		deprecationDate: null,
		requiresWorkersPaid: true,
	},
]

/** Speech models used only until the first successful refresh, at their list prices when this was written. */
export const SEED_VOICE_CATALOG: { tts: readonly VoiceModel[]; stt: readonly VoiceModel[] } = {
	tts: [
		{
			id: '@cf/deepgram/aura-1',
			label: 'aura-1',
			price: { usd: 0.015, unit: 'per 1k characters' },
		},
	],
	stt: [
		{
			id: '@cf/deepgram/flux',
			label: 'flux',
			price: { usd: 0.0077, unit: 'per audio minute (websocket)' },
		},
		{
			id: '@cf/deepgram/nova-3',
			label: 'nova-3',
			price: { usd: 0.0092, unit: 'per audio minute (websocket)' },
		},
	],
}

/**
 * Speakers of each Workers AI text-to-speech model the voice pipeline drives.
 * The first listed is the voice a switch to the model starts on.
 */
export const TTS_SPEAKERS = {
	'@cf/deepgram/aura-1': [
		'asteria',
		'angus',
		'arcas',
		'athena',
		'helios',
		'hera',
		'luna',
		'orion',
		'orpheus',
		'perseus',
		'stella',
		'zeus',
	],
	'@cf/deepgram/aura-2-en': [
		'luna',
		'amalthea',
		'andromeda',
		'apollo',
		'arcas',
		'aries',
		'asteria',
		'athena',
		'atlas',
		'aurora',
		'callista',
		'cora',
		'cordelia',
		'delia',
		'draco',
		'electra',
		'harmonia',
		'helena',
		'hera',
		'hermes',
		'hyperion',
		'iris',
		'janus',
		'juno',
		'jupiter',
		'mars',
		'minerva',
		'neptune',
		'odysseus',
		'ophelia',
		'orion',
		'orpheus',
		'pandora',
		'phoebe',
		'pluto',
		'saturn',
		'thalia',
		'theia',
		'vesta',
		'zeus',
	],
	'@cf/deepgram/aura-2-es': [
		'aquila',
		'alvaro',
		'carina',
		'celeste',
		'diana',
		'estrella',
		'javier',
		'nestor',
		'selena',
		'sirio',
	],
} as const satisfies Record<string, readonly string[]>
export type TtsModelId = keyof typeof TTS_SPEAKERS

/** The speakers a TTS model takes; empty for a model the voice pipeline does not drive. */
export function ttsSpeakers(model: string): readonly string[] {
	return (TTS_SPEAKERS as Record<string, readonly string[]>)[model] ?? []
}

/** The binding's model search, the one call a fetch needs. */
export interface ModelSearch {
	models(params: { task: string; per_page: number; page: number }): Promise<unknown>
}

/** Every model the search lists for a task, page by page. */
async function search(ai: ModelSearch, task: string) {
	const raw: unknown[] = []
	for (let page = 1; page <= MAX_PAGES; page++) {
		const batch = await ai.models({ task, per_page: PAGE_SIZE, page })
		if (!Array.isArray(batch)) throw new Error('The model search returned no list')
		raw.push(...(batch as unknown[]))
		if (batch.length < PAGE_SIZE) break
	}
	return raw
}

export interface FetchedCatalog {
	models: CatalogModel[]
	tts: VoiceModel[]
	stt: VoiceModel[]
	/** AI Gateway catalog chat models from the named gateway (`source: 'gateway'`). */
	gatewayModels?: CatalogModel[]
}

const GATEWAY_MODEL_ID_PATTERN = /^(?!dynamic\/)[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.:@-]*$/

/** Whether `id` is an AI Gateway catalog model id (`<author>/<model>`, never `@...` or `dynamic/...`). */
export function isGatewayModelId(id: string): boolean {
	return GATEWAY_MODEL_ID_PATTERN.test(id)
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
	planned_deprecation_date?: unknown
	deprecation_date?: unknown
}

/**
 * USD per million tokens from a gateway catalog entry. Accepts either the
 * Workers AI `properties` price array or an OpenAI-style `pricing` object
 * (`prompt` / `completion` / `input_cache_read` in USD per token). Missing or
 * incomplete prices return `null` so unpriced models are never selectable.
 */
function gatewayPriceOf(entry: RawGatewayModel, props: Map<string, unknown>): ModelPrice | null {
	const fromProps = priceOf(props.get('price') ?? entry.price)
	if (fromProps) return fromProps
	const pricing = structured(entry.pricing) as {
		prompt?: unknown
		completion?: unknown
		input?: unknown
		output?: unknown
		input_cache_read?: unknown
		cached_input?: unknown
	} | null
	if (!pricing || typeof pricing !== 'object') return null
	const perTokenInput = amount(pricing.prompt)
	const perTokenOutput = amount(pricing.completion)
	if (perTokenInput !== undefined && perTokenOutput !== undefined) {
		const perTokenCached = amount(pricing.input_cache_read)
		return {
			input: perTokenInput * 1_000_000,
			cachedInput: (perTokenCached ?? perTokenInput) * 1_000_000,
			output: perTokenOutput * 1_000_000,
		}
	}
	const perMInput = amount(pricing.input)
	const perMOutput = amount(pricing.output)
	if (perMInput !== undefined && perMOutput !== undefined) {
		const perMCached = amount(pricing.cached_input)
		return { input: perMInput, cachedInput: perMCached ?? perMInput, output: perMOutput }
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
	const list = Array.isArray(raw)
		? raw
		: raw && typeof raw === 'object' && Array.isArray((raw as { result?: unknown }).result)
			? (raw as { result: unknown[] }).result
			: raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
				? (raw as { data: unknown[] }).data
				: []
	const models: CatalogModel[] = []
	for (const entry of list as RawGatewayModel[]) {
		const id =
			typeof entry?.id === 'string' ? entry.id : typeof entry?.name === 'string' ? entry.name : ''
		if (!isGatewayModelId(id)) continue
		const props = new Map<string, unknown>()
		for (const p of (Array.isArray(entry.properties) ? entry.properties : []) as RawProperty[]) {
			if (typeof p?.property_id === 'string') props.set(p.property_id, p.value)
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
		models.push({
			id,
			label: typeof entry.label === 'string' && entry.label ? entry.label : labelFor(id),
			price: gatewayPriceOf(entry, props),
			contextWindow: contextWindow === undefined ? null : Math.floor(contextWindow),
			functionCalling,
			efforts,
			effortMandatory: parsedEfforts.mandatory,
			deprecationDate:
				typeof deprecation === 'string' && /^\d{4}-\d{2}-\d{2}/.test(deprecation)
					? deprecation.slice(0, 10)
					: null,
			requiresWorkersPaid: false,
		})
	}
	return models
}

/**
 * Fetches live chat models for a single named AI Gateway. Refuses blank or
 * `default` gateway ids so the catch-all gateway is never queried.
 */
export async function fetchGatewayCatalog(options: {
	accountId: string
	apiToken: string
	gatewayId: string
	fetch?: typeof fetch
}): Promise<CatalogModel[]> {
	const gatewayId = options.gatewayId.trim()
	if (!gatewayId || gatewayId.toLowerCase() === 'default') {
		throw new RangeError('AI Gateway id must be a named gateway, never "default".')
	}
	const send = options.fetch ?? fetch
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/gateways/${encodeURIComponent(gatewayId)}/models`
	const res = await send(url, {
		headers: { authorization: `Bearer ${options.apiToken}` },
	})
	if (!res.ok) {
		throw new Error(`AI Gateway catalog request failed with status ${res.status}`)
	}
	return parseGatewayCatalog(await res.json())
}

/**
 * Every text-generation and speech model. Throws on a failed or empty answer,
 * so the caller keeps its last good catalog and notes the error.
 */
export async function fetchCatalog(ai: ModelSearch): Promise<FetchedCatalog> {
	const models = parseCatalog(await search(ai, 'Text Generation'))
	if (models.length === 0) throw new Error('The model search returned no text models')
	const tts = parseVoiceCatalog(await search(ai, 'Text-to-Speech'))
	const stt = parseVoiceCatalog(await search(ai, 'Automatic Speech Recognition'))
	if (tts.length === 0 || stt.length === 0) {
		throw new Error('The model search returned no speech models')
	}
	return { models, tts, stt }
}

/** Whether a catalog fetched at `fetchedAt` (null: never) is due a refresh. */
export function catalogIsStale(fetchedAt: number | null, now = Date.now()) {
	return fetchedAt === null || now - fetchedAt > CATALOG_MAX_AGE_MS
}

/**
 * Model id prefixes known not to support JSON Schema `response_format`.
 * Mirrors `agents@0.37.1` internal `quirksFor` (not exported from `agents`), where
 * `@cf/mistralai/*` sets `jsonSchema: "unsupported"` and silently drops `response_format`.
 */
const UNSUPPORTED_STRUCTURED_OUTPUT_PREFIXES = ['@cf/mistralai/'] as const

/** Whether the given model supports structured JSON Schema `response_format`. */
export function supportsStructuredOutput(modelId: string): boolean {
	return !UNSUPPORTED_STRUCTURED_OUTPUT_PREFIXES.some((prefix) => modelId.startsWith(prefix))
}
