import { describe, expect, it } from 'vitest'
import { REDACTED } from '../src/redact'
import { capToolResult, redactToolResult } from '../src/tool-result'

describe('capToolResult', () => {
	it('leaves results within the limit untouched', () => {
		expect(capToolResult('short text', 100)).toBe('short text')
		expect(capToolResult({ ok: true, count: 3 }, 100)).toEqual({ ok: true, count: 3 })
	})

	it('truncates long strings with a marker', () => {
		const input = 'a'.repeat(500)
		const output = capToolResult(input, 120) as string
		expect(typeof output).toBe('string')
		expect(output.length).toBeLessThanOrEqual(120)
		expect(output).toContain('[truncated 500 chars]')
	})

	it('caps structured objects and arrays below maxChars', () => {
		const obj = { items: Array.from({ length: 50 }, (_, i) => `item-${i}-${'x'.repeat(20)}`) }
		const output = capToolResult(obj, 200)
		expect(JSON.stringify(output).length).toBeLessThanOrEqual(200)
	})
})

describe('redactToolResult', () => {
	it('scrubs secrets in strings, arrays, and nested objects', () => {
		const token = 'sk-proj-1234567890abcdef1234567890'
		const gh = 'ghp_1234567890abcdefghij1234567890'
		const input = {
			text: `Authorization: Bearer supersecret123 and ${token}`,
			list: ['safe', `token=${gh}`],
			count: 42,
			ok: true,
			empty: null,
		}
		expect(redactToolResult(input)).toEqual({
			text: `Authorization: Bearer ${REDACTED} and ${REDACTED}`,
			list: ['safe', `token=${REDACTED}`],
			count: 42,
			ok: true,
			empty: null,
		})
	})

	it('scrubs caller-supplied literal secrets', () => {
		expect(redactToolResult({ body: 'key=my-secret-value' }, ['my-secret-value'])).toEqual({
			body: `key=${REDACTED}`,
		})
	})

	it('preserves non-plain objects while redacting their contents', () => {
		const token = 'sk-proj-1234567890abcdef1234567890'
		const date = new Date('2026-01-01T00:00:00.000Z')
		const bytes = new Uint8Array([1, 2, 3])
		const err = new Error(`Failed with ${token}`)
		const map = new Map([['auth', `Bearer secret-token-123`]])
		const set = new Set([`key=${token}`, 'safe'])

		const result = redactToolResult({ date, bytes, err, map, set }) as {
			date: Date
			bytes: Uint8Array
			err: Error
			map: Map<string, string>
			set: Set<string>
		}

		expect(result.date).toBe(date)
		expect(result.bytes).toBe(bytes)
		expect(result.err).toBeInstanceOf(Error)
		expect(result.err.message).toBe(`Failed with ${REDACTED}`)
		expect(result.map).toBeInstanceOf(Map)
		expect(result.map.get('auth')).toBe(`Bearer ${REDACTED}`)
		expect(result.set).toBeInstanceOf(Set)
		expect(result.set.has(`key=${REDACTED}`)).toBe(true)
		expect(result.set.has('safe')).toBe(true)
	})
})
