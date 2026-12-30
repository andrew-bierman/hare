import { describe, expect, it, vi } from 'vitest'
import { AgentUnavailableError, SpendRefusedError } from '../src/hare-chat-errors'
import {
	type FallbackModel,
	formatModelChatError,
	providerOptionsForLeg,
	withReasoningFallback,
} from '../src/hare-chat-model-helpers'

function makeStream(parts: unknown[]): ReadableStream<unknown> {
	return new ReadableStream({
		start(controller) {
			for (const part of parts) controller.enqueue(part)
			controller.close()
		},
	})
}

async function readAllParts(stream: ReadableStream<unknown>): Promise<unknown[]> {
	const reader = stream.getReader()
	const out: unknown[] = []
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		out.push(value)
	}
	return out
}

describe('providerOptionsForLeg', () => {
	it('returns only matching vendor options and omits null/empty fields', () => {
		const opts = {
			anthropic: { thinkingBudgetTokens: 4096 },
			openai: { parallelToolCalls: true, textVerbosity: null },
			google: { thinkingBudget: null },
		}
		expect(providerOptionsForLeg('anthropic/claude-sonnet-4-5', opts)).toEqual({
			anthropic: { thinkingBudgetTokens: 4096 },
		})
		expect(providerOptionsForLeg('openai/gpt-4o', opts)).toEqual({
			openai: { parallelToolCalls: true },
		})
		expect(providerOptionsForLeg('google/gemini-2.5-pro', opts)).toBeUndefined()
		expect(providerOptionsForLeg('@cf/meta/llama-3.3', opts)).toBeUndefined()
		expect(providerOptionsForLeg('openai/gpt-4o', undefined)).toBeUndefined()
	})
})

