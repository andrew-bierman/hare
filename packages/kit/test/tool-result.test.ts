import { describe, expect, it } from 'vitest'
import { REDACTED } from '../src/redact'
import { capToolResult, redactToolResult } from '../src/tool-result'

describe('capToolResult', () => {
	it('leaves results within the limit untouched', () => {
		expect(capToolResult('short text', 100)).toBe('short text')
		expect(capToolResult('exact', 5)).toBe('exact')
		expect(capToolResult(null, 0)).toBeNull()
		expect(capToolResult(undefined, 0)).toBeUndefined()
		expect(capToolResult(true, 0)).toBe(true)
		expect(capToolResult(42, 0)).toBe(42)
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

	it('clones Error subclasses with custom enumerable props and renders URL/Headers as strings', () => {
		class HttpError extends Error {
			status: number
			detail: string
			constructor(message: string, status: number, detail: string) {
				super(message)
				this.name = 'HttpError'
				this.status = status
				this.detail = detail
			}
		}

		const token = 'sk-proj-1234567890abcdef1234567890'
		const err = new HttpError(`Oops ${token}`, 401, `bad key ${token}`)
		const url = new URL(`https://api.example.com/v1/data?token=${token}`)
		const headers = new Headers({
			authorization: `Bearer ${token}`,
			'x-request-id': 'req_123',
		})

		const result = redactToolResult({ err, url, headers }) as {
			err: HttpError
			url: string
			headers: string
		}

		expect(result.err).toBeInstanceOf(HttpError)
		expect(result.err).toBeInstanceOf(Error)
		expect(result.err.name).toBe('HttpError')
		expect(result.err.message).toBe(`Oops ${REDACTED}`)
		expect(result.err.status).toBe(401)
		expect(result.err.detail).toBe(`bad key ${REDACTED}`)
		expect(Object.keys(result.err)).toEqual(['status', 'detail'])

		expect(typeof result.url).toBe('string')
		expect(result.url).toBe(`https://api.example.com/v1/data?token=${REDACTED}`)

		expect(typeof result.headers).toBe('string')
		expect(result.headers).toContain(`authorization: Bearer ${REDACTED}`)
		expect(result.headers).toContain('x-request-id: req_123')
		expect(result.headers).not.toContain(token)
	})
})

describe('redactToolResult with an object that appears more than once', () => {
	const secret = 'super-secret-value-123'

	it('should redact every appearance, not only the first', () => {
		const shared = { header: `Bearer ${secret}` }
		const out = redactToolResult({ first: shared, second: shared, list: [shared] }, [secret])
		expect(JSON.stringify(out)).not.toContain(secret)
	})

	it('should redact a result that contains itself, and end', () => {
		const loop: Record<string, unknown> = { token: secret }
		loop.self = loop
		const out = redactToolResult(loop, [secret]) as Record<string, unknown>
		expect((out.self as Record<string, unknown>).token).not.toContain(secret)
	})
})
