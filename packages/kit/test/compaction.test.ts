import type { CompactionFunction } from 'agents/sessions'
import { describe, expect, it, vi } from 'vitest'
import { applySessionCompaction, COMPACTION_OFF } from '../src'

function fakeSession() {
	return {
		onCompaction: vi.fn(),
		compactAfter: vi.fn(),
		onCompactionError: vi.fn(),
	}
}

const compact: CompactionFunction = async () => null

describe('applySessionCompaction', () => {
	it('registers the compaction function with the configured threshold', () => {
		const session = fakeSession()
		const onError = vi.fn()

		applySessionCompaction({
			session,
			compaction: { enabled: true, compactAfterTokens: 80_000 },
			compact,
			onError,
		})

		expect(session.onCompaction).toHaveBeenCalledTimes(1)
		expect(session.onCompaction).toHaveBeenCalledWith(compact)
		expect(session.compactAfter).toHaveBeenCalledWith(80_000)
		expect(session.onCompactionError).toHaveBeenCalledWith(onError)
	})

	it('re-arms with a new threshold when the definition changes', () => {
		const session = fakeSession()

		applySessionCompaction({
			session,
			compaction: { enabled: true, compactAfterTokens: 80_000 },
			compact,
		})
		applySessionCompaction({
			session,
			compaction: { enabled: true, compactAfterTokens: 12_000 },
			compact,
		})

		expect(session.compactAfter.mock.calls).toEqual([[80_000], [12_000]])
	})

	it('disarms every layer when the kill switch is off', async () => {
		const session = fakeSession()

		applySessionCompaction({
			session,
			compaction: { enabled: false, compactAfterTokens: null },
			compact,
		})

		expect(session.compactAfter).toHaveBeenCalledWith(COMPACTION_OFF)
		const registered = session.onCompaction.mock.calls[0]?.[0] as CompactionFunction
		expect(registered).not.toBe(compact)
		// Whichever layer asks — automatic, proactive, reactive, or an explicit compact() — nothing runs.
		await expect(registered([])).resolves.toBeNull()
	})

	it('disarms when no threshold is configured', () => {
		const session = fakeSession()

		applySessionCompaction({
			session,
			compaction: { enabled: true, compactAfterTokens: null },
			compact,
		})

		expect(session.compactAfter).toHaveBeenCalledWith(COMPACTION_OFF)
		expect(session.onCompaction.mock.calls[0]?.[0]).not.toBe(compact)
	})
})
