import { describe, expect, it, vi } from 'vitest'
import type { Db } from '../src/index'
import { RUN_STALE_MS, startAgentRun, tidyAgentRuns, updateAgentRun } from '../src/runs'

describe('data/runs', () => {
	it('startAgentRun inserts and reopens existing runs on conflict', async () => {
		const onConflictDoUpdate = vi.fn(async () => {})
		const values = vi.fn(() => ({ onConflictDoUpdate }))
		const insert = vi.fn(() => ({ values }))
		const db = { insert } as unknown as Db
		const at = new Date(1_700_000_000_000)

		await startAgentRun(db, {
			id: 'run-1',
			orgId: 'org-1',
			agentId: 'ag-1',
			trigger: 'chat',
			model: 'anthropic/claude-sonnet-4-5',
			at,
		})

		expect(values).toHaveBeenCalledWith({
			id: 'run-1',
			organizationId: 'org-1',
			agentId: 'ag-1',
			trigger: 'chat',
			model: 'anthropic/claude-sonnet-4-5',
			startedAt: at,
			updatedAt: at,
		})
		expect(onConflictDoUpdate).toHaveBeenCalledWith(
			expect.objectContaining({
				set: { status: 'running', endedAt: null, updatedAt: at },
			}),
		)
	})

	it('updateAgentRun aggregates duplicate tools into a single multi-row upsert batch', async () => {
		const batch = vi.fn(async () => [])
		const setRun = vi.fn(() => ({ where: vi.fn(() => 'run-update') }))
		const onConflictTool = vi.fn(() => 'tool-upsert')
		const valuesTool = vi.fn(() => ({ onConflictDoUpdate: onConflictTool }))

		const db = {
			update: vi.fn(() => ({ set: setRun })),
			insert: vi.fn(() => ({ values: valuesTool })),
			batch,
		} as unknown as Db

		const at = new Date(1_700_000_005_000)
		await updateAgentRun(db, {
			id: 'run-1',
			at,
			inputTokens: 120,
			outputTokens: 45,
			tools: [
				{ server: '', tool: 'search_web', calls: 2, failures: 0 },
				{ server: 'github', tool: 'get_issue', calls: 1, failures: 1 },
				{ server: '', tool: 'search_web', calls: 1, failures: 1 },
			],
			status: 'completed',
		})

		expect(setRun).toHaveBeenCalledWith(
			expect.objectContaining({
				updatedAt: at,
				status: 'completed',
				endedAt: at,
			}),
		)
		expect(valuesTool).toHaveBeenCalledTimes(1)
		expect(valuesTool).toHaveBeenCalledWith([
			{ runId: 'run-1', server: '', tool: 'search_web', calls: 3, failures: 1 },
			{ runId: 'run-1', server: 'github', tool: 'get_issue', calls: 1, failures: 1 },
		])
		expect(batch).toHaveBeenCalledWith(['run-update', 'tool-upsert'])
	})

	it('updateAgentRun runs a single direct update without batching when tools is empty', async () => {
		const batch = vi.fn(async () => [])
		const where = vi.fn(async () => {})
		const setRun = vi.fn(() => ({ where }))
		const insert = vi.fn()

		const db = {
			update: vi.fn(() => ({ set: setRun })),
			insert,
			batch,
		} as unknown as Db

		const at = new Date(1_700_000_009_000)
		await updateAgentRun(db, {
			id: 'run-2',
			at,
			inputTokens: 50,
			outputTokens: 20,
		})

		expect(where).toHaveBeenCalledTimes(1)
		expect(insert).not.toHaveBeenCalled()
		expect(batch).not.toHaveBeenCalled()
	})

	it('tidyAgentRuns batches stale-run interruption and expired-run deletion', async () => {
		const batch = vi.fn(async () => [])
		const setStale = vi.fn(() => ({ where: vi.fn(() => 'mark-interrupted') }))
		const deleteWhere = vi.fn(() => 'prune-old')

		const db = {
			update: vi.fn(() => ({ set: setStale })),
			delete: vi.fn(() => ({ where: deleteWhere })),
			batch,
		} as unknown as Db

		expect(RUN_STALE_MS).toBe(60 * 60 * 1000)
		await tidyAgentRuns(db, 1_700_000_000_000)
		expect(batch).toHaveBeenCalledWith(['mark-interrupted', 'prune-old'])
	})
})
