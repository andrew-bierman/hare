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

type RawModel = { name?: unknown; properties?: unknown }

import { amount, effortsOf, flag, priceOf, type RawProperty, structured } from './catalog-helpers'

const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/

/** A readable label from an id: its last path segment. */
export function labelFor(id: string) {
	const slash = id.lastIndexOf('/')
	return slash === -1 ? id : id.slice(slash + 1) || id
}

const EMPTY_PROPERTIES: ReadonlyMap<string, unknown> = new Map()

/** Catalog entries from the model search response; entries without a usable id are skipped. */
export function parseCatalog(raw: unknown): CatalogModel[] {
	if (!Array.isArray(raw)) return []
	const models: CatalogModel[] = []
	for (const entry of raw as RawModel[]) {
		const id = typeof entry?.name === 'string' ? entry.name : ''
		if (!id.startsWith('@cf/')) continue
		let props = EMPTY_PROPERTIES
		if (Array.isArray(entry.properties) && entry.properties.length > 0) {
			const map = new Map<string, unknown>()
			for (const p of entry.properties as RawProperty[]) {
				if (typeof p?.property_id === 'string') map.set(p.property_id, p.value)
			}
			props = map
		}
		const contextWindow = amount(props.get('context_window'))
		const deprecation = props.get('planned_deprecation_date')
		const { efforts, mandatory } = effortsOf(props.get('reasoning_effort'))
		const price = priceOf(props.get('price'))
		const maxOutput = amount(props.get('max_output_tokens') ?? props.get('max_tokens'))
		const structuredOutput =
			props.get('structured_output') ?? props.get('supports_structured_output')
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
				structuredOutput !== undefined ? flag(structuredOutput) : supportsStructuredOutput(id),
			supportsReasoning: flag(props.get('reasoning')) || efforts.length > 0,
			cacheWrite: price?.cacheWrite ?? null,
			deprecationDate:
				typeof deprecation === 'string' && ISO_DATE_PREFIX_RE.test(deprecation)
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
	const models: VoiceModel[] = []
	for (const entry of raw as RawModel[]) {
		const id = typeof entry?.name === 'string' ? entry.name : ''
		if (!id.startsWith('@cf/')) continue
		const props = (Array.isArray(entry.properties) ? entry.properties : []) as RawProperty[]
		let priceValue: unknown
		for (const p of props) {
			if (p?.property_id === 'price') {
				priceValue = p.value
				break
			}
		}
		const listed = structured(priceValue)
		let firstPrice: VoicePrice | null = null
		let websocketPrice: VoicePrice | null = null
		if (Array.isArray(listed)) {
			for (const e of listed as Array<{ unit?: unknown; price?: unknown; currency?: unknown }>) {
				const usd = amount(e?.price)
				if (typeof e?.unit === 'string' && usd !== undefined && (e.currency ?? 'USD') === 'USD') {
					const item: VoicePrice = { usd, unit: e.unit }
					if (!firstPrice) firstPrice = item
					if (!websocketPrice && e.unit.includes('websocket')) {
						websocketPrice = item
						break
					}
				}
			}
		}
		models.push({ id, label: labelFor(id), price: websocketPrice ?? firstPrice })
	}
	return models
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
	/**
	 * True when `gatewayModels` omits the gateway's public list (e.g. it failed and only custom
	 * provider models were fetched), so stored public gateway rows must be preserved rather than pruned.
	 */
	gatewayModelsIncomplete?: boolean
	/**
	 * True when `gatewayModels` omits the custom provider models because their provider or pricing
	 * listing failed, so stored custom provider rows must be preserved rather than pruned.
	 */
	customProviderModelsIncomplete?: boolean
}

export async function fetchCatalog(ai: ModelSearch): Promise<FetchedCatalog> {
	const [rawText, rawTts, rawStt] = await Promise.all([
		search(ai, 'Text Generation'),
		search(ai, 'Text-to-Speech'),
		search(ai, 'Automatic Speech Recognition'),
	])
	const models = parseCatalog(rawText)
	if (models.length === 0) throw new Error('The model search returned no text models')
	const tts = parseVoiceCatalog(rawTts)
	const stt = parseVoiceCatalog(rawStt)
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
	for (const prefix of UNSUPPORTED_STRUCTURED_OUTPUT_PREFIXES) {
		if (modelId.startsWith(prefix)) return false
	}
	return true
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
export const DEFAULT_LIVE_MODEL_ID = 'google/gemini-live-1'
/**
 * Live voice models Google has shut down or is retiring (2.5 native audio ends on 2027-03-31), all replaced by
 * `gemini-live-1` on the same API: https://ai.google.dev/gemini-api/docs/deprecations. A stored definition that
 * names one reads as the default.
 */
export const RETIRED_LIVE_MODEL_IDS: ReadonlySet<string> = new Set([
	'google/gemini-2.5-flash-native-audio-preview-12-2025',
	'google/gemini-live-2.5-flash-preview',
])
export const DEFAULT_LIVE_SPEAKER = 'Aoede'

/** Default Whisper/transcribe model used by OpenAI Realtime `input_audio_transcription`. */
export const DEFAULT_REALTIME_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe'

export type VoiceModelKind = 'tts' | 'stt' | 'live'
export type VendorModelKind = 'chat' | VoiceModelKind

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

/**
 * https://developers.openai.com/api/docs/guides/live-conversations: GPT-Live has its own voices, and takes
 * none of the Realtime ones but `marin`, its default.
 */
const GPT_LIVE_VOICES = [
	'marin',
	'yomna',
	'nader',
	'pearl',
	'quartz',
	'ripple',
	'halo',
	'vesper',
	'aabha',
	'willow',
	'stone',
	'gleam',
	'meridian',
	'bossa',
	'tempo',
	'beacon',
	'delta',
	'cinder',
	'calandria',
	'compas',
	'hornero',
	'luciernaga',
	'destello',
	'senda',
	'lino',
	'nuri',
	'juni',
	'flitz',
	'brise',
	'sillage',
	'nira',
	'harema',
	'shida',
	'noeul',
	'sandeul',
	'bailin',
	'tanyang',
	'yaz',
	'orkun',
] as const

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
 * Speech and live voice models Hare names itself, under the ids the vendors' own APIs take. A vendor's model list
 * says nothing of voices, and MiniMax's leaves its speech models out. For a provider with a key these stand in only
 * while its own list names no model of that kind. Chat models are never named here: they come from live lists.
 */
export const VENDOR_VOICE_MODELS: Readonly<Record<VoiceModelKind, readonly VendorModel[]>> = {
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
		named('google/gemini-4-live', GEMINI_VOICES),
		named('openai/gpt-live-1.2', GPT_LIVE_VOICES),
		named('openai/gpt-realtime', OPENAI_VOICES),
		named('openai/gpt-realtime-mini', OPENAI_VOICES),
		named('openai/gpt-4o-realtime-preview', OPENAI_VOICES),
		named('openai/gpt-4o-mini-realtime-preview', OPENAI_VOICES),
	],
}

/**
 * The voices a vendor's speech or live model takes. Every model of a family shares them, so a model released
 * after this was written has its voices too; empty for a provider whose voices Hare does not know.
 */
export function vendorSpeakers(id: string): readonly string[] {
	const [provider, model = ''] = id.split('/')
	switch (provider) {
		case 'google':
			return GEMINI_VOICES
		case 'minimax':
			return MINIMAX_VOICES
		case 'openai':
			if (model.includes('-live')) return GPT_LIVE_VOICES
			return model.startsWith('tts-') ? OPENAI_BASE_VOICES : OPENAI_VOICES
		default:
			return []
	}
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

export * from './gateway-catalog'
