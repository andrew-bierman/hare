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
	/** USD per million cache-write tokens; null when cache writes bill at the cached-input rate. */
	cacheWrite?: number | null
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
	/** Max output tokens the provider reports, or null when the catalog does not say. */
	maxOutputTokens: number | null
	/** Whether the model accepts image input (Workers AI `vision` property). */
	supportsVision: boolean
	/** Whether the model takes a JSON Schema `response_format` (Workers AI `structured_output`); derived from the model id when the catalog omits it. */
	supportsStructuredOutput: boolean
	/** Whether the model reasons (Workers AI `reasoning` property or a non-empty effort list). */
	supportsReasoning: boolean
	/** USD per million cache-write tokens, when the catalog prices cache writes separately. */
	cacheWrite: number | null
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

/**
 * Custom provider list responses do not require `enable`; an absent flag means
 * enabled, while an explicit false (boolean or string) disables the entry.
 */
function enabledUnlessDisabled(value: unknown) {
	return value === undefined || flag(value)
}

function amount(value: unknown) {
	// `Number('')` is 0, which would list a model with a blank price as free.
	if (typeof value === 'string' && !value.trim()) return undefined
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
	return {
		input,
		cachedInput: per('per M cached input tokens') ?? input,
		output,
		cacheWrite: per('per M cache write tokens') ?? per('per M cache-write tokens') ?? null,
	}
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
		const price = priceOf(props.get('price'))
		const maxOutput = amount(props.get('max_output_tokens') ?? props.get('max_tokens'))
		models.push({
			id,
			label: labelFor(id),
			price,
			contextWindow: contextWindow === undefined ? null : Math.floor(contextWindow),
			functionCalling: flag(props.get('function_calling')),
			efforts,
			effortMandatory: mandatory,
			maxOutputTokens: maxOutput === undefined ? null : Math.floor(maxOutput),
			supportsVision: flag(props.get('vision') ?? props.get('supports_vision')),
			supportsStructuredOutput:
				(props.get('structured_output') ?? props.get('supports_structured_output')) !== undefined
					? flag(props.get('structured_output') ?? props.get('supports_structured_output'))
					: supportsStructuredOutput(id),
			supportsReasoning: flag(props.get('reasoning')) || efforts.length > 0,
			cacheWrite: price?.cacheWrite ?? null,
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
/**
 * The fallback a definition gets when it names none: the default chat model. A definition that wants a real
 * failover leg names a different `model.fallbackId` (the two legs are the same model otherwise).
 */
export const DEFAULT_FALLBACK_MODEL_ID = DEFAULT_CHAT_MODEL_ID
/** The speech-to-text model a definition gets when it names none. */
export const DEFAULT_STT_MODEL_ID = '@cf/deepgram/flux'
/** The text-to-speech model a definition gets when it names none. */
export const DEFAULT_TTS_MODEL_ID = '@cf/deepgram/aura-1'
/** Placeholder model id used before an agent definition has loaded. */
export const UNSET_MODEL_ID = '@cf/hare/unset'
/** Speech-to-text model id that selects the Nova-3 transcriber over Flux. */
export const NOVA3_STT_MODEL_ID = '@cf/deepgram/nova-3'

/**
 * Google's streaming speech-to-text model on the Gemini Live API
 * (https://ai.google.dev/gemini-api/docs/live-api/live-transcribe). It is not in Cloudflare's catalog, so it runs
 * only on an organization's own Google key and is offered only to organizations that have one.
 */
export const GEMINI_LIVE_STT_MODEL_ID = 'google/gemini-transcribe-live-1'

/** Default full-duplex live voice model and speaker (used when `voice.mode` is `live` or `dual`). */
export const DEFAULT_LIVE_MODEL_ID = 'google/gemini-2.5-flash-native-audio-preview-12-2025'
export const DEFAULT_LIVE_SPEAKER = 'Aoede'

/** Default Whisper/transcribe model used by OpenAI Realtime `input_audio_transcription`. */
export const DEFAULT_REALTIME_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe'

export type VendorModelKind = 'chat' | 'tts' | 'stt' | 'live'

export interface VendorModel {
	/** `<provider>/<vendor model id>`; the provider is the name its key is saved under. */
	id: string
	label: string
	/** Voices of a text-to-speech model, the default first; empty for every other kind. */
	speakers: readonly string[]
}

/** https://platform.openai.com/docs/guides/text-to-speech: the voices `tts-1` and `tts-1-hd` take. */
const OPENAI_BASE_VOICES = [
	'alloy',
	'ash',
	'coral',
	'echo',
	'fable',
	'nova',
	'onyx',
	'sage',
	'shimmer',
] as const
const OPENAI_VOICES = [...OPENAI_BASE_VOICES, 'ballad', 'cedar', 'marin', 'verse'] as const

/** https://ai.google.dev/gemini-api/docs/speech-generation: every Gemini speech model takes all of them. */
const GEMINI_VOICES = [
	'Kore',
	'Achernar',
	'Achird',
	'Algenib',
	'Algieba',
	'Alnilam',
	'Aoede',
	'Autonoe',
	'Callirrhoe',
	'Charon',
	'Despina',
	'Enceladus',
	'Erinome',
	'Fenrir',
	'Gacrux',
	'Iapetus',
	'Laomedeia',
	'Leda',
	'Orus',
	'Puck',
	'Pulcherrima',
	'Rasalgethi',
	'Sadachbia',
	'Sadaltager',
	'Schedar',
	'Sulafat',
	'Umbriel',
	'Vindemiatrix',
	'Zephyr',
	'Zubenelgenubi',
] as const

const MINIMAX_VOICES = [
	'English_expressive_narrator',
	'English_CalmWoman',
	'English_Gentle-voiced_man',
	'English_radiant_girl',
	'English_magnetic_voiced_man',
	'English_compelling_lady1',
	'English_Upbeat_Woman',
	'English_Trustworth_Man',
	'English_ManWithDeepVoice',
	'English_Aussie_Bloke',
] as const

const named = (id: string, speakers: readonly string[] = []): VendorModel => ({
	id,
	label: labelFor(id),
	speakers,
})

/**
 * Models Hare can run on an organization's own provider key. Cloudflare publishes no API that lists third-party
 * models, so the ones worth showing are named here under the ids the vendors' own APIs take. The list is a set of
 * suggestions, never a limit: any other `<provider>/<model>` id can still be typed in.
 */
export const VENDOR_MODELS: Readonly<Record<VendorModelKind, readonly VendorModel[]>> = {
	chat: [
		named('anthropic/claude-opus-5-6'),
		named('anthropic/claude-fable-5-2'),
		named('anthropic/claude-sonnet-5-6'),
		named('anthropic/claude-haiku-5-5'),
		named('openai/gpt-6.3-astra'),
		named('openai/gpt-6.2-sol'),
		named('openai/gpt-6.1-terra'),
		named('openai/gpt-6-luna'),
		named('google/gemini-4-argon'),
		named('google/gemini-4-carbon'),
		named('google/gemini-4-hydrogen'),
		named('google/gemini-4-neon'),
		named('google/gemini-3.8-flash'),
		named('google/gemini-3.5-flash-lite'),
		named('minimax/MiniMax-M4'),
		named('minimax/MiniMax-M4-Highspeed'),
		named('minimax/MiniMax-M3.1-Flash'),
		named('minimax/MiniMax-M3'),
		named('minimax/MiniMax-M2.5'),
	],
	tts: [
		named('openai/gpt-4o-mini-tts', OPENAI_VOICES),
		named('openai/tts-1', OPENAI_BASE_VOICES),
		named('openai/tts-1-hd', OPENAI_BASE_VOICES),
		named('google/gemini-3.8-flash-tts', GEMINI_VOICES),
		named('google/gemini-3.8-flash-lite-tts', GEMINI_VOICES),
		named('minimax/speech-2.8-hd', MINIMAX_VOICES),
		named('minimax/speech-2.8-turbo', MINIMAX_VOICES),
		named('minimax/speech-2.6-hd', MINIMAX_VOICES),
		named('minimax/speech-2.6-turbo', MINIMAX_VOICES),
		named('minimax/speech-02-hd', MINIMAX_VOICES),
	],
	stt: [
		named(GEMINI_LIVE_STT_MODEL_ID),
		named('openai/gpt-transcribe'),
		named('openai/gpt-4o-transcribe'),
		named('openai/gpt-4o-mini-transcribe'),
		named('openai/whisper-1'),
	],
	live: [
		named(DEFAULT_LIVE_MODEL_ID, GEMINI_VOICES),
		named('google/gemini-live-2.5-flash-preview', GEMINI_VOICES),
		named('openai/gpt-realtime', OPENAI_VOICES),
		named('openai/gpt-realtime-mini', OPENAI_VOICES),
		named('openai/gpt-4o-realtime-preview', OPENAI_VOICES),
		named('openai/gpt-4o-mini-realtime-preview', OPENAI_VOICES),
	],
}

/**
 * Built-in catalog used only until the first successful refresh: the models
 * Tern shipped with, at their Workers AI list prices when this was written.
 */
export const SEED_CATALOG: readonly CatalogModel[] = [
	{
		id: '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
		label: 'deepseek-v4.1-flash-1214',
		price: { input: 0.3, cachedInput: 0.006, output: 1.2, cacheWrite: null },
		contextWindow: 1_048_576,
		functionCalling: true,
		efforts: ['none', 'low', 'high', 'max'],
		effortMandatory: false,
		maxOutputTokens: null,
		supportsVision: false,
		supportsStructuredOutput: true,
		supportsReasoning: true,
		cacheWrite: null,
		deprecationDate: null,
		requiresWorkersPaid: true,
	},
	{
		id: '@cf/google/gemma-4-26b-a4b-it',
		label: 'gemma-4-26b-a4b-it',
		price: { input: 0.1, cachedInput: 0.05, output: 0.3, cacheWrite: null },
		contextWindow: 256_000,
		functionCalling: true,
		efforts: [],
		effortMandatory: false,
		maxOutputTokens: null,
		supportsVision: false,
		supportsStructuredOutput: true,
		supportsReasoning: true,
		cacheWrite: null,
		deprecationDate: null,
		requiresWorkersPaid: false,
	},
	{
		id: '@cf/openai/gpt-oss-120b',
		label: 'gpt-oss-120b',
		price: { input: 0.35, cachedInput: 0.35, output: 0.75, cacheWrite: null },
		contextWindow: 128_000,
		functionCalling: true,
		efforts: ['low', 'medium', 'high'],
		effortMandatory: true,
		maxOutputTokens: null,
		supportsVision: false,
		supportsStructuredOutput: true,
		supportsReasoning: true,
		cacheWrite: null,
		deprecationDate: null,
		requiresWorkersPaid: false,
	},
	{
		id: '@cf/zai-org/glm-5.3',
		label: 'glm-5.3',
		price: { input: 1.4, cachedInput: 0.26, output: 4.4, cacheWrite: null },
		contextWindow: 1_048_576,
		functionCalling: true,
		efforts: ['low', 'high', 'max'],
		effortMandatory: true,
		maxOutputTokens: null,
		supportsVision: false,
		supportsStructuredOutput: true,
		supportsReasoning: true,
		cacheWrite: null,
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

/** The voice a definition starts on when it names none: the first voice of the default TTS model. */
export const DEFAULT_TTS_SPEAKER = TTS_SPEAKERS[DEFAULT_TTS_MODEL_ID][0]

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
function resultList(raw: unknown): unknown[] {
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
	const priced = [input, cachedInput, output].every((usd) => Number.isFinite(usd) && usd >= 1e-6)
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
	const providersById = new Map(options.providers.map((provider) => [provider.id, provider]))
	const rulesByModel = new Map<string, GatewayCustomProviderPrice[]>()
	for (const rule of options.prices) {
		const key = `${rule.providerId}\u0000${rule.model}`
		rulesByModel.set(key, [...(rulesByModel.get(key) ?? []), rule])
	}
	const models: CatalogModel[] = []
	for (const rules of rulesByModel.values()) {
		const [rule] = rules
		const provider = rule ? providersById.get(rule.providerId) : undefined
		if (!rule || !provider || rules.length !== 1) continue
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
	const byId = new Map(models.map((model) => [model.id, model]))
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
function gatewayPriceOf(entry: RawGatewayModel, props: Map<string, unknown>): ModelPrice | null {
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
		const maxOutput = amount(props.get('max_output_tokens') ?? entry.max_output_tokens)
		const price = gatewayPriceOf(entry, props)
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
				(props.get('structured_output') ?? entry.structured_output) !== undefined
					? flag(props.get('structured_output') ?? entry.structured_output)
					: (caps?.includes('structured_output') ?? false) || supportsStructuredOutput(id),
			supportsReasoning:
				flag(props.get('reasoning') ?? entry.reasoning) ||
				parsedEfforts.efforts.length > 0 ||
				(caps?.includes('reasoning') ?? false),
			cacheWrite: price?.cacheWrite ?? null,
			deprecationDate:
				typeof deprecation === 'string' && /^\d{4}-\d{2}-\d{2}/.test(deprecation)
					? deprecation.slice(0, 10)
					: null,
			requiresWorkersPaid: false,
		})
	}
	return models
}

/** Custom providers and pricing rules per page; the API caps `per_page` at 100. */
const CUSTOM_PROVIDER_PAGE_SIZE = 100
/** A guard against a listing that never stops paging. */
const MAX_CUSTOM_PROVIDER_PAGES = 10

/** A failed account-scoped AI Gateway listing; carries only the status, never a body or token. */
class GatewayListingError extends Error {
	constructor(
		name: string,
		readonly status: number,
	) {
		super(`AI Gateway ${name} request failed with status ${status}`)
	}
}

/** Every page of an account-scoped AI Gateway listing, or a throw naming the failed request. */
async function fetchGatewayListing(options: {
	url: string
	name: string
	apiToken: string
	send: typeof fetch
}): Promise<unknown[]> {
	const list: unknown[] = []
	for (let page = 1; page <= MAX_CUSTOM_PROVIDER_PAGES; page++) {
		const res = await options.send(
			`${options.url}?enable=true&per_page=${CUSTOM_PROVIDER_PAGE_SIZE}&page=${page}`,
			{ headers: { authorization: `Bearer ${options.apiToken}` } },
		)
		if (!res.ok) {
			throw new GatewayListingError(options.name, res.status)
		}
		const batch = resultList(await res.json())
		list.push(...batch)
		if (batch.length < CUSTOM_PROVIDER_PAGE_SIZE) break
	}
	return list
}

/**
 * The account's enabled AI Gateway custom providers. Throws on a failed request,
 * so a token without AI Gateway read permission is reported rather than silently
 * leaving custom provider models out of the catalog.
 */
export async function fetchGatewayCustomProviders(options: {
	accountId: string
	apiToken: string
	fetch?: typeof fetch
}): Promise<GatewayCustomProvider[]> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/custom-providers`
	const list = await fetchGatewayListing({
		url,
		name: 'custom providers',
		apiToken: options.apiToken,
		send: options.fetch ?? fetch,
	})
	return parseGatewayCustomProviders(list)
}

/** The account's enabled AI Gateway custom provider pricing rules, in dollars per token. */
export async function fetchGatewayCustomProviderCosts(options: {
	accountId: string
	apiToken: string
	fetch?: typeof fetch
}): Promise<GatewayCustomProviderPrice[]> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/custom-providers/costs`
	const list = await fetchGatewayListing({
		url,
		name: 'custom provider pricing rules',
		apiToken: options.apiToken,
		send: options.fetch ?? fetch,
	})
	return parseGatewayCustomProviderCosts(list)
}

/** Runs an optional custom provider listing, logging only its status when it fails. */
async function optionalGatewayListing<T>(options: {
	name: string
	load: () => Promise<T>
	fallback: T
}): Promise<T> {
	try {
		return await options.load()
	} catch (error) {
		const status = error instanceof GatewayListingError ? ` with status ${error.status}` : ''
		console.warn(
			`AI Gateway ${options.name} request failed${status}; continuing without custom provider models`,
		)
		return options.fallback
	}
}

/**
 * Fetches live chat models for a single named AI Gateway: the gateway's catalog
 * models, plus the account's custom provider models, which the catalog endpoints
 * do not list because they publish only public models. Refuses blank or `default`
 * gateway ids so the catch-all gateway is never queried. Throws only when the
 * gateway catalog request fails, so the caller keeps its last good gateway models
 * and logs why; a failed custom provider listing logs its status and contributes
 * no custom models while the public gateway catalog still refreshes.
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
	const [catalog, providers, costs] = await Promise.all([
		send(url, { headers: { authorization: `Bearer ${options.apiToken}` } }).then(async (res) => {
			if (!res.ok) {
				throw new Error(`AI Gateway catalog request failed with status ${res.status}`)
			}
			return parseGatewayCatalog(await res.json())
		}),
		optionalGatewayListing({
			name: 'custom providers',
			load: () =>
				fetchGatewayCustomProviders({
					accountId: options.accountId,
					apiToken: options.apiToken,
					fetch: send,
				}),
			fallback: [] as GatewayCustomProvider[],
		}),
		optionalGatewayListing({
			name: 'custom provider pricing rules',
			load: () =>
				fetchGatewayCustomProviderCosts({
					accountId: options.accountId,
					apiToken: options.apiToken,
					fetch: send,
				}),
			fallback: [] as GatewayCustomProviderPrice[],
		}),
	])
	return withCustomProviderModels(catalog, customProviderModels({ providers, prices: costs }))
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
