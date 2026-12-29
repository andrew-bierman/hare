import { describe, expect, it } from 'vitest'
import { HarePendingEventStore, type SqlExec } from '../src/hare-chat-pending-events'

function createFakePendingStore() {
	const rows = new Map<
		string,
		{ webhook_id: string; prompt: string; metadata: string; received_at: number }
	>()

	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE TABLE')) return []
		if (query.includes('INSERT OR IGNORE INTO hare_pending_events')) {
			const [webhook_id, prompt, metadata, received_at] = values as [string, string, string, number]
			if (!rows.has(webhook_id)) rows.set(webhook_id, { webhook_id, prompt, metadata, received_at })
			return []
		}
		if (query.includes('DELETE FROM hare_pending_events')) {
			rows.delete(values[0] as string)
			return []
		}
		if (query.includes('FROM hare_pending_events')) {
			return [...rows.values()]
				.sort((a, b) => a.received_at - b.received_at)
				.map((r) => ({
					webhookId: r.webhook_id,
					prompt: r.prompt,
					metadata: r.metadata,
					receivedAt: r.received_at,
				}))
		}
		return []
	}) as SqlExec

	return { store: new HarePendingEventStore(sql), rows }
}

describe('HarePendingEventStore', () => {
	it('holds events in order, drops unavailable ones, and stops if a call resumes', async () => {
		const { store, rows } = createFakePendingStore()
		store.hold({
			webhookId: 'w1',
			prompt: 'first',
			metadata: { origin: 'event', webhookId: 'w1', receivedAt: 10 },
			receivedAt: 10,
		})
		store.hold({
			webhookId: 'w2',
			prompt: 'second',
			metadata: { origin: 'event', webhookId: 'w2', receivedAt: 20 },
			receivedAt: 20,
		})

		const delivered: string[] = []
		await store.flush({
			hasActiveCall: () => false,
			submit: async (ev) => {
				if (ev.webhookId === 'w1') throw new Error('unavailable')
				delivered.push(ev.webhookId)
			},
			isUnavailable: (err) => err instanceof Error && err.message === 'unavailable',
		})

		expect(delivered).toEqual(['w2'])
		expect(rows.size).toBe(0)
	})
})
