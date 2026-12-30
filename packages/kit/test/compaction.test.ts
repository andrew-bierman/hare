import { type CompactionFunction, createCompactFunction } from 'agents/sessions'
import { describe, expect, it, vi } from 'vitest'
import { applySessionCompaction, boundSummaryRound, COMPACTION_OFF } from '../src'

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

describe('boundSummaryRound', () => {
	/** A message the SDK estimates at about 1,000 tokens. */
	const message = (id: string) => ({
		id,
		role: 'user' as const,
		parts: [{ type: 'text' as const, text: 'filler '.repeat(570) }],
	})
	const thread = Array.from({ length: 100 }, (_, i) => message(`m${i}`))
	const sizes = { summaryRoundTokens: 8_000, keepRecentTokens: 2_000 }

	it('hands over a thread that fits one round as it came', () => {
		const short = thread.slice(0, 8)
		expect(boundSummaryRound(short, sizes)).toBe(short)
	})

	it('has one summary cover only the oldest round of a long thread', async () => {
		const summarize = vi.fn(async (_prompt: string) => 'summary')
		const compactRound = createCompactFunction({
			summarize,
			keepRecentTokens: sizes.keepRecentTokens,
		})

		const result = await compactRound(boundSummaryRound(thread, sizes))

		// The three head messages stay; about one round after them is summarized.
		expect(result).toMatchObject({ fromMessageId: 'm3' })
		const last = Number(result!.toMessageId.slice(1))
		expect(last).toBeGreaterThanOrEqual(8)
		expect(last).toBeLessThanOrEqual(13)
	})

	it('does not count an earlier summary against the round', () => {
		const summary = { ...message('compaction_1'), role: 'assistant' as const }
		const compacted = [...thread.slice(0, 3), summary, ...thread.slice(40)]
		const round = boundSummaryRound(compacted, sizes)
		expect(round.length).toBe(boundSummaryRound(thread, sizes).length + 1)
	})
})
