import { describe, expect, it } from 'vitest'
import {
	MAX_THREAD_SEARCH_CHARS,
	mergePostTurnErrors,
	POST_TURN_ERROR_FRAME,
	postTurnErrorFromFrame,
	postTurnErrorLabel,
	validateThreadSearchQuery,
	visiblePostTurnErrors,
} from '@/lib/post-turn-errors'

describe('postTurnErrorFromFrame', () => {
	it('parses valid compaction, push, and hook frames', () => {
		for (const kind of ['compaction', 'push', 'hook'] as const) {
			const raw = JSON.stringify({
				type: POST_TURN_ERROR_FRAME,
				kind,
				message: `  failed ${kind}  `,
				createdAt: 1_760_000_000_000,
			})
			expect(postTurnErrorFromFrame(raw)).toEqual({
				kind,
				message: `failed ${kind}`,
				createdAt: 1_760_000_000_000,
			})
		}
	})

	it('ignores unrelated, malformed, or invalid frames', () => {
		expect(postTurnErrorFromFrame(null)).toBeNull()
		expect(postTurnErrorFromFrame('not json')).toBeNull()
		expect(
			postTurnErrorFromFrame(
				JSON.stringify({ type: 'other', kind: 'push', message: 'x', createdAt: 1 }),
			),
		).toBeNull()
		expect(
			postTurnErrorFromFrame(
				JSON.stringify({
					type: POST_TURN_ERROR_FRAME,
					kind: 'unknown',
					message: 'x',
					createdAt: 1,
				}),
			),
		).toBeNull()
		expect(
			postTurnErrorFromFrame(
				JSON.stringify({ type: POST_TURN_ERROR_FRAME, kind: 'push', message: '   ', createdAt: 1 }),
			),
		).toBeNull()
		expect(
			postTurnErrorFromFrame(
				JSON.stringify({
					type: POST_TURN_ERROR_FRAME,
					kind: 'push',
					message: 'err',
					createdAt: 'bad',
				}),
			),
		).toBeNull()
	})
})

describe('mergePostTurnErrors & visiblePostTurnErrors', () => {
	it('prepends newest-first, deduplicates identical entries, and respects cap', () => {
		const e1 = { kind: 'compaction' as const, message: 'timeout', createdAt: 100 }
		const e2 = { kind: 'push' as const, message: '410 gone', createdAt: 200 }
		const e3 = { kind: 'hook' as const, message: 'script error', createdAt: 300 }

		const merged = mergePostTurnErrors([e2, e1], e3, 2)
		expect(merged).toEqual([e3, e2])

		const deduped = mergePostTurnErrors([e2, e1], { ...e2 }, 10)
		expect(deduped).toEqual([e2, e1])
	})

	it('hides errors at or before the dismiss watermark and surfaces newer ones', () => {
		const rows = [
			{ kind: 'push' as const, message: 'newest', createdAt: 300 },
			{ kind: 'compaction' as const, message: 'older', createdAt: 200 },
		]
		expect(visiblePostTurnErrors(rows, 0)).toHaveLength(2)
		expect(visiblePostTurnErrors(rows, 200)).toEqual([rows[0]])
		expect(visiblePostTurnErrors(rows, 300)).toEqual([])
	})

	it('maps every error kind to a human-readable label', () => {
		expect(postTurnErrorLabel('compaction')).toBe('Thread compaction')
		expect(postTurnErrorLabel('push')).toBe('Push notification')
		expect(postTurnErrorLabel('hook')).toBe('Post-turn hook')
	})
})

describe('validateThreadSearchQuery', () => {
	it('rejects empty or whitespace-only queries and trims valid input', () => {
		expect(validateThreadSearchQuery('   ').error).toBe('Enter something to search for.')
		expect(validateThreadSearchQuery('  billing alert  ')).toEqual({
			query: 'billing alert',
			error: null,
		})
	})

	it('enforces MAX_THREAD_SEARCH_CHARS boundary', () => {
		const exact = 'a'.repeat(MAX_THREAD_SEARCH_CHARS)
		expect(validateThreadSearchQuery(exact)).toEqual({ query: exact, error: null })
		const tooLong = 'a'.repeat(MAX_THREAD_SEARCH_CHARS + 1)
		expect(validateThreadSearchQuery(tooLong).error).toContain(String(MAX_THREAD_SEARCH_CHARS))
	})
})
