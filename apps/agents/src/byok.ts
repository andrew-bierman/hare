/**
 * Per-org BYOK routing for gateway models (A9 slice 2).
 *
 * A gateway model id (`anthropic/*`, `openai/*`, `google/*`) is a BYOK leg when the org has a
 * stored key for its provider. The key is resolved once per turn, in memory only, and the leg is
 * built as a vendor provider model object (`createAnthropic` / `createOpenAI` /
 * `createGoogleGenerativeAI`) wrapped by `createAI` with `vendorKey: "request"`, so the
 * request carries the org's own key and AI Gateway's credential order puts it ahead of Unified
 * Billing. A string id would go through the Workers AI /run path, which never forwards a
 * vendor key — hence the model object.
 *
 * Fail-closed: when a BYOK leg is selected and the key is missing, revoked, or invalid, the
 * turn fails with a `ByokError` naming the provider. It never falls through to Unified
 * Billing credits: a BYOK primary falls back only to a fallback that is on the org's own key too.
 */
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'
import {
	byokApiStyle,
	type ByokProvider,
	byokProviderLabel,
	byokProviderOf,
	cloudflareGatewayHeaders,
	type EffortSetting,
	PROVIDER_DEFAULT,
} from '@hare/definition'

export { type ByokProvider, byokProviderOf }

/** Default OpenAI-compatible MiniMax API base URL when no custom `baseUrl` is configured. */
export const DEFAULT_MINIMAX_BASE_URL = 'https://api.minimax.io/v1'

/** What the store says about one org's key for a provider. Plaintext only on `ok`. */
export type ByokKeyState =
	| {
			status: 'ok'
			apiKey: string | null
			gatewayToken?: string | null
			gatewayId?: string | null
			baseUrl?: string | null
	  }
	| { status: 'missing' }
	| { status: 'revoked' }
	| { status: 'invalid'; detail?: string }

/** Resolves one org's key for a provider (decrypting in memory; never persisted back). */
export type ByokKeyLookup = (provider: ByokProvider) => Promise<ByokKeyState>

/** Why a key could not be used; `no-base-url`: a custom provider's key does not say where to send it. */
type ByokFailure = Exclude<ByokKeyState['status'], 'ok'> | 'no-base-url'

/** Providers whose own endpoint is known; any other needs a base URL. */
const KNOWN_PROVIDERS: ReadonlySet<ByokProvider> = new Set([
	'anthropic',
	'openai',
	'google',
	'minimax',
])

/** A BYOK leg whose key could not be used. The turn fails instead of billing credits. */
export class ByokError extends Error {
	override name = 'ByokError'
	readonly provider: ByokProvider
	readonly status: ByokFailure
	constructor(provider: ByokProvider, status: ByokFailure) {
		super(byokMessage(provider, status))
		this.provider = provider
		this.status = status
	}
}

function byokMessage(provider: ByokProvider, status: ByokFailure): string {
	const label = byokProviderLabel(provider)
	switch (status) {
		case 'missing':
			return `No ${label} API key is set for this organization. Add one in Settings, or switch to a Workers AI model.`
		case 'revoked':
			return `The ${label} API key for this organization was revoked. Add a new key in Settings, or switch to a Workers AI model.`
		case 'invalid':
			return `The ${label} API key for this organization was rejected by the provider. Update it in Settings, or switch to a Workers AI model.`
		case 'no-base-url':
			return `The ${label} API key for this organization has no base URL. Add one in Settings, or switch to a Workers AI model.`
	}
}

/** A resolved leg: credits (no key needed) or a BYOK leg carrying its plaintext key. */
export type ByokLeg =
	| { kind: 'credits' }
	| {
			kind: 'byok'
			provider: ByokProvider
			/** Null when the org's Cloudflare AI Gateway holds the provider keys and only its token is sent. */
			apiKey: string | null
			gatewayToken?: string | null
			gatewayId?: string | null
			baseUrl?: string | null
	  }

export type OwnKeyLeg = Extract<ByokLeg, { kind: 'byok' }>

/**
 * Resolves one model leg. Non-BYOK models are credits. A BYOK model fails closed: any state
 * other than `ok` throws a `ByokError`, so callers never build a credits leg by accident. So does a
 * custom provider with no base URL: the OpenAI-compatible client would send its key to OpenAI.
 */
export async function resolveByokLeg(modelId: string, lookup: ByokKeyLookup): Promise<ByokLeg> {
	const provider = byokProviderOf(modelId)
	if (!provider) return { kind: 'credits' }
	const state = await lookup(provider)
	if (state.status !== 'ok') throw new ByokError(provider, state.status)
	if (!KNOWN_PROVIDERS.has(provider) && !state.baseUrl?.trim())
		throw new ByokError(provider, 'no-base-url')
	return {
		kind: 'byok',
		provider,
		apiKey: state.apiKey,
		...(state.gatewayToken ? { gatewayToken: state.gatewayToken } : {}),
		...(state.gatewayId ? { gatewayId: state.gatewayId } : {}),
		...(state.baseUrl ? { baseUrl: state.baseUrl } : {}),
	}
}

/**
 * Whether a BYOK leg is outside the providers AI Gateway routes by host, so `createAI` cannot take it over:
 * MiniMax, and any base URL of the org's own.
 */
