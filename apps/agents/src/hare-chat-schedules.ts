import { type AgentDefinition } from '@hare/definition'
import {
	checkScheduleMinInterval,
	hasInlineTimezone,
	isIntervalScheduleExpression,
} from '@hare/kit'
import {
	type DeclaredScheduleContext,
	type DeclaredScheduleExpression,
	type DeclaredSchedules,
	declareSchedules,
	listDeclaredSchedules,
} from 'agents/internal'

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

const SCHEDULE_GROUP = 'hare'
const SCHEDULE_PROBE_GROUP = 'hare-validate'

export type ScheduleBackend = Parameters<typeof declareSchedules>[0]

export interface ScheduledTaskSummary {
	id: string
	name: string
	prompt: string
	schedule: string
	timezone: string | null
	enabled: boolean
	nextRunAt: number | null
	lastRunAt: number | null
	lastError: string | null
	workflow: string | null
}

function requireWorkflow(def: AgentDefinition, name: string) {
	const workflow = def.workflows.find((w) => w.name === name)
	if (!workflow) throw new Error(`This agent has no workflow named "${name}".`)
	return workflow
}

/**
 * Durable Object SQLite + Agents SDK Scheduler store for an agent's scheduled tasks (`hare_schedules`).
 */
export class HareScheduleStore {
	readonly #sql: SqlExec
	readonly #getScheduler: () => ScheduleBackend
	readonly #onRun: (id: string, ctx: DeclaredScheduleContext) => Promise<void>
	#tableReady = false

	constructor(options: {
		sql: SqlExec
		getScheduler: () => ScheduleBackend
		onRun: (id: string, ctx: DeclaredScheduleContext) => Promise<void>
	}) {
		this.#sql = options.sql
		this.#getScheduler = options.getScheduler
		this.#onRun = options.onRun
	}

