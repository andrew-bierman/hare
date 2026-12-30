import { describe, expect, it } from 'vitest'
import { compactionSummary, effectiveCompaction, parseDefinition } from './index'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-it' },
	instructions: 'Be helpful.',
}

describe('effectiveCompaction', () => {
	it('runs native compaction by default with the stored thresholds', () => {
		expect(effectiveCompaction(parseDefinition(minimal).session)).toEqual({
			enabled: true,
			compactAfterTokens: 80_000,
			keepRecentTokens: 20_000,
			summaryRoundTokens: 32_000,
			summaryTimeoutMs: 120_000,
			overflowGuardTokens: 100_000,
		})
	})

	it('reports every layer as off when the kill switch is off', () => {
		const def = parseDefinition({
			...minimal,
			session: { compaction: { enabled: false } },
		})
		expect(effectiveCompaction(def.session)).toEqual({
			enabled: false,
			compactAfterTokens: null,
			keepRecentTokens: null,
			summaryRoundTokens: null,
			summaryTimeoutMs: null,
			overflowGuardTokens: null,
		})
	})

	it('reports the overflow guard as off at 0 while compaction stays on', () => {
		const def = parseDefinition({ ...minimal, session: { overflowGuardTokens: 0 } })
		expect(effectiveCompaction(def.session)).toEqual({
			enabled: true,
			compactAfterTokens: 80_000,
			keepRecentTokens: 20_000,
			summaryRoundTokens: 32_000,
			summaryTimeoutMs: 120_000,
			overflowGuardTokens: null,
		})
	})

	it('ignores the retired trigger a definition saved before native compaction carries', () => {
		const stored = { ...minimal, session: { trigger: 'reported' } }
		const def = parseDefinition(stored)
		expect(def.session.trigger).toBe('reported')
		expect(effectiveCompaction(def.session)).toMatchObject({
			enabled: true,
			compactAfterTokens: 80_000,
		})
	})

	it('still rejects an unknown session key', () => {
		expect(() => parseDefinition({ ...minimal, session: { compactAt: 1 } })).toThrow()
	})
})

describe('compactionSummary', () => {
	it('states the thresholds the session runs with', () => {
		const text = compactionSummary(effectiveCompaction(parseDefinition(minimal).session))
		expect(text).toContain('80,000 tokens')
		expect(text).toContain('20,000 tokens')
		expect(text).toContain('100,000 tokens')
		expect(text).toContain('32,000 tokens')
		expect(text).toContain('abandoned after 120 s')
	})

	it('says nothing is trimmed when compaction is off', () => {
		const def = parseDefinition({
			...minimal,
			session: { compaction: { enabled: false } },
		})
		expect(compactionSummary(effectiveCompaction(def.session))).toContain('Off')
	})

	it('says the overflow guard is off when it is', () => {
		const def = parseDefinition({ ...minimal, session: { overflowGuardTokens: 0 } })
		expect(compactionSummary(effectiveCompaction(def.session))).toContain('overflow guard is off')
	})
})