describe('withReasoningFallback', () => {
	function makeModel(overrides: Partial<FallbackModel>): FallbackModel {
		return {
			specificationVersion: 'v2',
			provider: 'test',
			modelId: 'primary',
			supportedUrls: {},
			doGenerate: vi.fn(),
			doStream: vi.fn(),
			...overrides,
		} as unknown as FallbackModel
	}

	it('falls back in doGenerate on provider failure, but rethrows AbortError', async () => {
		const fallbackGen = vi.fn().mockResolvedValue({ text: 'from-fallback' })
		const primary = makeModel({
			doGenerate: vi.fn().mockRejectedValueOnce(new Error('upstream 502')),
		})
		const fallback = makeModel({ doGenerate: fallbackGen })
		const wrapped = withReasoningFallback(primary, fallback)

		await expect(wrapped.doGenerate({} as never)).resolves.toEqual({ text: 'from-fallback' })
		expect(fallbackGen).toHaveBeenCalledTimes(1)

		const abortErr = new DOMException('Aborted', 'AbortError')
		const abortPrimary = makeModel({
			doGenerate: vi.fn().mockRejectedValueOnce(abortErr),
		})
		const abortWrapped = withReasoningFallback(abortPrimary, fallback)
		await expect(abortWrapped.doGenerate({} as never)).rejects.toThrow('Aborted')
		expect(fallbackGen).toHaveBeenCalledTimes(1)
	})

	it('falls back in doStream when primary errors after reasoning-delta before committing', async () => {
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([
					{ type: 'stream-start' },
					{ type: 'reasoning-delta', delta: 'thinking...' },
					{ type: 'error', error: new Error('stream failed') },
				]),
			}),
		})
		const fallback = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([{ type: 'text-delta', delta: 'recovered' }]),
			}),
		})
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'stream-start' },
			{ type: 'reasoning-delta', delta: 'thinking...' },
			{ type: 'text-delta', delta: 'recovered' },
		])
	})

	it('falls back in doStream when primary ends with unified error finishReason', async () => {
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([
					{ type: 'reasoning-start' },
					{ type: 'finish', finishReason: { unified: 'error' } },
				]),
			}),
		})
		const fallback = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([{ type: 'text-delta', delta: 'ok' }]),
			}),
		})
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'reasoning-start' },
			{ type: 'text-delta', delta: 'ok' },
		])
	})

	it('commits on text-delta and replays buffered preamble without calling fallback', async () => {
		const fallbackStream = vi.fn()
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([
					{ type: 'stream-start' },
					{ type: 'reasoning-delta', delta: 'hmm' },
					{ type: 'text-delta', delta: 'hello ' },
					{ type: 'text-delta', delta: 'world' },
				]),
			}),
		})
		const fallback = makeModel({ doStream: fallbackStream })
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'stream-start' },
			{ type: 'reasoning-delta', delta: 'hmm' },
			{ type: 'text-delta', delta: 'hello ' },
			{ type: 'text-delta', delta: 'world' },
		])
		expect(fallbackStream).not.toHaveBeenCalled()
	})

	it('emits each held text-start exactly once', async () => {
		const reply = [
			{ type: 'stream-start' },
			{ type: 'text-start', id: 't1' },
			{ type: 'text-delta', id: 't1', delta: 'hello' },
			{ type: 'text-end', id: 't1' },
		]
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({ stream: makeStream(reply) }),
		})
		const wrapped = withReasoningFallback(primary, makeModel({ doStream: vi.fn() }))
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual(reply)
	})

	it('returns a live stream as soon as reasoning arrives even before text or close', async () => {
		let closePrimary!: () => void
		let pushPrimary!: (part: unknown) => void
		const primaryStream = new ReadableStream({
			start(controller) {
				pushPrimary = (part) => controller.enqueue(part)
				closePrimary = () => controller.close()
				controller.enqueue({ type: 'stream-start' })
				controller.enqueue({ type: 'reasoning-start', id: 'r1' })
				controller.enqueue({ type: 'reasoning-delta', id: 'r1', delta: 'thinking' })
			},
		})
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({ stream: primaryStream }),
		})
		const fallbackStream = vi.fn()
		const fallback = makeModel({ doStream: fallbackStream })
		const wrapped = withReasoningFallback(primary, fallback)

		// Must resolve before the primary stream produces text or closes.
		const res = await wrapped.doStream({} as never)
		const reader = res.stream.getReader()
		expect(await reader.read()).toEqual({ done: false, value: { type: 'stream-start' } })
		expect(await reader.read()).toEqual({
			done: false,
			value: { type: 'reasoning-start', id: 'r1' },
		})
		expect(await reader.read()).toEqual({
			done: false,
			value: { type: 'reasoning-delta', id: 'r1', delta: 'thinking' },
		})

		pushPrimary({ type: 'reasoning-end', id: 'r1' })
		pushPrimary({ type: 'text-delta', delta: 'done' })
		closePrimary()
		expect(await reader.read()).toEqual({
			done: false,
			value: { type: 'reasoning-end', id: 'r1' },
		})
		expect(await reader.read()).toEqual({
			done: false,
			value: { type: 'text-delta', delta: 'done' },
		})
		expect(await reader.read()).toEqual({ done: true, value: undefined })
		expect(fallbackStream).not.toHaveBeenCalled()
	})

	it('fails over after live reasoning on error part, emits reasoning-end, skips duplicate stream-start, and drops held text-start', async () => {
		let primaryCancelled = false
		const primaryStream = new ReadableStream({
			start(controller) {
				controller.enqueue({ type: 'stream-start' })
				controller.enqueue({ type: 'reasoning-start', id: 'r1' })
				controller.enqueue({ type: 'reasoning-delta', id: 'r1', delta: 'hmm' })
				controller.enqueue({ type: 'text-start', id: 't1' })
				controller.enqueue({ type: 'error', error: new Error('boom') })
			},
			cancel() {
				primaryCancelled = true
			},
		})
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({ stream: primaryStream }),
		})
		const fallbackStream = vi.fn().mockResolvedValue({
			stream: makeStream([{ type: 'stream-start' }, { type: 'text-delta', delta: 'recovered' }]),
		})
		const fallback = makeModel({ doStream: fallbackStream })
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'stream-start' },
			{ type: 'reasoning-start', id: 'r1' },
			{ type: 'reasoning-delta', id: 'r1', delta: 'hmm' },
			{ type: 'reasoning-end', id: 'r1' },
			{ type: 'text-delta', delta: 'recovered' },
		])
		expect(primaryCancelled).toBe(true)
		expect(fallbackStream).toHaveBeenCalledTimes(1)
	})

	it('fails over after live reasoning on thrown read and emits reasoning-end', async () => {
		let step = 0
		const primaryStream = new ReadableStream({
			pull(controller) {
				if (step === 0) {
					step++
					controller.enqueue({ type: 'reasoning-start', id: 'r1' })
					controller.enqueue({ type: 'text-start', id: 't1' })
					return
				}
				controller.error(new Error('network reset'))
			},
		})
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({ stream: primaryStream }),
		})
		const fallbackStream = vi.fn().mockResolvedValue({
			stream: makeStream([{ type: 'stream-start' }, { type: 'text-delta', delta: 'after-throw' }]),
		})
		const fallback = makeModel({ doStream: fallbackStream })
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'reasoning-start', id: 'r1' },
			{ type: 'reasoning-end', id: 'r1' },
			{ type: 'stream-start' },
			{ type: 'text-delta', delta: 'after-throw' },
		])
		expect(fallbackStream).toHaveBeenCalledTimes(1)
	})

	it('fails over after live reasoning on error finish and emits reasoning-end', async () => {
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([
					{ type: 'reasoning-start', id: 'r1' },
					{ type: 'reasoning-delta', id: 'r1', delta: 'hmm' },
					{ type: 'finish', finishReason: { unified: 'error' } },
				]),
			}),
		})
		const fallback = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([{ type: 'text-delta', delta: 'after-finish-error' }]),
			}),
		})
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		expect(await readAllParts(res.stream)).toEqual([
			{ type: 'reasoning-start', id: 'r1' },
			{ type: 'reasoning-delta', id: 'r1', delta: 'hmm' },
			{ type: 'reasoning-end', id: 'r1' },
			{ type: 'text-delta', delta: 'after-finish-error' },
		])
	})

	it('propagates abort after live reasoning without calling fallback', async () => {
		const ac = new AbortController()
		let step = 0
		const primaryStream = new ReadableStream({
			pull(controller) {
				if (step === 0) {
					step++
					controller.enqueue({ type: 'reasoning-start', id: 'r1' })
					return
				}
				ac.abort(new DOMException('Stopped', 'AbortError'))
				controller.error(new DOMException('Stopped', 'AbortError'))
			},
		})
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({ stream: primaryStream }),
		})
		const fallbackStream = vi.fn()
		const fallback = makeModel({ doStream: fallbackStream })
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({ abortSignal: ac.signal } as never)
		await expect(readAllParts(res.stream)).rejects.toThrow('Stopped')
		expect(fallbackStream).not.toHaveBeenCalled()
	})

	it('cancels fallback reader when consumer cancels while fallback.doStream is pending', async () => {
		let resolveFallback!: (value: { stream: ReadableStream<unknown> }) => void
		let markFallbackStarted!: () => void
		const fallbackStarted = new Promise<void>((resolve) => {
			markFallbackStarted = resolve
		})
		let fallbackCancelled = false
		const fallbackStream = new ReadableStream({
			start(controller) {
				controller.enqueue({ type: 'text-delta', delta: 'never-read' })
			},
			cancel() {
				fallbackCancelled = true
			},
		})
		const primary = makeModel({
			doStream: vi.fn().mockResolvedValue({
				stream: makeStream([
					{ type: 'reasoning-start', id: 'r1' },
					{ type: 'error', error: new Error('boom') },
				]),
			}),
		})
		const fallback = makeModel({
			doStream: vi.fn().mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveFallback = resolve
						markFallbackStarted()
					}),
			),
		})
		const wrapped = withReasoningFallback(primary, fallback)
		const res = await wrapped.doStream({} as never)
		const reader = res.stream.getReader()
		expect(await reader.read()).toEqual({
			done: false,
			value: { type: 'reasoning-start', id: 'r1' },
		})
		// Trigger pull -> error -> pending fallback.doStream
		const pendingRead = reader.read()
		await fallbackStarted
		await reader.cancel('user-cancelled')
		resolveFallback({ stream: fallbackStream })
		await pendingRead
		await vi.waitFor(() => expect(fallbackCancelled).toBe(true))
	})
})

