import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { type HistoryStore, messageTimes, pageRawHistory, sqlHistoryStore } from '../src/history'
import { searchThread, snippet } from '../src/search'
import type { Sql } from '../src/sql'

const message = (id: string, text = id): UIMessage => ({
	id,
	role: 'user',
	parts: [{ type: 'text', text }],
})

/** A thread as stored rows, oldest first, each the parent of the next. */
function thread(rows: Array<{ id: string; content?: string }>): HistoryStore {
	const byId = new Map(
		rows.map((row, i) => [
			row.id,
			{
				id: row.id,
				parentId: rows[i - 1]?.id ?? null,
				content: row.content ?? JSON.stringify(message(row.id)),
				createdAt: 1000 + i,
			},
		]),
	)
	return {
		leaf: () => rows.at(-1)?.id ?? null,
		row: (id) => byId.get(id),
		createdAt: (id) => byId.get(id)?.createdAt,
	}
}

const ids = (page: { messages: UIMessage[] }) => page.messages.map((m) => m.id)

describe('raw history pager', () => {
	const store = thread(['m1', 'm2', 'm3', 'm4', 'm5'].map((id) => ({ id })))

	it('pages newest first and hands back a cursor until nothing is older', () => {
		const first = pageRawHistory(store, { limit: 2 })
		expect(ids(first)).toEqual(['m5', 'm4'])
		expect(first.nextBefore).toBe('m4')
		const second = pageRawHistory(store, { before: 'm4', limit: 2 })
		expect(ids(second)).toEqual(['m3', 'm2'])
		const last = pageRawHistory(store, { before: 'm2', limit: 2 })
		expect(ids(last)).toEqual(['m1'])
		expect(last.nextBefore).toBeNull()
	})

	it('clamps the limit and answers an empty page for an empty thread', () => {
		expect(ids(pageRawHistory(store, { limit: 0 }))).toEqual(['m5'])
		expect(pageRawHistory(thread([]))).toEqual({ messages: [], nextBefore: null })
	})

	it('skips summary rows from earlier releases and rows that are not messages', () => {
		const mixed = thread([
			{ id: 'm1' },
			{ id: 'compaction_1', content: JSON.stringify(message('compaction_1')) },
			{ id: 'bad', content: '{not json' },
			{ id: 'm2' },
		])
		expect(ids(pageRawHistory(mixed))).toEqual(['m2', 'm1'])
	})

	it('reports when stored messages were written, leaving unknown ids out', () => {
		expect(messageTimes(store, ['m1', 'nope', 'm3'])).toEqual({ m1: 1000, m3: 1002 })
	})
})

describe('thread search', () => {
	const store = thread([{ id: 'm1' }, { id: 'm2' }])
	const session = {
		async search(query: string, options?: { limit?: number }) {
			return [
				{ id: 'm2', role: 'assistant', content: `We talked about ${query} at length.` },
				{ id: 'gone', role: 'user', content: 'x' },
			].slice(0, options?.limit)
		},
	}

	it('returns matches with their stored time and a snippet', async () => {
		const [hit, unknown] = await searchThread(session, store, '  deploys ')
		expect(hit).toEqual({
			id: 'm2',
			role: 'assistant',
			createdAt: 1001,
			snippet: 'We talked about deploys at length.',
		})
		expect(unknown?.createdAt).toBeNull()
		expect(await searchThread(session, store, 'x', 1)).toHaveLength(1)
	})

	it('rejects an empty or overlong query and an invalid limit', async () => {
		await expect(searchThread(session, store, ' ')).rejects.toThrow('Enter something')
		await expect(searchThread(session, store, 'a'.repeat(201))).rejects.toThrow('at most 200')
		for (const limit of [0, 51, 2.5, '5']) {
			await expect(searchThread(session, store, 'x', limit)).rejects.toThrow('whole number')
		}
	})

	it('centers the snippet on the hit, or a stem of a query word, else the start', () => {
		const long = `${'a '.repeat(100)}the deployment failed ${'b '.repeat(100)}`
		const around = snippet(long, 'deployment')
		expect(around.startsWith('…')).toBe(true)
		expect(around.endsWith('…')).toBe(true)
		expect(around).toContain('deployment failed')
		expect(snippet('We are deploying now', 'deployed')).toContain('deploying')
		expect(snippet('nothing here', 'zzz')).toBe('nothing here')
	})
})

