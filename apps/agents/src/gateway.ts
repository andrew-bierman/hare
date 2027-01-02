import type { LanguageModelV4StreamPart, SharedV4ProviderMetadata } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'
import { describeError } from './describe-error'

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

/** The origin the AI binding's own `fetch` answers on, as `agents/models/ai-sdk` calls it. */
const BINDING_ORIGIN = 'https://workers-binding.ai'

type GatewayRequestOptions = NonNullable<ReturnType<typeof buildAIOptions>['gateway']>

/** The `cf-aig-*` headers that carry a gateway request's options on a provider-native call. */
function gatewayRequestHeaders(gateway: GatewayRequestOptions): Record<string, string> {
	return {
		...DEFAULT_GATEWAY_HEADERS,
		'cf-aig-metadata': JSON.stringify(gateway.metadata),
		'cf-aig-request-timeout': String(gateway.requestTimeoutMs),
		...(gateway.eventId && { 'cf-aig-event-id': gateway.eventId }),
		...(gateway.retries && { 'cf-aig-max-attempts': String(gateway.retries.maxAttempts) }),
	}
}

/** Whether a failed answer is the gateway's own error (no such provider, not allowed) and not the provider's. */
function gatewayFailureOf(body: unknown): unknown {
	if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
	const record = body as { name?: unknown; success?: unknown; error?: unknown; errors?: unknown }
	if (record.name === 'AiGatewayError') return record
	const errors = record.error ?? record.errors
	return record.success === false && Array.isArray(errors) ? (errors[0] ?? record) : undefined
}

/**
 * A `fetch` that sends a vendor client's requests to an AI Gateway custom provider (`custom-<slug>`) through
 * the AI binding, so a provider the gateway has no native route for is still logged, limited and retried by
 * the named gateway. The request, the org's key included, is the vendor client's own; only its origin changes.
 *
 * When the gateway itself cannot take the request (the custom provider is missing or the binding throws), the
 * call goes to the provider directly, as it did before the gateway was in the path: a gateway misconfiguration
 * must not take an agent on its own key offline. The provider's own errors are returned as they are.
 */
export function customProviderFetch(options: {
	binding: Ai
	gateway: GatewayRequestOptions
	/** The gateway's name for the provider, `custom-<slug>`. */
	provider: string
	/** Told the gateway log id (`cf-aig-log-id`) of each answer, or undefined for one the gateway did not give. */
	onLogId?: (logId: string | undefined) => void
	/** Replaced in tests; production uses the global `fetch`. */
	direct?: typeof fetch
}): typeof fetch {
	const { gateway, provider, onLogId } = options
	// The binding answers provider-native gateway requests on its own `fetch`, which its type leaves out;
	// `createAI` sends vendor model objects the same way.
	const binding = options.binding as unknown as { fetch: typeof fetch }
	const sendDirect = options.direct ?? ((input, init) => fetch(input, init))
	const direct: typeof fetch = (input, init) => {
		onLogId?.(undefined)
		return sendDirect(input, init)
	}
	return async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : String(input))
		const endpoint = `${url.pathname.replace(/^\/+/, '')}${url.search}`
		const headers = new Headers(init?.headers)
		for (const [name, value] of Object.entries(gatewayRequestHeaders(gateway)))
			headers.set(name, value)
		let response: Response
		try {
			response = await binding.fetch(
				`${BINDING_ORIGIN}/ai-gateway/gateways/${encodeURIComponent(gateway.id)}/${provider}/${endpoint}`,
				{ ...init, headers },
			)
		} catch (error) {
			if (init?.signal?.aborted) throw error
			console.error(
				`AI Gateway could not reach ${provider}; calling the provider directly`,
				describeError(error),
			)
			return direct(input, init)
		}
		if (!response.ok) {
			const body: unknown = await response
				.clone()
				.json()
				.catch(() => null)
			const failure = gatewayFailureOf(body)
			if (failure !== undefined) {
				console.error(
					`AI Gateway refused ${provider} (${response.status}); calling the provider directly`,
					describeError(failure),
				)
				return direct(input, init)
			}
		}
		onLogId?.(response.headers.get('cf-aig-log-id') ?? undefined)
		return response
	}
}

/**
 * Reports a BYOK leg's answer under hare's own model id. The gateway reports a vendor model by the vendor's
 * spelling (`claude-x`, not `anthropic/claude-x`) and a leg that skips the gateway reports none, so without
 * this a step could not be told from one on the credits leg beside it. A leg sent through `customProviderFetch`
 * also reports its gateway log id here, since the vendor client never sees the gateway.
 */
export function answeredAsMiddleware(
	modelId: string,
	/** The gateway log id of the leg's last answer, for a leg whose client does not report one itself. */
	logId?: () => string | undefined,
): LanguageModelMiddleware {
	const stamp = (metadata: SharedV4ProviderMetadata | undefined): SharedV4ProviderMetadata => {
		const id = logId?.()
		return {
			...metadata,
			cloudflare: { ...(id && { logId: id }), ...metadata?.cloudflare, model: modelId },
		}
	}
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
