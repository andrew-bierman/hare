import { describe, expect, it, vi } from 'vitest'
import {
	HarePendingEventStore,
	type PendingEventItem,
	type SqlExec,
} from '../src/hare-chat-pending-events'

interface StoredPendingEventRow {
	webhookId: string
	prompt: string
	metadata: string
	receivedAt: number
}

function createFakePendingEventsSql() {
	let tableExists = false
	let hasReceivedAtIndex = false
	let selectCalls = 0
	let rows: StoredPendingEventRow[] = []

	const sql: SqlExec = <T = Record<string, unknown>>(
		strings: TemplateStringsArray,
		...values: (string | number | boolean | null)[]
	): T[] => {
		const query = strings.join('?').replace(/\s+/g, ' ').trim()

		if (query.startsWith('CREATE TABLE IF NOT EXISTS hare_pending_events')) {
			tableExists = true
			return []
		}

		if (query.startsWith('CREATE INDEX IF NOT EXISTS hare_pending_events_received_at_idx')) {
			hasReceivedAtIndex = true
			return []
		}

		if (query.startsWith('INSERT OR IGNORE INTO hare_pending_events')) {
			const [webhookId, prompt, metadata, receivedAt] = values as [string, string, string, number]
			if (!rows.some((row) => row.webhookId === webhookId)) {
				rows.push({ webhookId, prompt, metadata, receivedAt })
			}
			return []
		}

		if (
			query.startsWith(
				'SELECT webhook_id AS webhookId, prompt, metadata, received_at AS receivedAt',
			)
		) {
			selectCalls += 1
			return [...rows].sort((a, b) => a.receivedAt - b.receivedAt) as T[]
		}

		if (query.startsWith('DELETE FROM hare_pending_events WHERE webhook_id =')) {
			const [webhookId] = values as [string]
			rows = rows.filter((row) => row.webhookId !== webhookId)
			return []
		}

		throw new Error(`Unexpected SQL query in fake pending-events store: ${query}`)
	}

	return {
		sql,
		hasTable: () => tableExists,
		hasIndex: () => hasReceivedAtIndex,
		selectCalls: () => selectCalls,
		getRows: () => [...rows],
		setRawMetadata: (webhookId: string, metadata: string) => {
			const target = rows.find((row) => row.webhookId === webhookId)
			if (target) target.metadata = metadata
		},
	}
}

