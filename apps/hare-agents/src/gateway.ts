import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModel } from 'ai'

/** Scalar metadata accepted by Cloudflare AI Gateway (`cf-aig-metadata`). */
export type GatewayMetadata = Record<string, string | number | boolean>

/** Drops null/undefined values before sending `cf-aig-metadata`. */
export function compactGatewayMetadata(
	raw: Record<string, string | number | boolean | null | undefined>,
): GatewayMetadata {
	const out: GatewayMetadata = {}
	for (const [k, v] of Object.entries(raw)) {
		if (v !== null && v !== undefined) out[k] = v
	}
	return out
}

/** Default per-request headers sent on every model call (no prompt/response payload logging). */
export const DEFAULT_GATEWAY_HEADERS: Record<string, string> = {
	'cf-aig-collect-log-payload': 'false',
}

/** Returns the trimmed AI Gateway id, or undefined when unset, blank, or the catch-all `default`. */
export function resolveGatewayId(env: { AI_GATEWAY_ID?: string }): string | undefined {
	const id = env.AI_GATEWAY_ID?.trim()
	if (!id || id.toLowerCase() === 'default') return undefined
	return id
}

/** Builds the `createAI` options object, omitting `gateway` when `AI_GATEWAY_ID` is unset. */
export function buildAIOptions(input: {
	binding: Ai
	env: { AI_GATEWAY_ID?: string }
	requestTimeoutMs: number
	metadata: Record<string, string | number | boolean | null | undefined>
	eventId?: string
	/** Pin upstream gateway retry attempts (e.g. `1` when Hare's fallback chain handles failover). */
	maxAttempts?: 1 | 2 | 3 | 4 | 5
}) {
	const gatewayId = resolveGatewayId(input.env)
	return {
		binding: input.binding,
		...(gatewayId && {
			gateway: {
				id: gatewayId,
				requestTimeoutMs: input.requestTimeoutMs,
				metadata: compactGatewayMetadata(input.metadata),
				...(input.eventId && { eventId: input.eventId }),
				...(input.maxAttempts !== undefined && { retries: { maxAttempts: input.maxAttempts } }),
			},
		}),
	}
}

/**
 * Builds a provider-native model for an org's own key. `vendorKey: 'request'` forwards the
 * key on the provider-native path (the gateway does not substitute a stored key), and
 * `gateway.zdr` sends `cf-aig-zdr` so the gateway does not retain prompts or responses.
 * The key is passed only to the provider factory; it never appears in logs or the ledger.
 */
export function byokModel(input: {
	provider: 'anthropic' | 'openai' | 'google'
	modelId: string
	apiKey: string
	zdr: boolean
}): { model: LanguageModel; options: { vendorKey: 'request'; gateway: { zdr: boolean } } } {
	const { provider, modelId, apiKey, zdr } = input
	let model: LanguageModel
	switch (provider) {
		case 'anthropic':
			model = createAnthropic({ apiKey }).languageModel(modelId as never)
			break
		case 'openai':
			model = createOpenAI({ apiKey }).languageModel(modelId as never)
			break
		case 'google':
			model = createGoogleGenerativeAI({ apiKey }).languageModel(modelId as never)
			break
	}
	return { model, options: { vendorKey: 'request', gateway: { zdr } } }
}