export function isDirectByokLeg(leg: { provider: ByokProvider; baseUrl?: string | null }): boolean {
	return leg.provider === 'minimax' || Boolean(leg.baseUrl)
}

/**
 * The AI Gateway custom provider (`custom-<slug>`) a direct leg can still be sent through, or undefined when
 * it has none. Only MiniMax at its own endpoint, with the org's key: the gateway account names that one
 * provider in `AI_GATEWAY_MINIMAX_PROVIDER`. An org's own base URL has no provider on hare's gateway.
 */
export function gatewayCustomProviderOf(
	leg: Pick<OwnKeyLeg, 'provider' | 'apiKey' | 'baseUrl'>,
	env: { AI_GATEWAY_MINIMAX_PROVIDER?: string },
): string | undefined {
	if (leg.provider !== 'minimax' || leg.baseUrl?.trim() || leg.apiKey === null) return undefined
	const slug = env.AI_GATEWAY_MINIMAX_PROVIDER?.trim()
	if (!slug) return undefined
	return slug.startsWith('custom-') ? slug : `custom-${slug}`
}

/**
 * Whether the fallback model may answer for a failed chat model. A chat model on the org's own key never falls
 * back to one that bills hare credits; a fallback on the org's own key costs hare nothing, so it applies.
 */
export function byokFallbackApplies(legs: { primary?: unknown; fallback?: unknown }): boolean {
	return !legs.primary || Boolean(legs.fallback)
}

/** The vendor model id with the provider prefix stripped (`anthropic/claude-x` → `claude-x`). */
export function vendorModelId(modelId: string): string {
	const slash = modelId.indexOf('/')
	return slash >= 0 ? modelId.slice(slash + 1) : modelId
}

/**
 * The settings every vendor client of a leg shares: its key, its base URL and, for the org's own Cloudflare AI
 * Gateway, the gateway token. A leg with no provider key sends no credential of the vendor's: the clients insist
 * on a key, and AI Gateway would take a placeholder for the provider's own.
 */
const VENDOR_KEY_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key'] as const

export function vendorClientSettings(options: {
	leg: Pick<OwnKeyLeg, 'apiKey' | 'gatewayToken' | 'baseUrl'>
	/** Replaced in tests; production uses the global `fetch`. */
	fetch?: typeof fetch
}) {
	const { apiKey, gatewayToken } = options.leg
	const baseURL = options.leg.baseUrl?.trim()
	let customFetch: typeof fetch | undefined = options.fetch
	if (apiKey === null) {
		const send = options.fetch ?? ((input, init) => fetch(input, init))
		customFetch = (input, init) => {
			const headers = new Headers(init?.headers)
			for (const name of VENDOR_KEY_HEADERS) headers.delete(name)
			return send(input, { ...init, headers })
		}
	}
	return {
		apiKey: apiKey ?? 'held-by-the-gateway',
		...(baseURL && { baseURL }),
		headers: cloudflareGatewayHeaders({ baseUrl: baseURL, gatewayToken }),
		...(customFetch && { fetch: customFetch }),
	}
}

/**
 * Builds the vendor provider model for a BYOK leg. The apiKey lives only in this object for
 * the turn; it is never logged, stored, or returned to a client.
 */
export function buildVendorModel(options: {
	modelId: string
	leg: Omit<OwnKeyLeg, 'kind'>
	fetch?: typeof fetch
}): LanguageModelV4 {
	const { modelId, leg } = options
	const { provider, baseUrl } = leg
	const id = vendorModelId(modelId)
	const settings = vendorClientSettings(options)
	switch (byokApiStyle({ provider, baseUrl })) {
		case 'anthropic':
			return createAnthropic(settings)(id)
		case 'openai':
			return createOpenAI(settings)(id)
		case 'google':
			return createGoogleGenerativeAI(settings)(id)
		case 'openai-compatible':
			// MiniMax and every provider or gateway of the org's own: chat completions at its base URL. A Cloudflare
			// AI Gateway's unified endpoint reads the provider from the id (`anthropic/claude-x`).
			return createOpenAI({
				...(provider === 'minimax' && { baseURL: DEFAULT_MINIMAX_BASE_URL }),
				...settings,
			}).chat(id)
	}
}

/** The call settings that carry a BYOK leg's reasoning effort. */
export interface ByokReasoningSettings {
	reasoning?: Exclude<LanguageModelV4CallOptions['reasoning'], 'provider-default' | undefined>
	providerOptions?: { openai: { reasoningSummary: null } }
}

/**
 * The call settings for a BYOK leg's effective reasoning effort. `createAI` drops
 * `ModelOptions.reasoningEffort` for a vendor model object (it is a Workers AI setting), so the
 * effort rides the call as the AI SDK `reasoning` option and the vendor provider maps it to its
 * own request field (L1, L2). `provider-default` sends nothing.
 *
 * The OpenAI provider also asks for a detailed reasoning summary whenever an effort is set, which
 * OpenAI refuses for organizations it has not verified. A BYOK leg has no fallback, so that would
 * fail the turn; the summary is left off.
 */
export function byokReasoningSettings(options: {
	provider: ByokProvider
	effort: EffortSetting
}): ByokReasoningSettings {
	const { provider, effort } = options
	if (effort === PROVIDER_DEFAULT) return {}
	if (provider !== 'openai' || effort === 'none') return { reasoning: effort }
	return { reasoning: effort, providerOptions: { openai: { reasoningSummary: null } } }
}