	ensureTable() {
		if (this.#tableReady) return
		this.#sql`CREATE TABLE IF NOT EXISTS hare_schedules (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			prompt TEXT NOT NULL,
			schedule TEXT NOT NULL,
			timezone TEXT,
			enabled INTEGER NOT NULL DEFAULT 1,
			last_run_at INTEGER,
			last_error TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			workflow TEXT
		)`
		// Tables made before scheduled workflows lack the column.
		const columns = this.#sql<{ name: string }>`PRAGMA table_info(hare_schedules)`
		if (!columns.some((c) => c.name === 'workflow'))
			this.#sql`ALTER TABLE hare_schedules ADD COLUMN workflow TEXT`
		this.#sql`CREATE INDEX IF NOT EXISTS hare_schedules_enabled_idx
			ON hare_schedules (id) WHERE enabled = 1`
		this.#tableReady = true
	}

	#declaredSource(): DeclaredSchedules {
		this.ensureTable()
		const rows = this.#sql<{
			id: string
			schedule: string
			timezone: string | null
		}>`SELECT id, schedule, timezone FROM hare_schedules WHERE enabled = 1`
		const declared: DeclaredSchedules = {}
		for (const row of rows) {
			declared[row.id] = {
				schedule: row.schedule as DeclaredScheduleExpression,
				...(row.timezone ? { timezone: row.timezone } : {}),
				run: (ctx) => this.#onRun(row.id, ctx),
			}
		}
		return declared
	}

	async reconcile(defaultTimezone: string) {
		await declareSchedules(this.#getScheduler(), () => this.#declaredSource(), {
			group: SCHEDULE_GROUP,
			defaultTimezone,
		})
	}

	/**
	 * Re-arms the schedules when the agent wakes. Never throws and reads nothing from D1.
	 */
	async reconcileOnStart(defaultTimezone: string) {
		try {
			const [table] = this.#sql<{ name: string }>`
				SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hare_schedules'
			`
			if (!table) return
			const hasEnabled =
				this.#sql<{ hit: number }>`SELECT 1 AS hit FROM hare_schedules WHERE enabled = 1 LIMIT 1`
					.length > 0
			if (!hasEnabled) return
			try {
				await this.reconcile(defaultTimezone)
			} catch (error) {
				console.error('Reconciling scheduled tasks on start failed, checking each one', error)
				await this.#disableRejected(defaultTimezone)
				await this.reconcile(defaultTimezone).catch((again: unknown) => {
					const message = again instanceof Error ? again.message : String(again)
					this.#sql`UPDATE hare_schedules SET last_error = ${message} WHERE enabled = 1`
					throw again
				})
			}
		} catch (error) {
			console.error('Reconciling scheduled tasks on start failed', error)
		}
	}

	async #disableRejected(defaultTimezone: string) {
		const scheduler = this.#getScheduler()
		const problemWith = (row: { id: string; schedule: string; timezone: string | null }) =>
			declareSchedules(
				scheduler,
				{
					[row.id]: {
						schedule: row.schedule as DeclaredScheduleExpression,
						...(row.timezone ? { timezone: row.timezone } : {}),
						run: async () => {},
					},
				},
				{ group: SCHEDULE_PROBE_GROUP, defaultTimezone },
			).then(
				() => null,
				(error: unknown) => (error instanceof Error ? error.message : String(error)),
			)
		try {
			const controlFails = async () =>
				(await problemWith({ id: 'control', schedule: 'every 1 hour', timezone: null })) !== null
			if (await controlFails()) return
			const rows = this.#sql<{ id: string; schedule: string; timezone: string | null }>`
				SELECT id, schedule, timezone FROM hare_schedules WHERE enabled = 1`
			for (const row of rows) {
				const problem = await problemWith(row)
				if (problem === null) continue
				if (await controlFails()) return
				console.error(`Scheduled task ${row.id} disabled on start: ${problem}`)
				this.#sql`UPDATE hare_schedules SET enabled = 0,
					last_error = ${`Schedule disabled: ${problem}`}, updated_at = ${Date.now()}
					WHERE id = ${row.id}`
			}
		} finally {
			await declareSchedules(scheduler, {}, { group: SCHEDULE_PROBE_GROUP }).catch(
				(error: unknown) => console.error('Clearing the schedule check group failed', error),
			)
		}
	}

	#armedById() {
		const map = new Map<string, { nextRunAt: number; timezone?: string }>()
		for (const info of listDeclaredSchedules(this.#getScheduler())) {
			if (info.group !== SCHEDULE_GROUP) continue
			map.set(info.name, { nextRunAt: info.nextRunAt, timezone: info.timezone })
		}
		return map
	}

	#armedFor(id: string): { nextRunAt: number; timezone?: string } | undefined {
		for (const info of listDeclaredSchedules(this.#getScheduler())) {
			if (info.group === SCHEDULE_GROUP && info.name === id) {
				return { nextRunAt: info.nextRunAt, timezone: info.timezone }
			}
		}
		return undefined
	}

	list(): ScheduledTaskSummary[] {
		this.ensureTable()
		const armedById = this.#armedById()
		const rows = this.#sql<{
			id: string
			name: string
			prompt: string
			schedule: string
			timezone: string | null
			enabled: number
			lastRunAt: number | null
			lastError: string | null
			createdAt: number
			workflow: string | null
		}>`SELECT id, name, prompt, schedule, timezone, enabled, workflow,
			last_run_at AS lastRunAt, last_error AS lastError, created_at AS createdAt
			FROM hare_schedules`
		const entries = rows.map((r) => {
			const armed = r.enabled === 1 ? armedById.get(r.id) : undefined
			return {
				createdAt: r.createdAt,
				summary: {
					id: r.id,
					name: r.name,
					prompt: r.prompt,
					schedule: r.schedule,
					timezone: armed?.timezone ?? r.timezone,
					enabled: r.enabled === 1,
					nextRunAt: armed?.nextRunAt ?? null,
					lastRunAt: r.lastRunAt,
					lastError: r.lastError,
					workflow: r.workflow,
				},
			}
		})
		entries.sort((a, b) => {
			const nextA = a.summary.nextRunAt
			const nextB = b.summary.nextRunAt
			if (nextA === null && nextB !== null) return 1
			if (nextA !== null && nextB === null) return -1
			if (nextA !== null && nextB !== null && nextA !== nextB) return nextA - nextB
			return a.createdAt - b.createdAt
		})
		return entries.map((e) => e.summary)
	}

	async create(
		input: {
			name: string
			prompt: string
			schedule: string
			timezone?: string
			workflow?: string | null
		},
		def: AgentDefinition,
		role: string | null,
	): Promise<ScheduledTaskSummary> {
		if (role !== 'owner') throw new Error('Only the organization owner can add scheduled tasks.')
		if (!def.schedules.enabled) throw new Error('Scheduled tasks are turned off for this agent.')
		const name = input.name.trim()
		const prompt = input.prompt.trim()
		const schedule = input.schedule.trim()
		if (!name || name.length > 80)
			throw new Error('A schedule needs a name of at most 80 characters.')
		if (!prompt || prompt.length > 2000)
			throw new Error('A schedule needs a prompt of at most 2000 characters.')
		if (!schedule) throw new Error('A schedule expression is required.')
		const intervalProblem = checkScheduleMinInterval(schedule, def.schedules.minIntervalMinutes)
		if (intervalProblem) throw new Error(intervalProblem)
		const workflow = input.workflow ?? null
		if (workflow !== null) requireWorkflow(def, workflow)
		const timezone =
			isIntervalScheduleExpression(schedule) || hasInlineTimezone(schedule)
				? null
				: input.timezone?.trim() || def.timezone
		this.ensureTable()
		const count = this.#sql<{ n: number }>`SELECT COUNT(*) AS n FROM hare_schedules`.at(0)?.n ?? 0
		if (count >= def.schedules.maxPerAgent)
			throw new Error(`This agent already has ${def.schedules.maxPerAgent} scheduled tasks.`)
		const id = crypto.randomUUID()
		const now = Date.now()
		this
			.#sql`INSERT INTO hare_schedules (id, name, prompt, schedule, timezone, enabled, created_at, updated_at, workflow)
			VALUES (${id}, ${name}, ${prompt}, ${schedule}, ${timezone}, 1, ${now}, ${now}, ${workflow})`
		try {
			await this.reconcile(def.timezone)
		} catch (error) {
			this.#sql`DELETE FROM hare_schedules WHERE id = ${id}`
			throw error
		}
		const armed = this.#armedFor(id)
		return {
			id,
			name,
			prompt,
			schedule,
			timezone: armed?.timezone ?? timezone,
			enabled: true,
			nextRunAt: armed?.nextRunAt ?? null,
			lastRunAt: null,
			lastError: null,
			workflow,
		}
	}

	async update(
		input: {
			id: string
			name?: string
			prompt?: string
			schedule?: string
			timezone?: string
			enabled?: boolean
			workflow?: string | null
		},
		def: AgentDefinition,
		role: string | null,
	): Promise<ScheduledTaskSummary> {
		if (role !== 'owner') throw new Error('Only the organization owner can edit scheduled tasks.')
		this.ensureTable()
		const [row] = this.#sql<{
			id: string
			name: string
			prompt: string
			schedule: string
			timezone: string | null
			enabled: number
			lastRunAt: number | null
			lastError: string | null
			workflow: string | null
		}>`SELECT id, name, prompt, schedule, timezone, enabled, workflow,
			last_run_at AS lastRunAt, last_error AS lastError
			FROM hare_schedules WHERE id = ${input.id}`
		if (!row) throw new Error('No such scheduled task.')
		const name = input.name?.trim() ?? row.name
		const prompt = input.prompt?.trim() ?? row.prompt
		const schedule = input.schedule?.trim() ?? row.schedule
		const enabled = input.enabled ?? row.enabled === 1
		const workflow = input.workflow === undefined ? row.workflow : input.workflow
		if (!name || name.length > 80)
			throw new Error('A schedule needs a name of at least 1 and at most 80 characters.')
		if (!prompt || prompt.length > 2000)
			throw new Error('A schedule needs a prompt of at most 2000 characters.')
		if (!schedule) throw new Error('A schedule expression is required.')
		if (enabled) {
			if (!def.schedules.enabled) throw new Error('Scheduled tasks are turned off for this agent.')
			const intervalProblem = checkScheduleMinInterval(schedule, def.schedules.minIntervalMinutes)
			if (intervalProblem) throw new Error(intervalProblem)
		}
		if (workflow !== null && (workflow !== row.workflow || (enabled && row.enabled !== 1)))
			requireWorkflow(def, workflow)
		const timezone =
			isIntervalScheduleExpression(schedule) || hasInlineTimezone(schedule)
				? null
				: input.timezone !== undefined
					? input.timezone.trim() || def.timezone
					: row.timezone || def.timezone
		const rearmed =
			enabled &&
			(row.enabled !== 1 ||
				schedule !== row.schedule ||
				timezone !== row.timezone ||
				workflow !== row.workflow)
		const now = Date.now()
		this.#sql`UPDATE hare_schedules SET name = ${name}, prompt = ${prompt}, schedule = ${schedule},
			timezone = ${timezone}, enabled = ${enabled ? 1 : 0}, updated_at = ${now}, workflow = ${workflow}
			WHERE id = ${row.id}`
		try {
			await this.reconcile(def.timezone)
		} catch (error) {
			this.#sql`UPDATE hare_schedules SET name = ${row.name}, prompt = ${row.prompt},
				schedule = ${row.schedule}, timezone = ${row.timezone}, enabled = ${row.enabled},
				workflow = ${row.workflow}
				WHERE id = ${row.id}`
			throw error
		}
		if (rearmed) this.#sql`UPDATE hare_schedules SET last_error = NULL WHERE id = ${row.id}`
		const armed = enabled ? this.#armedFor(row.id) : undefined
		return {
			id: row.id,
			name,
			prompt,
			schedule,
			timezone: armed?.timezone ?? timezone,
			enabled,
			nextRunAt: armed?.nextRunAt ?? null,
			lastRunAt: row.lastRunAt,
			lastError: rearmed ? null : row.lastError,
			workflow,
		}
	}

	async delete(input: { id: string }, defaultTimezone: string, role: string | null) {
		if (role !== 'owner') throw new Error('Only the organization owner can delete scheduled tasks.')
		this.ensureTable()
		const deleted = this.#sql<{
			id: string
		}>`DELETE FROM hare_schedules WHERE id = ${input.id} RETURNING id`
		if (deleted.length === 0) throw new Error('No such scheduled task.')
		await this.reconcile(defaultTimezone)
		return { deleted: true }
	}
}
