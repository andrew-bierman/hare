import { describe, expect, it } from 'vitest'
import { compactionDue } from '../src'

describe('compactionDue', () => {
	const session = { trigger: 'reported' as const, compactAfterTokens: 1000 }

	it('fires when the reported input reaches the trigger', () => {
		expect(compactionDue({ inputTokens: 999 }, session)).toBe(false)
		expect(compactionDue({ inputTokens: 1000 }, session)).toBe(true)
	})

	it('never fires under the estimate trigger', () => {
		expect(compactionDue({ inputTokens: 50_000 }, { ...session, trigger: 'estimate' })).toBe(false)
	})
})
