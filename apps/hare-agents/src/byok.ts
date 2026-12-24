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
 * Billing credits, and a BYOK primary never falls through to a fallback leg either.
 */
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { modelProviderOf } from '@hare/definition'

/** Default OpenAI-compatible MiniMax API base URL when no custom `baseUrl` is configured. */
export const DEFAULT_MINIMAX_BASE_URL = 'https://api.minimax.io/v1'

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

/** What the store says about one org's key for a provider. Plaintext only on `ok`. */
export type ByokKeyState =
	| { status: 'ok'; apiKey: string; gatewayId?: string | null; baseUrl?: string | null }
	| { status: 'missing' }
	| { status: 'revoked' }
	| { status: 'invalid'; detail?: string }

/** Resolves one org's key for a provider (decrypting in memory; never persisted back). */
export type ByokKeyLookup = (provider: ByokProvider) => Promise<ByokKeyState>

/** A BYOK leg whose key could not be used. The turn fails instead of billing credits. */
export class ByokError extends Error {
	override name = 'ByokError'
	readonly provider: ByokProvider
	readonly status: Exclude<ByokKeyState['status'], 'ok'>
	constructor(provider: ByokProvider, status: Exclude<ByokKeyState['status'], 'ok'>) {
		super(byokMessage(provider, status))
		this.provider = provider
		this.status = status
	}
}

function byokMessage(
	provider: ByokProvider,
	status: Exclude<ByokKeyState['status'], 'ok'>,
): string {
	const label =
		provider === 'minimax'
			? 'MiniMax'
			: provider.length > 0
				? provider[0].toUpperCase() + provider.slice(1)
				: 'Provider'
	switch (status) {
		case 'missing':
			return `No ${label} API key is set for this organization. Add one in Settings, or switch to a Workers AI model.`
		case 'revoked':
			return `The ${label} API key for this organization was revoked. Add a new key in Settings, or switch to a Workers AI model.`
		case 'invalid':
			return `The ${label} API key for this organization was rejected by the provider. Update it in Settings, or switch to a Workers AI model.`
	}
}

/** A resolved leg: credits (no key needed) or a BYOK leg carrying its plaintext key. */
export type ByokLeg =
	| { kind: 'credits' }
	| {
			kind: 'byok'
			provider: ByokProvider
			apiKey: string
			gatewayId?: string | null
			baseUrl?: string | null
	  }

/**
 * Resolves one model leg. Non-BYOK models are credits. A BYOK model fails closed: any state
 * other than `ok` throws a `ByokError`, so callers never build a credits leg by accident.
 */
export async function resolveByokLeg(modelId: string, lookup: ByokKeyLookup): Promise<ByokLeg> {
	const provider = byokProviderOf(modelId)
	if (!provider) return { kind: 'credits' }
	const state = await lookup(provider)
	if (state.status !== 'ok') throw new ByokError(provider, state.status)
	return {
		kind: 'byok',
		provider,
		apiKey: state.apiKey,
		...(state.gatewayId ? { gatewayId: state.gatewayId } : {}),
		...(state.baseUrl ? { baseUrl: state.baseUrl } : {}),
	}
}

/** The vendor model id with the provider prefix stripped (`anthropic/claude-x` → `claude-x`). */
export function vendorModelId(modelId: string): string {
	const slash = modelId.indexOf('/')
	return slash >= 0 ? modelId.slice(slash + 1) : modelId
}

/**
 * Builds the vendor provider model for a BYOK leg. The apiKey lives only in this object for
 * the turn; it is never logged, stored, or returned to a client.
 */
export function buildVendorModel(
	provider: ByokProvider,
	modelId: string,
	apiKey: string,
	baseUrl?: string | null,
): LanguageModelV4 {
	const id = vendorModelId(modelId)
	const customBaseUrl = baseUrl?.trim() || undefined
	switch (provider) {
		case 'anthropic':
			return createAnthropic({ apiKey, ...(customBaseUrl && { baseURL: customBaseUrl }) })(id)
		case 'openai':
			return createOpenAI({ apiKey, ...(customBaseUrl && { baseURL: customBaseUrl }) })(id)
		case 'google':
			return createGoogleGenerativeAI({
				apiKey,
				...(customBaseUrl && { baseURL: customBaseUrl }),
			})(id)
		case 'minimax':
			return createOpenAI({
				apiKey,
				baseURL: customBaseUrl ?? DEFAULT_MINIMAX_BASE_URL,
			}).chat(id)
		default:
			// Custom providers default to OpenAI-compatible chat completions, or Anthropic when
			// the custom base URL targets an Anthropic-compatible path.
			if (customBaseUrl && /\/anthropic(?:\/|$)/i.test(customBaseUrl)) {
				return createAnthropic({ apiKey, baseURL: customBaseUrl })(id)
			}
			return createOpenAI({
				apiKey,
				...(customBaseUrl && { baseURL: customBaseUrl }),
			}).chat(id)
	}
}
