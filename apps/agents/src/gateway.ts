import type { LanguageModelV4StreamPart, SharedV4ProviderMetadata } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'

/** Scalar metadata accepted by Cloudflare AI Gateway (`cf-aig-metadata`). */
export type GatewayMetadata = Record<string, string | number | boolean>

/** Drops null/undefined values before sending `cf-aig-metadata`. */
export function compactGatewayMetadata(
	raw: Record<string, string | number | boolean | null | undefined>,
): GatewayMetadata {
	const out: GatewayMetadata = {}
	for (const k in raw) {
		if (!Object.hasOwn(raw, k)) continue
		const v = raw[k]
		if (v !== null && v !== undefined) out[k] = v
	}
	return out
}

/** Default per-request headers sent on every model call (no prompt/response payload logging). */
export const DEFAULT_GATEWAY_HEADERS: Record<string, string> = {
	'cf-aig-collect-log-payload': 'false',
}

/** Returns the trimmed AI Gateway id (preferring `overrideGatewayId`), or undefined when unset, blank, or `default`. */
export function resolveGatewayId(
	env: { AI_GATEWAY_ID?: string },
	overrideGatewayId?: string | null,
): string | undefined {
	const id = overrideGatewayId?.trim() || env.AI_GATEWAY_ID?.trim()
	if (!id || id.toLowerCase() === 'default') return undefined
	return id
}

/** Builds the `createAI` options object, omitting `gateway` when `AI_GATEWAY_ID` is unset. */
export function buildAIOptions(input: {
	binding: Ai
	env: { AI_GATEWAY_ID?: string }
	gatewayId?: string | null
	requestTimeoutMs: number
	metadata: Record<string, string | number | boolean | null | undefined>
	eventId?: string
	/** Pin upstream gateway retry attempts (e.g. `1` when Hare's fallback chain handles failover). */
	maxAttempts?: 1 | 2 | 3 | 4 | 5
}) {
	const gatewayId = resolveGatewayId(input.env, input.gatewayId)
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
 * Reports a BYOK leg's answer under hare's own model id. The gateway reports a vendor model by the vendor's
 * spelling (`claude-x`, not `anthropic/claude-x`) and a leg that skips the gateway reports none, so without
 * this a step could not be told from one on the credits leg beside it.
 */
export function answeredAsMiddleware(modelId: string): LanguageModelMiddleware {
	const stamp = (metadata: SharedV4ProviderMetadata | undefined): SharedV4ProviderMetadata => ({
		...metadata,
		cloudflare: { ...metadata?.cloudflare, model: modelId },
	})
	return {
		specificationVersion: 'v4',
		wrapGenerate: async ({ doGenerate }) => {
			const result = await doGenerate()
			return { ...result, providerMetadata: stamp(result.providerMetadata) }
		},
		wrapStream: async ({ doStream }) => {
			const result = await doStream()
			return {
				...result,
				stream: result.stream.pipeThrough(
					new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
						transform(part, controller) {
							controller.enqueue(
								part.type === 'finish'
									? { ...part, providerMetadata: stamp(part.providerMetadata) }
									: part,
							)
						},
					}),
				),
			}
		},
	}
}
