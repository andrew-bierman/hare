import { describe, expect, it } from 'vitest'
import {
	HarePostTurnErrorStore,
	type PostTurnErrorKind,
	type SqlExec,
} from '../src/hare-chat-post-turn'

describe('HarePostTurnErrorStore', () => {
	it('records, broadcasts, and lists post-turn errors bounded by limit', () => {
		const rows: Array<{ kind: PostTurnErrorKind; message: string; created_at: number }> = []
		const broadcasts: string[] = []
		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			if (query.includes('CREATE TABLE')) return []
			if (query.includes('INSERT INTO hare_post_turn_errors')) {
				const [kind, message, created_at] = values as [PostTurnErrorKind, string, number]
				rows.push({ kind, message, created_at })
				return []
			}
			if (query.includes('FROM hare_post_turn_errors')) {
				const limit = values[0] as number
				return [...rows]
					.reverse()
					.slice(0, limit)
					.map((r) => ({ kind: r.kind, message: r.message, createdAt: r.created_at }))
			}
			return []
		}) as SqlExec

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
	})
})
