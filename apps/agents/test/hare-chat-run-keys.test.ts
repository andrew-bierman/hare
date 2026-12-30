import { describe, expect, it } from 'vitest'
import {
	HareRunKeyStore,
	MAX_STORED_RUN_KEYS,
	RUN_KEY_RETENTION_MS,
	type SqlExec,
} from '../src/hare-chat-run-keys'

function createFakeRunKeyStore() {
	let hasCreatedAtIndex = false
	let hasCompletedIndex = false
	let selectByKeyCalls = 0
	let offsetDeleteCalls = 0
	const rows = new Map<
		string,
		{ key: string; prompt: string; result: string | null; created_at: number }
	>()

	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE INDEX IF NOT EXISTS hare_run_keys_created_at_idx')) {
			hasCreatedAtIndex = true
			return []
		}
		if (query.includes('CREATE INDEX IF NOT EXISTS hare_run_keys_completed_created_at_idx')) {
			hasCompletedIndex = true
			return []
		}
		if (query.includes('CREATE TABLE')) return []
		if (query.includes('SELECT COUNT(*) AS total FROM hare_run_keys WHERE result IS NOT NULL')) {
			let total = 0
			for (const row of rows.values()) {
				if (row.result !== null) total += 1
			}
			return [{ total }]
		}
		if (query.includes('SELECT prompt, result FROM hare_run_keys')) {
			selectByKeyCalls += 1
			const row = rows.get(values[0] as string)
			return row ? [{ prompt: row.prompt, result: row.result }] : []
		}
		if (query.includes('INSERT OR IGNORE INTO hare_run_keys')) {
			const [key, prompt, created_at] = values as [string, string, number]
			if (!rows.has(key)) rows.set(key, { key, prompt, result: null, created_at })
			return []
		}
		if (query.includes('UPDATE hare_run_keys SET result')) {
			const [result, key] = values as [string, string]
			const row = rows.get(key)
			if (row) row.result = result
			return []
		}
		if (query.includes('DELETE FROM hare_run_keys') && query.includes('created_at <')) {
			const cutoff = values[0] as number
			for (const [key, row] of rows) {
				if (row.result !== null && row.created_at < cutoff) rows.delete(key)
			}
			return []
		}
		if (query.includes('DELETE FROM hare_run_keys') && query.includes('OFFSET')) {
			offsetDeleteCalls += 1
			const offset = values[0] as number
			const overflow = [...rows.values()]
				.filter((row) => row.result !== null)
				.sort((a, b) => b.created_at - a.created_at)
				.slice(offset)
			for (const row of overflow) rows.delete(row.key)
			return []
		}
		if (query.includes('DELETE FROM hare_run_keys WHERE key =')) {
			rows.delete(values[0] as string)
			return []
		}
		return []
	}) as SqlExec

	return {
		store: new HareRunKeyStore<{ ok: boolean; value?: string }>(sql),
		rows,
		hasCreatedAtIndex: () => hasCreatedAtIndex,
		hasCompletedIndex: () => hasCompletedIndex,
		selectByKeyCalls: () => selectByKeyCalls,
		offsetDeleteCalls: () => offsetDeleteCalls,
	}
}

