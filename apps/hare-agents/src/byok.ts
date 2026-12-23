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

/** Providers that take a customer key. Workers AI (`@cf/*`) and other authors never do. */
export type ByokProvider = 'anthropic' | 'openai' | 'google'

/** The provider a model id takes a BYOK key for, or null for Workers AI / other models. */
export function byokProviderOf(modelId: string): ByokProvider | null {
	const provider = modelProviderOf(modelId)
	return provider === 'anthropic' || provider === 'openai' || provider === 'google'
		? provider
		: null
}

/** What the store says about one org's key for a provider. Plaintext only on `ok`. */
export type ByokKeyState =
	| { status: 'ok'; apiKey: string }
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

function byokMessage(provider: ByokProvider, status: Exclude<ByokKeyState['status'], 'ok'>): string {
	const label = provider[0].toUpperCase() + provider.slice(1)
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
	| { kind: 'byok'; provider: ByokProvider; apiKey: string }

/**
 * Resolves one model leg. Non-BYOK models are credits. A BYOK model fails closed: any state
 * other than `ok` throws a `ByokError`, so callers never build a credits leg by accident.
 */
export async function resolveByokLeg(
	modelId: string,
	lookup: ByokKeyLookup,
): Promise<ByokLeg> {
	const provider = byokProviderOf(modelId)
	if (!provider) return { kind: 'credits' }
	const state = await lookup(provider)
	if (state.status !== 'ok') throw new ByokError(provider, state.status)
	return { kind: 'byok', provider, apiKey: state.apiKey }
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
): LanguageModelV4 {
	const id = vendorModelId(modelId)
	switch (provider) {
		case 'anthropic':
			return createAnthropic({ apiKey })(id)
		case 'openai':
			return createOpenAI({ apiKey })(id)
		case 'google':
			return createGoogleGenerativeAI({ apiKey })(id)
	}
}
