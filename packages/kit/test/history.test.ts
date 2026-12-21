import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { type HistoryStore, messageTimes, pageRawHistory } from '../src/history'
import { searchThread, snippet } from '../src/search'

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
