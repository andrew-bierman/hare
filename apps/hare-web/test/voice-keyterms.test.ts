import { describe, expect, it } from 'vitest'
import {
	keytermProblem,
	keytermsEffectiveLabel,
	MAX_KEYTERM_CHARS,
	MAX_KEYTERMS,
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
