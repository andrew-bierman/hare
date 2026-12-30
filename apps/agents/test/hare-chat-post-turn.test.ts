import { describe, expect, it, vi } from 'vitest'
import {
	HarePostTurnErrorStore,
	MAX_STORED_POST_TURN_ERRORS,
	type PostTurnErrorKind,
	type SqlExec,
} from '../src/hare-chat-post-turn'

describe('HarePostTurnErrorStore', () => {
	it('records, broadcasts, prunes beyond MAX_STORED_POST_TURN_ERRORS, and lists post-turn errors bounded by limit', () => {
		let nextId = 0
		let rows: Array<{ id: number; kind: PostTurnErrorKind; message: string; created_at: number }> =
			[]
		const broadcasts: string[] = []
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			if (query.includes('CREATE TABLE')) return []
			if (query.includes('INSERT INTO hare_post_turn_errors')) {
				const [kind, message, created_at] = values as [PostTurnErrorKind, string, number]
				rows.push({ id: ++nextId, kind, message, created_at })
				return []
			}
			if (query.includes('DELETE FROM hare_post_turn_errors')) {
				const cap = values[0] as number
				const maxId = rows.at(-1)?.id ?? 0
				const cutoff = maxId - cap
				rows = rows.filter((r) => r.id > cutoff)
				return []
			}
			if (query.includes('FROM hare_post_turn_errors')) {
				const limit = values[1] as number
				return [...rows]
					.reverse()
					.slice(0, limit)
					.map((r) => ({ kind: r.kind, message: r.message, createdAt: r.created_at }))
			}
			return []
		}) as SqlExec

		try {
			const store = new HarePostTurnErrorStore({
				sql,
				broadcast: (msg) => broadcasts.push(msg),
			})

			store.report('push', new Error('push failed'))
			store.report('compaction', 'compaction failed')

			expect(broadcasts).toHaveLength(2)
			expect(JSON.parse(broadcasts[0]!)).toMatchObject({
				type: 'hare_post_turn_error',
				kind: 'push',
				message: 'push failed',
			})

			const listed = store.list(1)
			expect(listed).toHaveLength(1)
			expect(listed[0]?.kind).toBe('compaction')
			expect(listed[0]?.message).toBe('compaction failed')

			for (let i = 0; i < MAX_STORED_POST_TURN_ERRORS + 5; i += 1) {
				store.report('hook', `err-${i}`)
			}
			expect(rows).toHaveLength(MAX_STORED_POST_TURN_ERRORS)
			expect(rows[0]?.message).toBe('err-5')
			expect(rows.at(-1)?.message).toBe(`err-${MAX_STORED_POST_TURN_ERRORS + 4}`)
		} finally {
			errSpy.mockRestore()
		}
	})

	it('skips retention DELETE writes while RETURNING id <= MAX_STORED_POST_TURN_ERRORS and prunes by direct PK cutoff past cap', () => {
		let nextId = 0
		let deleteCalls = 0
		let rows: Array<{ id: number; kind: PostTurnErrorKind; message: string; created_at: number }> =
			[]
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			if (query.includes('CREATE TABLE')) return []
			if (query.includes('INSERT INTO hare_post_turn_errors')) {
				const [kind, message, created_at] = values as [PostTurnErrorKind, string, number]
				const id = ++nextId
				rows.push({ id, kind, message, created_at })
				return [{ id }]
			}
			if (query.includes('DELETE FROM hare_post_turn_errors')) {
				deleteCalls += 1
				const cutoffId = values[0] as number
				rows = rows.filter((r) => r.id > cutoffId)
				return []
			}
			return []
		}) as SqlExec

		try {
			const store = new HarePostTurnErrorStore({ sql, broadcast: () => {} })
			for (let i = 0; i < MAX_STORED_POST_TURN_ERRORS; i++) {
				store.report('hook', `under-${i}`)
			}
			expect(deleteCalls).toBe(0)
			expect(rows).toHaveLength(MAX_STORED_POST_TURN_ERRORS)

			store.report('hook', 'overflow-1')
			expect(deleteCalls).toBe(1)
			expect(rows).toHaveLength(MAX_STORED_POST_TURN_ERRORS)
			expect(rows[0]?.message).toBe('under-1')
			expect(rows.at(-1)?.message).toBe('overflow-1')
		} finally {
			errSpy.mockRestore()
		}
	})
})

describe('HarePostTurnErrorStore removal', () => {
	it('broadcasts when a dismissal or a success removes rows, and not when there is nothing to clear', () => {
		const queries: Array<{ query: string; values: unknown[] }> = []
		const broadcasts: string[] = []
		let cleared: unknown[] = []
		const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			queries.push({ query, values })
			return query.includes('RETURNING') ? cleared : []
		}) as SqlExec
		const store = new HarePostTurnErrorStore({ sql, broadcast: (m) => broadcasts.push(m) })

		store.resolve('compaction')
		expect(broadcasts).toHaveLength(0)

		cleared = [{ id: 1 }]
		store.resolve('compaction')
		store.dismiss(500, 'push')
		store.dismiss(Number.NaN)
		expect(broadcasts).toEqual([
			'{"type":"hare_post_turn_errors_cleared"}',
			'{"type":"hare_post_turn_errors_cleared"}',
		])
		expect(queries.filter((q) => q.query.includes('created_at <='))).toHaveLength(1)
		expect(queries.at(-1)?.values).toEqual([500, 'push', 'push'])
	})
})