describe('formatModelChatError', () => {
	it('preserves SpendRefusedError, AgentUnavailableError, and non-matching errors', () => {
		const spend = new SpendRefusedError({ code: 'no_balance', message: 'Out of credits' })
		const unavailable = new AgentUnavailableError('Paused', 'FORBIDDEN')
		const plain = new Error('Validation failed')

		expect(formatModelChatError(spend)).toBe(spend)
		expect(formatModelChatError(unavailable)).toBe(unavailable)
		expect(formatModelChatError(plain)).toBe(plain)
		expect(formatModelChatError(null)).toBeNull()
	})

	it('formats timeout, rate-limit, and upstream gateway errors without double wrapping', () => {
		const timeout = formatModelChatError(new Error('504 Gateway Timeout')) as Error
		expect(timeout.message).toContain('The model timed out before answering')
		expect(formatModelChatError(timeout)).toBe(timeout)

		const rateLimit = formatModelChatError(new Error('429 Too Many Requests')) as Error
		expect(rateLimit.message).toContain('The model provider rate-limited this request')
		expect(formatModelChatError(rateLimit)).toBe(rateLimit)

		const upstream = formatModelChatError(new Error('502 Bad Gateway')) as Error
		expect(upstream.message).toContain('The model provider returned an error')
		expect(formatModelChatError(upstream)).toBe(upstream)
	})
})
