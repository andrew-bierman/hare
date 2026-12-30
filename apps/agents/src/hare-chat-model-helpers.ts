import {
	type EffortSetting,
	type ModelProviderOptions,
	type ModelSampling,
	modelProviderOf,
	PROVIDER_DEFAULT,
} from '@hare/definition'
import type { wrapLanguageModel } from 'ai'
import type { OwnKeyLeg } from './byok'
import type { GatewayMetadata } from './gateway'
import { AgentUnavailableError, SpendRefusedError } from './hare-chat-errors'

/**
 * The `reasoningEffort` option a credits leg is created with: null turns reasoning off, and undefined
 * omits the option so the provider uses its own default.
 */
export function creditsReasoningEffort(effort: EffortSetting): EffortSetting | null | undefined {
	if (effort === PROVIDER_DEFAULT) return undefined
	return effort === 'none' ? null : effort
}

/** One model call's routing: the model, its fallback, the effort each is sent, and the gateway metadata. */
export interface ModelSpec {
	id: string
	fallbackId?: string
	efforts: Record<string, EffortSetting>
	contextWindows?: Record<string, number | null>
	sampling?: ModelSampling
	providerOptions?: ModelProviderOptions
	requestTimeoutMs: number
	metadata: GatewayMetadata
	eventId?: string
	maxAttempts?: 1 | 2 | 3 | 4 | 5
	sessionAffinity?: string
	/** BYOK leg for the primary model, resolved fail-closed before the turn. */
	byok?: OwnKeyLeg
	/** BYOK leg for the fallback model, resolved fail-closed before the turn. */
	fallbackByok?: OwnKeyLeg
}

/**
 * Vendor-matched `providerOptions` for one model leg. Only the options belonging to the leg's provider
 * family are sent, null fields are omitted, and any `cloudflare` key is stripped so definitions cannot
 * change gateway routing or metadata.
 */
export function providerOptionsForLeg(
	modelId: string,
	providerOptions: ModelProviderOptions | undefined,
): Record<string, Record<string, string | number | boolean>> | undefined {
	if (!providerOptions) return undefined
	const provider = modelProviderOf(modelId)
	if (provider === 'anthropic') {
		const thinkingBudgetTokens = providerOptions.anthropic?.thinkingBudgetTokens
		return thinkingBudgetTokens !== null && thinkingBudgetTokens !== undefined
			? { anthropic: { thinkingBudgetTokens } }
			: undefined
	}
	if (provider === 'openai') {
		const openai: Record<string, string | number | boolean> = {}
		const parallelToolCalls = providerOptions.openai?.parallelToolCalls
		if (parallelToolCalls !== null && parallelToolCalls !== undefined) {
			openai.parallelToolCalls = parallelToolCalls
		}
		const textVerbosity = providerOptions.openai?.textVerbosity
		if (textVerbosity !== null && textVerbosity !== undefined) {
			openai.textVerbosity = textVerbosity
		}
		return Object.keys(openai).length > 0 ? { openai } : undefined
	}
	if (provider === 'google') {
		const thinkingBudget = providerOptions.google?.thinkingBudget
		return thinkingBudget !== null && thinkingBudget !== undefined
			? { google: { thinkingBudget } }
			: undefined
	}
	return undefined
}

export type FallbackModel = ReturnType<typeof wrapLanguageModel>

const STREAM_PREAMBLE_PARTS = new Set([
	'stream-start',
	'response-metadata',
	'text-start',
	'reasoning-start',
	'reasoning-delta',
	'reasoning-end',
	'raw',
])

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === 'AbortError'
}

type StreamResult = Awaited<ReturnType<FallbackModel['doStream']>>
type StreamPart = StreamResult['stream'] extends ReadableStream<infer Part> ? Part : never

function isStreamFailure(part: StreamPart): boolean {
	if (part.type === 'error') return true
	if (part.type !== 'finish') return false
	const reason = part.finishReason
	return (typeof reason === 'string' ? reason : reason.unified) === 'error'
}

/**
 * Wraps a primary and fallback language model so that a primary stream failing or timing out before
 * any `text-delta`, `tool-input-start`, `tool-call`, or non-error `finish` still falls back cleanly
 * instead of committing on thinking tokens alone. Reasoning is streamed live: on failover its open
 * blocks are closed and the fallback's reply follows.
 */
