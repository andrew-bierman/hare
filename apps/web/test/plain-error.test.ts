import { describe, expect, it } from 'vitest'
import { DEFAULT_PLAIN_ERROR, plainError, stripErrorNoise } from '../src/lib/plain-error'

describe('plainError', () => {
	it('maps unavailable tool errors', () => {
		expect(
			plainError(
				"AI_NoSuchToolError: Model tried to call unavailable tool 'web_search'. Available tools: list, read.",
			),
		).toBe("I tried to use something I don't have. Try asking another way.")
		expect(plainError("Tool 'calendar' not found")).toBe(
			"I tried to use something I don't have. Try asking another way.",
		)
	})

	it('maps invalid tool input errors', () => {
		expect(plainError('AI_InvalidToolInputError: Invalid input for tool search')).toBe(
			"The details for that step didn't look right. Try asking again.",
		)
		expect(plainError('ZodError: schema validation failed')).toBe(
			"The details for that step didn't look right. Try asking again.",
		)
	})

	it('maps timeout, rate limit, and quota errors', () => {
		expect(plainError('Request timed out after 30000ms')).toBe('That took too long. Try again.')
		expect(plainError('429 Too Many Requests')).toBe(
			'Too many requests right now. Try again in a moment.',
		)
		expect(plainError('Insufficient credits to run this step')).toBe(
			'That ran out of allowance. Check your usage settings.',
		)
	})

	it('maps permission, network, and not-found errors', () => {
		expect(plainError('401 Unauthorized: invalid api key')).toBe(
			'That needs permission or a sign-in before it can run.',
		)
		expect(plainError('TypeError: fetch failed (ECONNREFUSED)')).toBe(
			"I couldn't connect. Try again in a moment.",
		)
		expect(plainError('ENOENT: no such file or directory')).toBe("I couldn't find what I needed.")
	})

	it('falls back to a calm default for unknown or empty errors', () => {
		expect(plainError(undefined)).toBe(DEFAULT_PLAIN_ERROR)
		expect(plainError('   ')).toBe(DEFAULT_PLAIN_ERROR)
		expect(plainError('Some bizarre internal failure 0xDEAD')).toBe(DEFAULT_PLAIN_ERROR)
	})
})

describe('stripErrorNoise', () => {
	it('strips class prefixes, JSON blobs, and stack traces', () => {
		const raw = [
			'AI_APICallError: failed {"code":500,"detail":"boom"}',
			'    at runTool (/app/src/tools.ts:42:9)',
			'    at async main (/app/src/index.ts:10:5)',
		].join('\n')
		expect(stripErrorNoise(raw)).toBe('failed')
		expect(stripErrorNoise('TypeError: Cannot read properties of undefined')).toBe(
			'Cannot read properties of undefined',
		)
	})
})
