import { describe, expect, it } from 'vitest'
import { capToolResult } from '../src/tool-result'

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
