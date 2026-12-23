import { describe, expect, it } from 'vitest'
import {
	formatKeyterms,
	keytermProblem,
	keytermsEffectiveLabel,
	keytermsLimitProblem,
	MAX_KEYTERM_CHARS,
	MAX_KEYTERMS,
	parseKeyterms,
} from '../src/lib/voice-keyterms'

describe('voice key terms', () => {
	it('refuses empty and over-long key terms', () => {
		expect(keytermProblem('')).toBe('Key term cannot be empty.')
		expect(keytermProblem('   ')).toBe('Key term cannot be empty.')
		expect(keytermProblem('Nova-3')).toBeNull()
		expect(keytermProblem('x'.repeat(MAX_KEYTERM_CHARS))).toBeNull()
		expect(keytermProblem('x'.repeat(MAX_KEYTERM_CHARS + 1))).toBe(
			`Key term must be ${MAX_KEYTERM_CHARS} characters or fewer.`,
		)
		expect(MAX_KEYTERM_CHARS).toBe(50)
		expect(MAX_KEYTERMS).toBe(100)
	})

	it('parses and formats comma- or newline-separated key terms', () => {
		expect(parseKeyterms('Nova-3, Hare\nBierman')).toEqual(['Nova-3', 'Hare', 'Bierman'])
		expect(parseKeyterms('  , \n  ')).toEqual([])
		expect(formatKeyterms(['Nova-3', 'Hare'])).toBe('Nova-3, Hare')
		expect(formatKeyterms([])).toBe('')
		expect(formatKeyterms(undefined)).toBe('')
	})

	it('limits the key term list to 100 entries', () => {
		expect(keytermsLimitProblem(MAX_KEYTERMS)).toBeNull()
		expect(keytermsLimitProblem(MAX_KEYTERMS + 1)).toBe('Use 100 key terms or fewer.')
	})

	it('states the effective key terms speech recognition receives', () => {
		expect(keytermsEffectiveLabel([])).toBe('Effective: no key terms — default speech recognition.')
		expect(keytermsEffectiveLabel(['Nova-3'])).toBe(
			'Effective: 1 key term sent to speech recognition.',
		)
		expect(keytermsEffectiveLabel(['Nova-3', 'Hare'])).toBe(
			'Effective: 2 key terms sent to speech recognition.',
		)
	})
})
