import { DEFAULT_LIVE_MODEL_ID, GEMINI_LIVE_STT_MODEL_ID, VENDOR_MODELS } from '@hare/kit/browser'
import type { OrgByok } from '@/lib/byok'

export type ModelKind = 'chat' | 'tts' | 'stt' | 'live'
export type ModelSourceFilter = 'all' | 'credits' | 'byok'

/** A gateway can list thousands of models; typing narrows them to these many. */
const MAX_LIVE_MODELS = 50
const UNSUPPORTED_TTS_PROVIDERS = new Set(['anthropic'])
const UNSUPPORTED_STT_OR_LIVE_PROVIDERS = new Set(['anthropic', 'minimax'])
const CHAT_GATEWAY_EXAMPLE =
	VENDOR_MODELS.chat.find((m) => m.id.startsWith('anthropic/'))?.id ?? 'anthropic/<model>'
const OPENAI_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('openai/'))?.id.slice('openai/'.length) ?? '<model>'
const GOOGLE_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('google/'))?.id ?? 'google/<model>'
const MINIMAX_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('minimax/'))?.id ?? 'minimax/<model>'
const OPENAI_LIVE_EXAMPLE =
	VENDOR_MODELS.live.find((m) => m.id.startsWith('openai/'))?.id ?? 'openai/<model>'
const OPENAI_STT_EXAMPLE =
	VENDOR_MODELS.stt
		.find((m) => m.id.startsWith('openai/') && m.id.includes('whisper'))
		?.id.slice('openai/'.length) ?? '<model>'

const KNOWN_PROVIDER_LABELS: Readonly<Record<string, string>> = {
	'@cf': 'Cloudflare',
	openai: 'OpenAI',
	anthropic: 'Anthropic',
	google: 'Google',
	gemini: 'Google',
	minimax: 'MiniMax',
	mistral: 'Mistral',
	xai: 'xAI',
	deepseek: 'DeepSeek',
	meta: 'Meta',
	groq: 'Groq',
	openrouter: 'OpenRouter',
	perplexity: 'Perplexity',
	cohere: 'Cohere',
	together: 'Together',
	fireworks: 'Fireworks',
	cfgateway: 'CF Gateway',
}

/** Extracts a concise human-readable provider badge label from a model ID prefix. */
export function modelProviderBadge(modelId: string): string | null {
	const trimmed = modelId.trim()
	if (!trimmed) return null
	const slash = trimmed.indexOf('/')
	if (slash <= 0) return null
	const prefix = trimmed.slice(0, slash).toLowerCase()
	if (KNOWN_PROVIDER_LABELS[prefix]) return KNOWN_PROVIDER_LABELS[prefix]
	if (prefix.startsWith('@')) return prefix.slice(1).toUpperCase()
	return prefix.charAt(0).toUpperCase() + prefix.slice(1)
}

/** What a model ID the organization can type looks like, on a gateway or key it has. */
export function modelIdExample(kind: ModelKind, byok: OrgByok): string {
	const [gateway] = byok.unifiedGateways
	if (kind === 'chat') {
		if (gateway) return `${gateway}/${CHAT_GATEWAY_EXAMPLE}`
		const provider = [...byok.activeProviders].find((name) => !byok.unifiedGateways.has(name))
		return `${provider ?? 'openai'}/<model>`
	}
	const unsupported = kind === 'tts' ? UNSUPPORTED_TTS_PROVIDERS : UNSUPPORTED_STT_OR_LIVE_PROVIDERS
	const voiceProviders = [...byok.activeProviders].filter(
		(name) => !byok.unifiedGateways.has(name) && !unsupported.has(name),
	)
	const provider =
		voiceProviders.find((name) => name !== 'google' && name !== 'minimax') ?? voiceProviders[0]
	if (kind === 'tts') {
		if (provider === 'google') return GOOGLE_TTS_EXAMPLE
		if (provider === 'minimax') return MINIMAX_TTS_EXAMPLE
		return `${provider ?? 'openai'}/${OPENAI_TTS_EXAMPLE}`
	}
	if (kind === 'live') {
		return provider === 'openai' ? OPENAI_LIVE_EXAMPLE : DEFAULT_LIVE_MODEL_ID
	}
	return provider === 'google'
		? GEMINI_LIVE_STT_MODEL_ID
		: `${provider ?? 'openai'}/${OPENAI_STT_EXAMPLE}`
}

/** The live models that match what was typed, without those the picker already lists. */
export function matchingLiveModels(options: {
	models: ReadonlyArray<{ id: string; label: string }>
	listed: ReadonlyArray<{ id: string }>
	search: string
}): { shown: Array<{ id: string; label: string }>; more: number } {
	const listed = new Set(options.listed.map((m) => m.id))
	const text = options.search.trim().toLowerCase()
	const matches = options.models.filter(
		(m) =>
			!listed.has(m.id) &&
			(m.id.toLowerCase().includes(text) || m.label.toLowerCase().includes(text)),
	)
	return {
		shown: matches.slice(0, MAX_LIVE_MODELS),
		more: Math.max(0, matches.length - MAX_LIVE_MODELS),
	}
}
