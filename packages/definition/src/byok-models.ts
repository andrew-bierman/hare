// Which models an organization can run on its own provider keys, and why not when it cannot. The settings spec,
// the web pickers, save and import, and the voice runtime all read this, so they never disagree.
import { VENDOR_VOICE_MODELS, type VendorModelKind, vendorSpeakers } from '@hare/kit/browser'
import { parseCloudflareGatewayUrl } from './cloudflare-gateway'
import { BYOK_VENDORS, byokApiStyle, byokProviderOf } from './sampling'
import { isModelId } from './schema'

/** A suggested model that runs on the organization's own key for `provider`. */
export interface ByokModelOption {
	id: string
	label: string
	provider: string
	/** Whether the organization has an active key for `provider`; without one the model cannot be saved. */
	hasKey: boolean
	speakers: string[]
}

const VENDOR_LABELS: Readonly<Record<string, string>> = {
	anthropic: 'Anthropic',
	openai: 'OpenAI',
	google: 'Google',
	minimax: 'MiniMax',
}

const KIND_LABELS: Readonly<Record<VendorModelKind, string>> = {
	chat: 'chat',
	tts: 'text-to-speech',
	stt: 'speech-to-text',
	live: 'live voice',
}

/** A provider's name for people: a vendor's brand, or the name the organization saved its own under. */
export function byokProviderLabel(provider: string): string {
	return VENDOR_LABELS[provider] ?? provider
}

/** Shown in place of a price: the provider bills the organization, so Hare has none to list. */
export function byokBillingText(provider: string): string {
	return `Runs on your organization's own ${byokProviderLabel(provider)} key`
}

export function byokKeyNeededText(provider: string): string {
	return `needs an active ${byokProviderLabel(provider)} key for this organization`
}

/** The models each vendor lists live, by kind, in the order to show them. */
export type ListedVendorModels = ReadonlyMap<
	string,
	Readonly<Partial<Record<VendorModelKind, readonly { id: string; label: string }[]>>>
>

/** Every kind's own-key models. */
export type ByokModels = Record<VendorModelKind, ByokModelOption[]>

/**
 * The models of `kind` to offer, those the organization has a key for first. They are the ones each vendor
 * lists; where it lists none, the speech and live models Hare names itself stand in.
 */
export function byokModelOptions(options: {
	kind: VendorModelKind
	activeProviders: ReadonlySet<string>
	listed?: ListedVendorModels
}): ByokModelOption[] {
	const { kind, activeProviders, listed } = options
	const ordered = [...BYOK_VENDORS].sort(
		(a, b) => Number(activeProviders.has(b)) - Number(activeProviders.has(a)),
	)
	return ordered.flatMap((provider) => {
		const live = listed?.get(provider)?.[kind] ?? []
		const named =
			kind === 'chat'
				? []
				: VENDOR_VOICE_MODELS[kind].filter((m) => byokProviderOf(m.id) === provider)
		return (live.length > 0 ? live : named).map(({ id, label }) => ({
			id,
			label,
			provider,
			hasKey: activeProviders.has(provider),
			speakers: kind === 'tts' || kind === 'live' ? [...vendorSpeakers(id)] : [],
		}))
	})
}

/** `byokModelOptions` for every kind. */
export function byokModels(options: {
	activeProviders: ReadonlySet<string>
	listed?: ListedVendorModels
}): ByokModels {
	return {
		chat: byokModelOptions({ ...options, kind: 'chat' }),
		tts: byokModelOptions({ ...options, kind: 'tts' }),
		stt: byokModelOptions({ ...options, kind: 'stt' }),
		live: byokModelOptions({ ...options, kind: 'live' }),
	}
}

/** The API that runs a full-duplex live voice model on the organization's own key. */
export type ByokLiveApi = 'openai-realtime' | 'openai-live' | 'google-live'

/**
 * The live realtime API a BYOK live voice model is reached through, or null when its provider has none Hare
 * can call. Google uses BidiGenerateContent (`google-live`), OpenAI uses Realtime (`openai-realtime`) or, for its
 * `gpt-live-*` models, the GPT-Live session protocol at `/v1/live/sessions` (`openai-live`), and
 * Cloudflare AI Gateway unified endpoints have chat only.
 */
