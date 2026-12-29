import { describe, expect, it } from 'vitest'
import { HareRunKeyStore, type SqlExec } from '../src/hare-chat-run-keys'

function createFakeRunKeyStore() {
	const rows = new Map<
		string,
		{ key: string; prompt: string; result: string | null; created_at: number }
	>()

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
		if (query.includes('UPDATE hare_run_keys SET result')) {
			const [result, key] = values as [string, string]
			const row = rows.get(key)
			if (row) row.result = result
			return []
		}
		if (query.includes('DELETE FROM hare_run_keys')) {
			rows.delete(values[0] as string)
			return []
		}
		return []
	}) as SqlExec

	return new HareRunKeyStore<{ ok: boolean; value?: string }>(sql)
}

describe('HareRunKeyStore', () => {
	it('deduplicates in-flight and cached runs, rejects prompt conflicts, and supports release', async () => {
		const store = createFakeRunKeyStore()
		expect(store.lookupOrReserve('k1', 'prompt-a', 1)).toEqual({ kind: 'new' })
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
			if (query.includes('DELETE FROM hare_run_keys')) {
				rows.delete(values[0] as string)
				return []
			}
			return []
		}) as SqlExec

		const store = new HareRunKeyStore<{ ok: boolean }>(sql)
		expect(store.lookupOrReserve('k-bad', 'prompt-a', 2)).toEqual({ kind: 'new' })
		expect(rows.get('k-bad')?.result).toBeNull()
	})
})