describe('sqlHistoryStore', () => {
	interface Row {
		session_id: string
		id: string
		seq: number
		parent_id: string | null
		content: string
		content_chunks: number
		created_at: number
	}
	interface Chunk {
		session_id: string
		id: string
		idx: number
		content: string
	}

	function fakeSql(rows: Row[], chunks: Chunk[] = []) {
		const queries: string[] = []
		const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?').replace(/\s+/g, ' ').trim()
			queries.push(query)
			if (query.startsWith('SELECT id FROM cf_agents_session_messages')) {
				const sessionId = values[0]
				return rows
					.filter((r) => r.session_id === sessionId)
					.sort((a, b) => b.seq - a.seq)
					.slice(0, 1)
					.map((r) => ({ id: r.id }))
			}
			if (
				query.startsWith(
					'SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?',
				)
			) {
				const [sessionId, limit] = values as [string, number]
				return rows
					.filter((r) => r.session_id === sessionId)
					.sort((a, b) => b.seq - a.seq)
					.slice(0, limit)
			}
			if (
				query.startsWith(
					'SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages WHERE session_id = ? AND seq <=',
				)
			) {
				const [sessionId, subSessionId, beforeId, limit] = values as [
					string,
					string,
					string,
					number,
				]
				const target = rows.find((r) => r.session_id === subSessionId && r.id === beforeId)
				if (!target) return []
				return rows
					.filter((r) => r.session_id === sessionId && r.seq <= target.seq)
					.sort((a, b) => b.seq - a.seq)
					.slice(0, limit)
			}
			if (
				query.startsWith(
					'SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages',
				)
			) {
				const [sessionId, id] = values
				return rows.filter((r) => r.session_id === sessionId && r.id === id)
			}
			if (query.startsWith('SELECT id, content FROM cf_agents_session_message_chunks')) {
				const [sessionId, idsJson] = values as [string, string]
				const idSet = new Set(JSON.parse(idsJson) as string[])
				return chunks
					.filter((c) => c.session_id === sessionId && idSet.has(c.id))
					.sort((a, b) => a.id.localeCompare(b.id) || a.idx - b.idx)
					.map((c) => ({ id: c.id, content: c.content }))
			}
			if (query.startsWith('SELECT content FROM cf_agents_session_message_chunks')) {
				const [sessionId, id] = values
				return chunks
					.filter((c) => c.session_id === sessionId && c.id === id)
					.sort((a, b) => a.idx - b.idx)
					.map((c) => ({ content: c.content }))
			}
			if (
				query.startsWith(
					'SELECT id, created_at FROM cf_agents_session_messages WHERE session_id = ? AND id IN',
				)
			) {
				const [sessionId, idsJson] = values as [string, string]
				const idSet = new Set(JSON.parse(idsJson) as string[])
				return rows
					.filter((r) => r.session_id === sessionId && idSet.has(r.id))
					.map((r) => ({ id: r.id, created_at: r.created_at }))
			}
			if (query.startsWith('SELECT created_at FROM cf_agents_session_messages')) {
				const [sessionId, id] = values
				return rows
					.filter((r) => r.session_id === sessionId && r.id === id)
					.map((r) => ({ created_at: r.created_at }))
			}
			throw new Error(`Unexpected query: ${query}`)
		}) as Sql
		return Object.assign(sql, { queries })
	}

	it('scopes leaf, row, chunk, and createdAt reads to the requested session', () => {
		const part1 = '{"id":"m1","role":"user","parts":[{"type":"text","text":"hel'
		const part2 = 'lo"},{"type":"text","text":" world"}]}'
		const sql = fakeSql(
			[
				{
					session_id: 's1',
					id: 'm1',
					seq: 1,
					parent_id: null,
					content: part1,
					content_chunks: 1,
					created_at: 1111,
				},
				{
					session_id: 's2',
					id: 'm1',
					seq: 9,
					parent_id: null,
					content: JSON.stringify(message('m1', 'other-session')),
					content_chunks: 0,
					created_at: 9999,
				},
				{
					session_id: 's2',
					id: 's2-leaf',
					seq: 10,
					parent_id: 'm1',
					content: JSON.stringify(message('s2-leaf', 'other')),
					content_chunks: 0,
					created_at: 10_000,
				},
			],
			[
				{ session_id: 's1', id: 'm1', idx: 0, content: part2 },
				{ session_id: 's2', id: 'm1', idx: 0, content: 'LEAK' },
			],
		)

		const store = sqlHistoryStore(sql, 's1')
		expect(store.leaf()).toBe('m1')
		expect(store.row('s2-leaf')).toBeUndefined()
		expect(store.createdAt('s2-leaf')).toBeUndefined()
		expect(store.createdAt('m1')).toBe(1111)
		expect(pageRawHistory(store).messages).toEqual([
			{
				id: 'm1',
				role: 'user',
				parts: [
					{ type: 'text', text: 'hello' },
					{ type: 'text', text: ' world' },
				],
			},
		])
	})

	it('batches pageRawHistory, messageTimes, and searchThread timestamps to avoid N+1 SQLite reads', async () => {
		const chain: Row[] = Array.from({ length: 30 }, (_, idx) => {
			const n = idx + 1
			const id = `m${n}`
			return {
				session_id: 's1',
				id,
				seq: n,
				parent_id: idx === 0 ? null : `m${idx}`,
				content: JSON.stringify(message(id, `msg-${n}`)),
				content_chunks: 0,
				created_at: 10_000 + n,
			}
		})
		const sql = fakeSql(chain)
		const store = sqlHistoryStore(sql, 's1')

		const firstPage = pageRawHistory(store, { limit: 20 })
		expect(ids(firstPage)).toEqual(Array.from({ length: 20 }, (_, i) => `m${30 - i}`))
		expect(firstPage.nextBefore).toBe('m11')
		// Entire 20-message page resolved in 1 single SQLite query.
		expect(sql.queries).toHaveLength(1)

		sql.queries.length = 0
		const secondPage = pageRawHistory(store, { before: 'm11', limit: 20 })
		expect(ids(secondPage)).toEqual(Array.from({ length: 10 }, (_, i) => `m${10 - i}`))
		expect(secondPage.nextBefore).toBeNull()
		expect(sql.queries).toHaveLength(1)

		sql.queries.length = 0
		const times = messageTimes(
			store,
			chain.map((r) => r.id),
		)
		expect(Object.keys(times)).toHaveLength(30)
		expect(times.m1).toBe(10_001)
		expect(times.m30).toBe(10_030)
		expect(sql.queries).toHaveLength(1)

		sql.queries.length = 0
		const hits = await searchThread(
			{
				async search() {
					return [
						{ id: 'm5', role: 'user', content: 'msg-5 match' },
						{ id: 'm25', role: 'assistant', content: 'msg-25 match' },
						{ id: 'missing', role: 'user', content: 'missing match' },
					]
				},
			},
			store,
			'match',
		)
		expect(hits.map((h) => h.createdAt)).toEqual([10_005, 10_025, null])
		expect(sql.queries).toHaveLength(1)
	})

	it('falls back to row() when a branch parent jumps past intermediate sibling rows', () => {
		const branchRows: Row[] = [
			{
				session_id: 's1',
				id: 'root',
				seq: 1,
				parent_id: null,
				content: JSON.stringify(message('root')),
				content_chunks: 0,
				created_at: 1000,
			},
			...Array.from({ length: 15 }, (_, idx) => ({
				session_id: 's1',
				id: `abandoned-${idx}`,
				seq: idx + 2,
				parent_id: 'root',
				content: JSON.stringify(message(`abandoned-${idx}`)),
				content_chunks: 0,
				created_at: 2000 + idx,
			})),
			{
				session_id: 's1',
				id: 'leaf',
				seq: 20,
				parent_id: 'root',
				content: JSON.stringify(message('leaf')),
				content_chunks: 0,
				created_at: 3000,
			},
		]
		const sql = fakeSql(branchRows)
		const store = sqlHistoryStore(sql, 's1')
		const page = pageRawHistory(store, { limit: 2 })
		expect(ids(page)).toEqual(['leaf', 'root'])
		expect(page.nextBefore).toBeNull()
	})
})
