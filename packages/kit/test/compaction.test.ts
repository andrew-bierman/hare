import { type CompactionFunction, createCompactFunction } from 'agents/sessions'
import { describe, expect, it, vi } from 'vitest'
import {
	applySessionCompaction,
	boundSummaryRound,
	COMPACTION_OFF,
	capSummaryPrompt,
	midTurnSummaryTimeoutMs,
	planSummaryRound,
	summarySpeedAfter,
} from '../src'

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

describe('planSummaryRound', () => {
	const defaults = { summaryRoundTokens: 32_000, timeoutMs: 120_000 }

	it('sizes an untimed summary to finish in half its timeout', () => {
		expect(planSummaryRound(defaults)).toEqual({ roundTokens: 30_000, maxOutputTokens: 6_000 })
	})

	it('never plans a round larger than the setting, however fast the model', () => {
		expect(planSummaryRound({ ...defaults, tokensPerSecond: 1_000 })).toEqual({
			roundTokens: 32_000,
			maxOutputTokens: 8_000,
		})
	})

	it('gives a slow model a smaller round and a shorter summary', () => {
		expect(planSummaryRound({ ...defaults, tokensPerSecond: 20 })).toEqual({
			roundTokens: 6_000,
			maxOutputTokens: 1_200,
		})
	})

	it('plans for the shorter time a summary has in the middle of a turn', () => {
		expect(planSummaryRound({ ...defaults, timeoutMs: 30_000 }).maxOutputTokens).toBe(1_500)
	})

	it('keeps enough output for a summary worth storing', () => {
		expect(planSummaryRound({ ...defaults, tokensPerSecond: 1 }).maxOutputTokens).toBe(512)
	})
})

describe('summarySpeedAfter', () => {
	it('takes the speed a finished summary measured', () => {
		expect(summarySpeedAfter({ outcome: { outputTokens: 3_000, durationMs: 60_000 } })).toBe(50)
	})

	it('keeps the estimate when a summary was too short to time', () => {
		expect(
			summarySpeedAfter({ previous: 80, outcome: { outputTokens: 40, durationMs: 4_000 } }),
		).toBe(80)
	})

	it('halves the estimate after a summary that ran out of time, down to a floor', () => {
		expect(summarySpeedAfter({ outcome: 'failed' })).toBe(50)
		expect(summarySpeedAfter({ previous: 6, outcome: 'failed' })).toBe(5)
	})
})

describe('midTurnSummaryTimeoutMs', () => {
	it('ends a summary in half the stall limit, so the watchdog never fires on it', () => {
		expect(midTurnSummaryTimeoutMs({ summaryTimeoutMs: 120_000, stallTimeoutMs: 180_000 })).toBe(
			90_000,
		)
		expect(midTurnSummaryTimeoutMs({ summaryTimeoutMs: 600_000, stallTimeoutMs: 60_000 })).toBe(
			30_000,
		)
	})

	it('leaves a shorter summary timeout, and one with no stall limit, alone', () => {
		expect(midTurnSummaryTimeoutMs({ summaryTimeoutMs: 20_000, stallTimeoutMs: 180_000 })).toBe(
			20_000,
		)
		expect(midTurnSummaryTimeoutMs({ summaryTimeoutMs: 120_000, stallTimeoutMs: 0 })).toBe(120_000)
	})
})

describe('capSummaryPrompt', () => {
	it('states a limit under the cap after the SDK prompt', () => {
		const prompt = capSummaryPrompt('Target ~6400 tokens.', 6_000)
		expect(prompt.startsWith('Target ~6400 tokens.')).toBe(true)
		expect(prompt).toContain('Hard limit: 4800 tokens')
	})
})
