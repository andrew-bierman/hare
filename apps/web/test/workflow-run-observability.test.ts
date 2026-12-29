import { describe, expect, it } from 'vitest'
import { formatRunDuration, formatStepOutput } from '../src/lib/workflow-runs'

describe('formatRunDuration', () => {
	it('returns null when timestamps are missing or inverted', () => {
		expect(formatRunDuration(null, 1000)).toBeNull()
		expect(formatRunDuration(1000, null)).toBeNull()
		expect(formatRunDuration(2000, 1000)).toBeNull()
	})

	it('formats elapsed duration between timestamps', () => {
		expect(formatRunDuration(1000, 2500)).toBe('1.5s')
		expect(formatRunDuration(0, 65_000)).toBe('1m 5s')
	})
})

describe('formatStepOutput', () => {
	it('returns null for nullish values', () => {
		expect(formatStepOutput(null)).toBeNull()
		expect(formatStepOutput(undefined)).toBeNull()
	})

	it('formats JSON objects and preserves raw strings', () => {
		expect(formatStepOutput('done')).toBe('done')
		expect(formatStepOutput({ ok: true, count: 2 })).toBe('{\n  "ok": true,\n  "count": 2\n}')
	})
})