export function byokLiveApi(options: {
	modelId: string
	baseUrl?: string | null
}): ByokLiveApi | null {
	const provider = byokProviderOf(options.modelId)
	if (!provider || provider === 'minimax') return null
	if (parseCloudflareGatewayUrl(options.baseUrl)?.unified) return null
	switch (byokApiStyle({ provider, baseUrl: options.baseUrl })) {
		case 'openai':
			if (/(?:^|[-/])gpt-live(?:-|$)/.test(options.modelId)) return 'openai-live'
			return /(?:^|[-/])realtime(?:-|$)/.test(options.modelId) ? 'openai-realtime' : null
		case 'openai-compatible':
			return 'openai-realtime'
		case 'google':
			return /(?:^|[-/])(?:live|native-audio)(?:-|$)/.test(options.modelId) ? 'google-live' : null
		case 'anthropic':
			return null
	}
}

/** The API that speaks or transcribes for a speech model on the organization's own key. */
export type ByokSpeechApi = 'openai' | 'google' | 'google-live' | 'minimax'

/**
 * The speech API a BYOK voice model is reached through, or null when its provider has none Hare can call. An
 * organization's own provider is taken to be OpenAI-compatible, as its chat models are. MiniMax speaks through
 * its native `t2a_v2` TTS API (and has no OpenAI-compatible STT endpoint). Google transcribes only over the
 * Live API, so only its `live` models can. A Cloudflare AI Gateway's unified endpoint has chat only.
 */
export function byokSpeechApi(options: {
	kind: 'tts' | 'stt'
	modelId: string
	baseUrl?: string | null
}): ByokSpeechApi | null {
	const provider = byokProviderOf(options.modelId)
	if (!provider) return null
	if (parseCloudflareGatewayUrl(options.baseUrl)?.unified) return null
	if (provider === 'minimax') return options.kind === 'tts' ? 'minimax' : null
	switch (byokApiStyle({ provider, baseUrl: options.baseUrl })) {
		case 'openai':
		case 'openai-compatible':
			return 'openai'
		case 'google':
			if (options.kind === 'tts') return 'google'
			return /(?:^|[-/])live(?:-|$)/.test(options.modelId) ? 'google-live' : null
		case 'anthropic':
			return null
	}
}

/** The providers an organization has an active key for. */
export interface ByokProviders {
	activeProviders: ReadonlySet<string>
	/** Those that are a Cloudflare AI Gateway's unified endpoint, whose models are `<provider>/<model>`. */
	unifiedGateways: ReadonlySet<string>
}

export function byokProvidersOf(
	keys: ReadonlyArray<{ provider: string; status: string; baseUrl: string | null }>,
): ByokProviders {
	const activeProviders = new Set<string>()
	const unifiedGateways = new Set<string>()
	for (const k of keys) {
		if (k.status !== 'active') continue
		activeProviders.add(k.provider)
		if (parseCloudflareGatewayUrl(k.baseUrl)?.unified) {
			unifiedGateways.add(k.provider)
		}
	}
	return { activeProviders, unifiedGateways }
}

/** Why an organization cannot run a model on its own keys, as a sentence, or null when it can. */
export function byokModelProblem(options: {
	kind: VendorModelKind
	modelId: string
	activeProviders: ReadonlySet<string>
	unifiedGateways: ReadonlySet<string>
	/** What the message calls the model, when its kind does not say enough. */
	name?: string
}): string | null {
	const { kind, modelId, activeProviders, unifiedGateways, name = KIND_LABELS[kind] } = options
	const provider = isModelId(modelId) ? byokProviderOf(modelId) : null
	if (!provider) return `That ${name} model is not offered.`
	if (kind === 'live' && !byokLiveApi({ modelId })) {
		return `${modelId} is not offered: Hare cannot use it for ${KIND_LABELS[kind]}.`
	}
	if ((kind === 'tts' || kind === 'stt') && !byokSpeechApi({ kind, modelId })) {
		return `${modelId} is not offered: Hare cannot use it for ${KIND_LABELS[kind]}.`
	}
	if (unifiedGateways.has(provider)) {
		if (kind !== 'chat') {
			return `${modelId} is not offered: a Cloudflare AI Gateway runs chat models only.`
		}
		const upstream = modelId.slice(modelId.indexOf('/') + 1)
		if (!upstream.includes('/')) {
			return `${modelId} does not say which provider to use. Write it as ${provider}/<provider>/<model>, for example ${provider}/openai/${upstream}.`
		}
	}
	if (activeProviders.has(provider)) return null
	return `${modelId} is not offered: it ${byokKeyNeededText(provider)}.`
}