describe('HarePendingEventStore', () => {
	it('holds events in FIFO order and ignores duplicate webhookIds', async () => {
		const db = createFakePendingEventsSql()
		const store = new HarePendingEventStore(db.sql)

		store.hold({
			webhookId: 'wh-2',
			prompt: 'Second',
			metadata: { origin: 'event', webhookId: 'wh-2', receivedAt: 200 },
			receivedAt: 200,
		})
		store.hold({
			webhookId: 'wh-1',
			prompt: 'First',
			metadata: { origin: 'event', webhookId: 'wh-1', receivedAt: 100 },
			receivedAt: 100,
		})
		store.hold({
			webhookId: 'wh-1',
			prompt: 'Duplicate should be ignored',
			metadata: { origin: 'event', webhookId: 'wh-1', receivedAt: 999 },
			receivedAt: 999,
		})

		expect(db.hasTable()).toBe(true)
		expect(db.hasIndex()).toBe(true)
		expect(db.getRows()).toHaveLength(2)

		const submitted: PendingEventItem[] = []
		await store.flush({
			hasActiveCall: () => false,
			submit: (event) => {
				submitted.push(event)
				return Promise.resolve()
			},
			isUnavailable: () => false,
		})

		expect(submitted.map((e) => e.webhookId)).toEqual(['wh-1', 'wh-2'])
		expect(submitted[0]?.prompt).toBe('First')
		expect(db.getRows()).toHaveLength(0)
	})

	it('skips flush when a voice call is active and pauses mid-flush if a call starts', async () => {
		const db = createFakePendingEventsSql()
		const store = new HarePendingEventStore(db.sql)

		let activeCall = true
		await store.flush({
			hasActiveCall: () => activeCall,
			submit: () => {
				throw new Error('should not submit while call is active')
			},
			isUnavailable: () => false,
		})
		expect(db.hasTable()).toBe(false)

		store.hold({
			webhookId: 'wh-1',
			prompt: 'First',
			metadata: { origin: 'event', webhookId: 'wh-1', receivedAt: 100 },
			receivedAt: 100,
		})
		store.hold({
			webhookId: 'wh-2',
			prompt: 'Second',
			metadata: { origin: 'event', webhookId: 'wh-2', receivedAt: 200 },
			receivedAt: 200,
		})

		activeCall = false
		const submitted: string[] = []
		await store.flush({
			hasActiveCall: () => activeCall,
			submit: (event) => {
				submitted.push(event.webhookId)
				activeCall = true
				return Promise.resolve()
			},
			isUnavailable: () => false,
		})

		expect(submitted).toEqual(['wh-1'])
		expect(db.getRows().map((r) => r.webhookId)).toEqual(['wh-2'])
	})

	it('falls back to reconstructed metadata on malformed or non-event JSON', async () => {
		const db = createFakePendingEventsSql()
		const store = new HarePendingEventStore(db.sql)

		store.hold({
			webhookId: 'wh-bad',
			prompt: 'Malformed',
			metadata: { origin: 'event', webhookId: 'wh-bad', receivedAt: 100 },
			receivedAt: 100,
		})
		store.hold({
			webhookId: 'wh-null',
			prompt: 'Null JSON',
			metadata: { origin: 'event', webhookId: 'wh-null', receivedAt: 200 },
			receivedAt: 200,
		})
		store.hold({
			webhookId: 'wh-wrong-origin',
			prompt: 'Wrong origin',
			metadata: { origin: 'event', webhookId: 'wh-wrong-origin', receivedAt: 300 },
			receivedAt: 300,
		})

		db.setRawMetadata('wh-bad', '{not-json')
		db.setRawMetadata('wh-null', 'null')
		db.setRawMetadata('wh-wrong-origin', JSON.stringify({ origin: 'user', webhookId: 'x' }))

		const submitted: PendingEventItem[] = []
		await store.flush({
			hasActiveCall: () => false,
			submit: (event) => {
				submitted.push(event)
				return Promise.resolve()
			},
			isUnavailable: () => false,
		})

		expect(submitted.map((e) => e.metadata)).toEqual([
			{ origin: 'event', webhookId: 'wh-bad', receivedAt: 100 },
			{ origin: 'event', webhookId: 'wh-null', receivedAt: 200 },
			{ origin: 'event', webhookId: 'wh-wrong-origin', receivedAt: 300 },
		])
		expect(db.getRows()).toHaveLength(0)
	})

	it('drops unavailable events and continues, while rethrowing transient errors', async () => {
		const db = createFakePendingEventsSql()
		const store = new HarePendingEventStore(db.sql)
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

		store.hold({
			webhookId: 'wh-unavail',
			prompt: 'Unavailable',
			metadata: { origin: 'event', webhookId: 'wh-unavail', receivedAt: 100 },
			receivedAt: 100,
		})
		store.hold({
			webhookId: 'wh-transient',
			prompt: 'Transient',
			metadata: { origin: 'event', webhookId: 'wh-transient', receivedAt: 200 },
			receivedAt: 200,
		})

		try {
			await expect(
				store.flush({
					hasActiveCall: () => false,
					submit: (event) => {
						if (event.webhookId === 'wh-unavail') {
							throw new Error('Agent disabled')
						}
						throw new Error('Temporary network error')
					},
					isUnavailable: (error) => error instanceof Error && error.message === 'Agent disabled',
				}),
			).rejects.toThrow('Temporary network error')

			expect(warnSpy).toHaveBeenCalledWith('Held webhook event wh-unavail not run: Agent disabled')
			expect(db.getRows().map((r) => r.webhookId)).toEqual(['wh-transient'])
		} finally {
			warnSpy.mockRestore()
		}
	})

	it('short-circuits steady-state empty flush() calls without querying SQLite until hold() runs again', async () => {
		const db = createFakePendingEventsSql()
		const store = new HarePendingEventStore(db.sql)

		// First cold-wake flush checks SQLite once and caches empty state.
		await store.flush({
			hasActiveCall: () => false,
			submit: () => Promise.resolve(),
			isUnavailable: () => false,
		})
		expect(db.selectCalls()).toBe(1)

		// Repeated idle flushes perform zero SQLite SELECT queries.
		for (let i = 0; i < 5; i++) {
			await store.flush({
				hasActiveCall: () => false,
				submit: () => Promise.resolve(),
				isUnavailable: () => false,
			})
		}
		expect(db.selectCalls()).toBe(1)

		// Holding an event re-arms flush; after draining, subsequent flushes skip SQLite again.
		store.hold({
			webhookId: 'wh-armed',
			prompt: 'Run once',
			metadata: { origin: 'event', webhookId: 'wh-armed', receivedAt: 500 },
			receivedAt: 500,
		})
		const ran: string[] = []
		await store.flush({
			hasActiveCall: () => false,
			submit: (ev) => {
				ran.push(ev.webhookId)
				return Promise.resolve()
			},
			isUnavailable: () => false,
		})
		expect(ran).toEqual(['wh-armed'])
		expect(db.selectCalls()).toBe(2)

		await store.flush({
			hasActiveCall: () => false,
			submit: () => Promise.resolve(),
			isUnavailable: () => false,
		})
		expect(db.selectCalls()).toBe(2)
	})
})
