import { AgentDefinitionV1 } from '@hare/definition'
import { declareSchedules } from 'agents/internal'
import { describe, expect, it, vi } from 'vitest'
import { HareScheduleStore, type ScheduleBackend, type SqlExec } from '../src/hare-chat-schedules'
import { captureLogs, OUTSIDE_DESCRIBED, outsideError } from './outside-error'

vi.mock('agents/internal', () => ({
	declareSchedules: vi.fn(async () => {}),
	listDeclaredSchedules: vi.fn(() => []),
}))

function createFakeScheduleStore() {
	const rows = new Map<
		string,
		{
			id: string
			name: string
			prompt: string
			schedule: string
			timezone: string | null
			enabled: number
			last_run_at: number | null
			last_error: string | null
			created_at: number
			updated_at: number
			workflow: string | null
		}
	>()

	let hasEnabledIndex = false
	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE INDEX IF NOT EXISTS hare_schedules_enabled_idx')) {
			hasEnabledIndex = true
			return []
		}
		if (query.includes('CREATE TABLE') || query.includes('ALTER TABLE')) return []
		if (query.includes('PRAGMA table_info')) return [{ name: 'workflow' }]
		if (query.includes('COUNT(*)')) return [{ n: rows.size }]
		if (query.includes('INSERT INTO hare_schedules')) {
			const [id, name, prompt, schedule, timezone, enabled, created_at, updated_at, workflow] =
				values as [
					string,
					string,
					string,
					string,
					string | null,
					number,
					number,
					number,
					string | null,
				]
			rows.set(id, {
				id,
				name,
				prompt,
				schedule,
				timezone,
				enabled,
				last_run_at: null,
				last_error: null,
				created_at,
				updated_at,
				workflow,
			})
			return []
		}
		if (query.includes('DELETE FROM hare_schedules')) {
			rows.delete(values[0] as string)
			return []
		}
		if (query.includes('WHERE id =')) {
			const id = values[values.length - 1] as string
			const r = rows.get(id)
			if (!r) return []
			if (query.includes('UPDATE hare_schedules')) {
				const [name, prompt, schedule, timezone, enabled, updated_at, workflow] = values as [
					string,
					string,
					string,
					string | null,
					number,
					number,
					string | null,
				]
				rows.set(id, { ...r, name, prompt, schedule, timezone, enabled, updated_at, workflow })
				return []
			}
			return [
				{
					id: r.id,
					name: r.name,
					prompt: r.prompt,
					schedule: r.schedule,
					timezone: r.timezone,
					enabled: r.enabled,
					lastRunAt: r.last_run_at,
					lastError: r.last_error,
					workflow: r.workflow,
				},
			]
		}
		if (query.includes('FROM hare_schedules')) {
			return [...rows.values()].map((r) => ({
				id: r.id,
				name: r.name,
				prompt: r.prompt,
				schedule: r.schedule,
				timezone: r.timezone,
				enabled: r.enabled,
				lastRunAt: r.last_run_at,
				lastError: r.last_error,
				createdAt: r.created_at,
				workflow: r.workflow,
			}))
		}
		return []
	}) as SqlExec

	return {
		store: new HareScheduleStore({
			sql,
			getScheduler: () => ({}) as unknown as ScheduleBackend,
			onRun: async () => {},
		}),
		hasEnabledIndex: () => hasEnabledIndex,
	}
}

describe('HareScheduleStore', () => {
	it('enforces owner role, creates enabled partial index, and creates/updates/deletes tasks', async () => {
		const { store, hasEnabledIndex } = createFakeScheduleStore()
		const def = AgentDefinitionV1.parse({
			name: 'Test',
			description: 'Test agent',
			model: { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
			instructions: 'Test instructions',
		})
		def.schedules.enabled = true

		await expect(
			store.create(
				{ name: 'Daily', prompt: 'Summarize', schedule: 'every day at 09:00' },
				def,
				'member',
			),
		).rejects.toThrow('Only the organization owner')

		const created = await store.create(
			{ name: 'Daily', prompt: 'Summarize', schedule: 'every day at 09:00' },
			def,
			'owner',
		)
		expect(created.enabled).toBe(true)
		expect(hasEnabledIndex()).toBe(true)
		expect(store.list()).toHaveLength(1)

		const updated = await store.update({ id: created.id, enabled: false }, def, 'owner')
		expect(updated.enabled).toBe(false)

		expect(await store.delete({ id: created.id }, def.timezone, 'owner')).toEqual({ deleted: true })
		expect(store.list()).toHaveLength(0)
	})

	it('describes a schedule refused on start, and keeps the whole reason for the owner', async () => {
		const saved: unknown[] = []
		const store = new HareScheduleStore({
			sql: ((strings: TemplateStringsArray, ...values: unknown[]) => {
				const query = strings.join('?')
				if (query.includes('UPDATE')) saved.push(...values)
				if (query.includes('sqlite_master')) return [{ name: 'hare_schedules' }]
				if (query.includes('AS hit')) return [{ hit: 1 }]
				if (query.includes('PRAGMA')) return [{ name: 'workflow' }]
				return query.includes('SELECT')
					? [{ id: 'task-1', name: 'Daily', schedule: 'every 1 day', timezone: null, enabled: 1 }]
					: []
			}) as SqlExec,
			getScheduler: () => ({}) as unknown as ScheduleBackend,
			onRun: async () => {},
		})
		// Everything is refused but the control, and clearing the check group fails too.
		vi.mocked(declareSchedules).mockImplementation(async (_scheduler, schedules) => {
			if (!('control' in schedules)) throw outsideError()
			return undefined as never
		})
		const logs = captureLogs()
		try {
			await store.reconcileOnStart('UTC')
		} finally {
			logs.restore()
			vi.mocked(declareSchedules).mockImplementation(async () => undefined as never)
		}
		for (const message of [
			'Reconciling scheduled tasks on start failed, checking each one',
			'Scheduled task task-1 disabled on start',
			'Clearing the schedule check group failed',
			'Reconciling scheduled tasks on start failed',
		])
			expect(logs.line(message)[1]).toEqual(OUTSIDE_DESCRIBED)
		expect(saved).toContain(`Schedule disabled: ${outsideError().message}`)
		expect(saved).toContain(outsideError().message)
	})
})
