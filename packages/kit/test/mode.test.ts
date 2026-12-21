import { describe, expect, it } from 'vitest'
import {
	DEFAULT_WEB_SEARCH_MICRO_USD,
	isSelfHosted,
	parseHareMode,
	parseWebSearchMicroUsd,
} from '../src/mode'

describe('parseHareMode', () => {
	it('fails closed to hosted when unset, empty or unrecognised', () => {
		expect(parseHareMode(undefined)).toBe('hosted')
		expect(parseHareMode(null)).toBe('hosted')
		expect(parseHareMode('')).toBe('hosted')
		expect(parseHareMode('   ')).toBe('hosted')
		expect(parseHareMode('other')).toBe('hosted')
		expect(parseHareMode('selfhosted')).toBe('hosted')
	})

	it('relaxes the gates only for an explicit self', () => {
		expect(parseHareMode('self')).toBe('self')
		expect(parseHareMode('SELF')).toBe('self')
		expect(parseHareMode(' self ')).toBe('self')
		expect(parseHareMode('hosted')).toBe('hosted')
	})

	it('matches isSelfHosted helper', () => {
		expect(isSelfHosted('self')).toBe(true)
		expect(isSelfHosted('hosted')).toBe(false)
		expect(isSelfHosted(undefined)).toBe(false)
	})
})

describe('parseWebSearchMicroUsd', () => {
	it('defaults to DEFAULT_WEB_SEARCH_MICRO_USD when unset, empty, negative, or NaN', () => {
		expect(DEFAULT_WEB_SEARCH_MICRO_USD).toBe(250)
		expect(parseWebSearchMicroUsd(undefined)).toBe(250)
		expect(parseWebSearchMicroUsd(null)).toBe(250)
		expect(parseWebSearchMicroUsd('')).toBe(250)
		expect(parseWebSearchMicroUsd('not-a-number')).toBe(250)
		expect(parseWebSearchMicroUsd('-5')).toBe(250)
		expect(parseWebSearchMicroUsd('Infinity')).toBe(250)
	})

	it('parses valid non-negative integer and numeric strings', () => {
		expect(parseWebSearchMicroUsd('0')).toBe(0)
		expect(parseWebSearchMicroUsd('250')).toBe(250)
		expect(parseWebSearchMicroUsd('5000')).toBe(5000)
		expect(parseWebSearchMicroUsd(' 1234.9 ')).toBe(1234)
	})
})