describe('HareRunKeyStore', () => {
	it('deduplicates in-flight and cached runs, creates created_at index, rejects prompt conflicts, and supports release', async () => {
		const { store, hasCreatedAtIndex } = createFakeRunKeyStore()
		expect(store.lookupOrReserve('k1', 'prompt-a', 1)).toEqual({ kind: 'new' })
		expect(hasCreatedAtIndex()).toBe(true)
		expect(store.lookupOrReserve('k1', 'prompt-b', 2)).toEqual({ kind: 'conflict' })

		let resolveRun!: (v: { ok: boolean; value?: string }) => void
		const tracked = store.track(
			'k1',
			new Promise((resolve) => {
				resolveRun = resolve
			}),
		)
		const inFlight = store.lookupOrReserve('k1', 'prompt-a', 3)
		expect(inFlight.kind).toBe('running')
		resolveRun({ ok: true, value: 'done' })
		expect(await tracked).toEqual({ ok: true, value: 'done' })

		store.saveResult('k1', { ok: true, value: 'done' })
		expect(store.lookupOrReserve('k1', 'prompt-a', 4)).toEqual({
			kind: 'cached',
			outcome: { ok: true, value: 'done' },
		})

		store.release('k1')
		expect(store.lookupOrReserve('k1', 'prompt-a', 5)).toEqual({ kind: 'new' })
	})

	it('prunes expired completed keys and caps stored completed keys while keeping in-flight reservations', () => {
		const { store, rows } = createFakeRunKeyStore()
		const t0 = 1_000_000

		// Expired completed key vs pending reservation (`result = null`) at the same timestamp.
		store.lookupOrReserve('expired-done', 'p1', t0)
		store.saveResult('expired-done', { ok: true })
		store.lookupOrReserve('still-pending', 'p2', t0)

		const t1 = t0 + RUN_KEY_RETENTION_MS + 1
		store.lookupOrReserve('fresh', 'p3', t1)
		expect(rows.has('expired-done')).toBe(false)
		expect(rows.has('still-pending')).toBe(true)

		// Overflow completed keys beyond MAX_STORED_RUN_KEYS.
		for (let i = 0; i < MAX_STORED_RUN_KEYS + 5; i += 1) {
			const key = `cap-${i}`
			store.lookupOrReserve(key, key, t1 + i + 1)
			store.saveResult(key, { ok: true })
		}
		store.lookupOrReserve('trigger-cap', 'trigger-cap', t1 + MAX_STORED_RUN_KEYS + 10)
		const completedCount = [...rows.values()].filter((r) => r.result !== null).length
		expect(completedCount).toBe(MAX_STORED_RUN_KEYS)
		expect(rows.has('cap-0')).toBe(false)
		expect(rows.has(`cap-${MAX_STORED_RUN_KEYS + 4}`)).toBe(true)
	})

	it('recovers cleanly when a cached result row contains corrupted JSON', () => {
		const rows = new Map<
			string,
			{ key: string; prompt: string; result: string | null; created_at: number }
		>([['k-bad', { key: 'k-bad', prompt: 'prompt-a', result: '{not-valid-json', created_at: 1 }]])

		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
			const query = strings.join('?')
			if (query.includes('CREATE TABLE')) return []
			if (query.includes('SELECT prompt, result FROM hare_run_keys')) {
				const row = rows.get(values[0] as string)
				return row ? [{ prompt: row.prompt, result: row.result }] : []
			}
			if (query.includes('INSERT OR IGNORE INTO hare_run_keys')) {
				const [key, prompt, created_at] = values as [string, string, number]
				if (!rows.has(key)) rows.set(key, { key, prompt, result: null, created_at })
				return []
			}
			if (query.includes('DELETE FROM hare_run_keys WHERE key =')) {
				rows.delete(values[0] as string)
				return []
			}
			return []
		}) as SqlExec

		const store = new HareRunKeyStore<{ ok: boolean }>(sql)
		expect(store.lookupOrReserve('k-bad', 'prompt-a', 2)).toEqual({ kind: 'new' })
		expect(rows.get('k-bad')?.result).toBeNull()
	})

	it('prunes expired completed keys on the next reservation even within a second of the previous sweep', () => {
		const { store, rows } = createFakeRunKeyStore()
		const t0 = 1_000_000
		store.lookupOrReserve('expired-soon', 'p1', t0)
		store.saveResult('expired-soon', { ok: true })

		const beforeExpiry = t0 + RUN_KEY_RETENTION_MS - 100
		store.lookupOrReserve('before-expiry', 'p2', beforeExpiry)
		expect(rows.has('expired-soon')).toBe(true)

		store.lookupOrReserve('after-expiry', 'p3', beforeExpiry + 200)
		expect(rows.has('expired-soon')).toBe(false)
	})

	it('serves in-flight retries and conflicts from memory without SQLite SELECTs and skips OFFSET prunes under cap', async () => {
		const fx = createFakeRunKeyStore()
		expect(fx.store.lookupOrReserve('k-live', 'fp-1', 10_000)).toEqual({ kind: 'new' })
		expect(fx.hasCompletedIndex()).toBe(true)
		expect(fx.offsetDeleteCalls()).toBe(0)

		let finish!: (v: { ok: boolean }) => void
		const tracked = fx.store.track(
			'k-live',
			new Promise((resolve) => {
				finish = resolve
			}),
		)

		const selectsBeforeInFlight = fx.selectByKeyCalls()
		expect(fx.store.lookupOrReserve('k-live', 'fp-1', 10_050).kind).toBe('running')
		expect(fx.store.lookupOrReserve('k-live', 'fp-wrong', 10_060)).toEqual({ kind: 'conflict' })
		expect(fx.selectByKeyCalls()).toBe(selectsBeforeInFlight)

		finish({ ok: true })
		await tracked
		fx.store.saveResult('k-live', { ok: true })

		// Additional reserves well under MAX_STORED_RUN_KEYS issue zero OFFSET prune DELETEs.
		for (let i = 0; i < 20; i++) {
			fx.store.lookupOrReserve(`under-${i}`, `fp-${i}`, 10_100 + i)
			fx.store.saveResult(`under-${i}`, { ok: true })
		}
		expect(fx.offsetDeleteCalls()).toBe(0)
	})
})
