import type { TurnOrigin } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import { HareTurnStore, type SqlExec } from '../src/hare-chat-turns'

function createFakeTurnStore() {
	const rows = new Map<
		string,
		{
			request_id: string
			version_id: string
			model: string
			answered_by: string | null
			fallback: number
			status: string | null
			started_at: number
			ended_at: number | null
			cost_micro_usd: number
			origin: TurnOrigin
			structured_output: string | null
			charge_seq: number
		}
	>()

	const indexes: string[] = []
	let sweepSqlCount = 0
	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE INDEX')) {
			indexes.push(query.replace(/\s+/g, ' ').trim())
			return []
		}
		if (query.includes('CREATE TABLE') || query.includes('ALTER TABLE')) return []
		if (query.includes('PRAGMA table_info')) {
			return [
				{ name: 'cost_micro_usd' },
				{ name: 'origin' },
				{ name: 'structured_output' },
				{ name: 'charge_seq' },
			]
		}
		if (query.includes('INSERT OR IGNORE INTO hare_turns')) {
			const [request_id, version_id, model, origin, started_at] = values as [
				string,
				string,
				string,
				TurnOrigin,
				number,
			]
			if (!rows.has(request_id)) {
				rows.set(request_id, {
					request_id,
					version_id,
					model,
					answered_by: null,
					fallback: 0,
					status: null,
					started_at,
					ended_at: null,
					cost_micro_usd: 0,
					origin,
					structured_output: null,
					charge_seq: 0,
				})
			}
			return []
		}
		if (query.includes('SET status = ?') && query.includes('ended_at = ?')) {
			const [status, ended_at, id] =
				values.length === 4
					? [values[0] as string, values[1] as number, values[3] as string]
					: [values[0] as string, values[1] as number, values[2] as string]
			const r = rows.get(id)
			if (r) {
				r.status = status
				r.ended_at = ended_at
			}
			return []
		}
		if (query.includes('SET cost_micro_usd = cost_micro_usd +')) {
			const [amount, id] = values as [number, string]
			const r = rows.get(id)
			if (r) r.cost_micro_usd += amount
			return []
		}
		if (query.includes('SET charge_seq = charge_seq + 1')) {
			const id = values[0] as string
			const r = rows.get(id)
			if (!r) return []
			r.charge_seq += 1
			return [{ charge_seq: r.charge_seq }]
		}
		if (query.includes("SET status = 'interrupted'")) {
			sweepSqlCount += 1
			const ended_at = values[0] as number
			const swept: Array<{ requestId: string }> = []
			for (const r of rows.values()) {
				if (r.ended_at === null) {
					r.status = 'interrupted'
					r.ended_at = ended_at
					swept.push({ requestId: r.request_id })
				}
			}
			return swept
		}
		if (query.includes('SUM(cost_micro_usd)')) {
			const cost = [...rows.values()].reduce((s, r) => s + r.cost_micro_usd, 0)
			return [{ cost }]
		}
		if (query.includes('ORDER BY started_at DESC')) {
			const limit = values[0] as number
			return [...rows.values()]
				.sort((a, b) => b.started_at - a.started_at)
				.slice(0, limit)
				.map((r) => ({
					requestId: r.request_id,
					versionId: r.version_id,
					model: r.model,
					answeredBy: r.answered_by,
					fallback: r.fallback,
					status: r.status,
					startedAt: r.started_at,
					endedAt: r.ended_at,
					costMicroUsd: r.cost_micro_usd,
					origin: r.origin,
					structuredOutput: r.structured_output,
				}))
		}
		return []
	}) as SqlExec

	return { store: new HareTurnStore(sql), indexes, getSweepSqlCount: () => sweepSqlCount }
}

describe('HareTurnStore', () => {
	it('records turns, creates started_at and incomplete indexes, accumulates costs, increments charge_seq, and sweeps incomplete turns', () => {
		const { store, indexes } = createFakeTurnStore()
		store.recordStart({
			requestId: 'req-1',
			versionId: 'v1',
			model: 'm1',
			origin: 'user',
			startedAt: 100,
		})
		store.addCost('req-1', 250)
		expect(store.nextChargeSeq('req-1')).toBe(1)
		expect(store.nextChargeSeq('missing')).toBeUndefined()
		expect(store.totalCost()).toBe(250)

		expect(store.sweepIncomplete(500)).toEqual(['req-1'])
		const list = store.list(10)
		expect(list).toHaveLength(1)
		expect(list[0]).toMatchObject({
			requestId: 'req-1',
			status: 'interrupted',
			endedAt: 500,
			costMicroUsd: 250,
			fallback: false,
		})
		expect(indexes).toEqual([
			'CREATE INDEX IF NOT EXISTS hare_turns_started_at_idx ON hare_turns (started_at DESC)',
			'CREATE INDEX IF NOT EXISTS hare_turns_incomplete_idx ON hare_turns (request_id) WHERE ended_at IS NULL',
		])
	})

	it('skips the sweep SQL only when no turn has started since the last sweep', () => {
		const { store, getSweepSqlCount } = createFakeTurnStore()
		// Cold wake sweeps once.
		expect(store.sweepIncomplete(100)).toEqual([])
		expect(getSweepSqlCount()).toBe(1)

		// A retry of onStart on the same instance (it threw after the first sweep) skips the SQL:
		// the first sweep already closed every incomplete row and no turn has started since.
		expect(store.sweepIncomplete(200)).toEqual([])
		expect(getSweepSqlCount()).toBe(1)

		// A turn that started and finished since the last sweep means a new incomplete row may
		// exist, so the next sweep runs again (and finds nothing).
		store.recordStart({
			requestId: 'req-done',
			versionId: 'v1',
			model: 'm1',
			origin: 'user',
			startedAt: 250,
		})
		store.recordEnd({
			requestId: 'req-done',
			status: 'completed',
			structuredJson: null,
			endedAt: 300,
		})
		expect(store.sweepIncomplete(350)).toEqual([])
		expect(getSweepSqlCount()).toBe(2)
	})

	it('sweeps a turn still in flight instead of skipping it', () => {
		const { store, getSweepSqlCount } = createFakeTurnStore()
		store.recordStart({
			requestId: 'req-live',
			versionId: 'v1',
			model: 'm1',
			origin: 'user',
			startedAt: 100,
		})
		// The turn has not ended, so the sweep must run and close its row.
		expect(store.sweepIncomplete(200)).toEqual(['req-live'])
		expect(getSweepSqlCount()).toBe(1)
		const [row] = store.list(10)
		expect(row).toMatchObject({ requestId: 'req-live', status: 'interrupted', endedAt: 200 })
	})
})
