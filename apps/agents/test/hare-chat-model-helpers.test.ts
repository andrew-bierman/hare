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
		expect(providerOptionsForLeg('@cf/anthropic/claude-sonnet-4-5', opts)).toEqual({
			anthropic: { thinkingBudgetTokens: 4096 },
		})
		expect(providerOptionsForLeg('openai/gpt-4o', opts)).toEqual({
			openai: { parallelToolCalls: true },
		})
		expect(providerOptionsForLeg('google/gemini-2.5-pro', opts)).toBeUndefined()
		expect(providerOptionsForLeg('workers-ai/llama-3.3', opts)).toBeUndefined()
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
		expect(await readAllParts(res.stream)).toEqual([{ type: 'text-delta', delta: 'recovered' }])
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
		expect(await readAllParts(res.stream)).toEqual([{ type: 'text-delta', delta: 'ok' }])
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