export function withReasoningFallback(
	primary: FallbackModel,
	fallback: FallbackModel,
): FallbackModel {
	return {
		specificationVersion: primary.specificationVersion,
		provider: primary.provider,
		modelId: primary.modelId,
		supportedUrls: primary.supportedUrls,
		doGenerate(options) {
			return Promise.resolve(primary.doGenerate(options)).catch((error) => {
				if (isAbortError(error) || options.abortSignal?.aborted) throw error
				return fallback.doGenerate(options)
			})
		},
		async doStream(options) {
			let result: StreamResult
			try {
				result = await primary.doStream(options)
			} catch (error) {
				if (isAbortError(error) || options.abortSignal?.aborted) throw error
				return await fallback.doStream(options)
			}
			let reader = result.stream.getReader()
			let cancelled = false
			let committed = false
			let started = false
			const openReasoning = new Set<string>()

			/** Yields the primary's parts, and returns true if it failed before committing. */
			async function* primaryParts(): AsyncGenerator<StreamPart, boolean> {
				// Held back until the reply commits, so a failover leaves no empty text block.
				const textStarts: StreamPart[] = []
				try {
					for (;;) {
						const { done, value } = await reader.read()
						if (done) {
							yield* textStarts.splice(0)
							return false
						}
						if (!committed) {
							if (isStreamFailure(value)) return true
							if (value.type === 'text-start') {
								textStarts.push(value)
								continue
							}
							if (value.type === 'stream-start') started = true
							if (
								(value.type === 'reasoning-start' || value.type === 'reasoning-delta') &&
								typeof value.id === 'string'
							) {
								openReasoning.add(value.id)
							}
							if (value.type === 'reasoning-end' && typeof value.id === 'string') {
								openReasoning.delete(value.id)
							}
							if (!STREAM_PREAMBLE_PARTS.has(value.type)) {
								committed = true
								yield* textStarts.splice(0)
							}
						}
						yield value
					}
				} catch (error) {
					if (committed || isAbortError(error) || options.abortSignal?.aborted) throw error
					return true
				}
			}

			const parts = primaryParts()
			const buffered: StreamPart[] = []
			// Nothing is visible before the first reasoning part, so a failure until then returns the fallback.
			for (;;) {
				const next = await parts.next()
				if (next.done) {
					if (!next.value) break
					await reader.cancel().catch(() => void 0)
					options.abortSignal?.throwIfAborted()
					return await fallback.doStream(options)
				}
				buffered.push(next.value)
				if (
					committed ||
					next.value.type === 'reasoning-start' ||
					next.value.type === 'reasoning-delta'
				) {
					break
				}
			}

			let cancelReason: unknown
			async function* reply(): AsyncGenerator<StreamPart, void> {
				yield* buffered
				if (!(yield* parts)) return
				await reader.cancel().catch(() => void 0)
				options.abortSignal?.throwIfAborted()
				if (cancelled) return
				for (const id of openReasoning) yield { type: 'reasoning-end', id }
				const next = await fallback.doStream(options)
				reader = next.stream.getReader()
				if (cancelled) return await reader.cancel(cancelReason)
				for (;;) {
					const { done, value } = await reader.read()
					if (done) return
					if (value.type !== 'stream-start' || !started) yield value
				}
			}

			const output = reply()
			return {
				...result,
				stream: new ReadableStream<StreamPart>({
					async pull(controller) {
						const { done, value } = await output.next()
						if (cancelled) return
						if (done) controller.close()
						else controller.enqueue(value)
					},
					cancel(reason) {
						cancelled = true
						cancelReason = reason
						return reader.cancel(reason)
					},
				}),
			}
		},
	}
}

const TIMEOUT_ERROR_RE = /cf-aig-request-timeout|\b408\b|\b504\b|timed?\s*out|gateway timeout/i
const RATE_LIMIT_ERROR_RE = /\b429\b|rate.?limit|too many requests/i
const UPSTREAM_ERROR_RE =
	/\b50[023]\b|bad gateway|service unavailable|ai gateway|upstream|provider.?error/i

/** Formats timeout, rate-limit, and upstream gateway errors clearly while preserving other errors. */
export function formatModelChatError(error: unknown): unknown {
	if (error instanceof SpendRefusedError || error instanceof AgentUnavailableError) return error
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
	if (!message) return error
	if (TIMEOUT_ERROR_RE.test(message)) {
		return message.startsWith('The model timed out')
			? error
			: new Error(
					`The model timed out before answering (${message}). Try again or increase the request timeout.`,
				)
	}
	if (RATE_LIMIT_ERROR_RE.test(message)) {
		return message.startsWith('The model provider rate-limited')
			? error
			: new Error(
					`The model provider rate-limited this request (${message}). Try again in a moment.`,
				)
	}
	if (UPSTREAM_ERROR_RE.test(message)) {
		return message.startsWith('The model provider returned an error')
			? error
			: new Error(`The model provider returned an error (${message}). Try again in a moment.`)
	}
	return error
}
