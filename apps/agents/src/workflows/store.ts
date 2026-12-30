// Workflow run state in the member's own HareChat SQLite. Every write is synchronous, repeatable (a Workflow
// replays its steps) and never moves a finished run or step back.
import type {
	WorkflowRunStatus,
	WorkflowRunSummary,
	WorkflowRunTrigger,
	WorkflowRunView,
	WorkflowStep,
	WorkflowStepStatus,
} from '@hare/definition'

export type Sql = <T = Record<string, string | number | boolean | null>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

const FINISHED_RUNS_KEPT = 100

export interface RunOwner {
	orgId: string
	agentId: string
	userId: string
}

export interface RunRow extends RunOwner {
	runId: string
	workflow: string
	trigger: WorkflowRunTrigger
	input: string
	idempotencyKey: string | null
	status: WorkflowRunStatus
	error: string | null
	createdAt: number
	endedAt: number | null
	/** When the Workflow instance behind the run was last known to be alive. */
	checkedAt: number
}

export interface StepRow {
	stepId: string
	type: WorkflowStep['type']
	/** The agent an agent step runs. */
	agentId: string | null
	status: WorkflowStepStatus
	text: string | null
	outputJson: string | null
	error: string | null
	costMicroUsd: number
	startedAt: number | null
	endedAt: number | null
	/** An answered approval whose event has not reached the Workflow instance yet. */
	eventPending: number
}

export interface StepEnd {
	status: 'completed' | 'skipped' | 'failed' | 'cancelled'
	text?: string | null
	outputJson?: string | null
	error?: string | null
	costMicroUsd?: number
}

function parseStepOutput(outputJson: string | null): unknown {
	if (outputJson === null) return null
	try {
		return JSON.parse(outputJson) as unknown
	} catch {
		return null
	}
}

export class WorkflowRunStore {
	#ready = false
	readonly #rawSql: Sql

	constructor(sql: Sql) {
		this.#rawSql = sql
	}

	/** The tagged template, once the tables exist. */
	get #sql(): Sql {
		if (!this.#ready) {
			this.#rawSql`CREATE TABLE IF NOT EXISTS hare_workflow_runs (
				run_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, agent_id TEXT NOT NULL, user_id TEXT NOT NULL,
				workflow TEXT NOT NULL, trigger_kind TEXT NOT NULL, input TEXT NOT NULL, idempotency_key TEXT UNIQUE,
				status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, ended_at INTEGER,
				checked_at INTEGER NOT NULL)`
			this.#rawSql`CREATE TABLE IF NOT EXISTS hare_workflow_steps (
				run_id TEXT NOT NULL, step_id TEXT NOT NULL, position INTEGER NOT NULL, type TEXT NOT NULL,
				agent_id TEXT, status TEXT NOT NULL, text TEXT, output_json TEXT, error TEXT,
				cost_micro_usd INTEGER NOT NULL DEFAULT 0, started_at INTEGER, ended_at INTEGER,
				event_pending INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (run_id, step_id))`
			this.#rawSql`CREATE INDEX IF NOT EXISTS hare_workflow_runs_active_idx
				ON hare_workflow_runs (created_at DESC) WHERE ended_at IS NULL`
			this.#rawSql`CREATE INDEX IF NOT EXISTS hare_workflow_runs_created_idx
				ON hare_workflow_runs (created_at DESC)`
			this.#rawSql`CREATE INDEX IF NOT EXISTS hare_workflow_runs_ended_idx
				ON hare_workflow_runs (created_at DESC) WHERE ended_at IS NOT NULL`
			this.#ready = true
		}
		return this.#rawSql
	}

	insert(options: {
		runId: string
		owner: RunOwner
		workflow: string
		trigger: WorkflowRunTrigger
		input: string
		idempotencyKey: string | null
		steps: WorkflowStep[]
	}) {
		const { runId, owner, workflow, trigger, input, idempotencyKey, steps } = options
		const now = Date.now()
		this.#sql`INSERT INTO hare_workflow_runs
			(run_id, org_id, agent_id, user_id, workflow, trigger_kind, input, idempotency_key, status,
				created_at, checked_at)
			VALUES (${runId}, ${owner.orgId}, ${owner.agentId}, ${owner.userId}, ${workflow}, ${trigger}, ${input},
				${idempotencyKey}, 'queued', ${now}, ${now})`
		steps.forEach((step, position) => {
			const agentId = step.type === 'agent' ? (step.agentId ?? owner.agentId) : null
			this.#sql`INSERT INTO hare_workflow_steps (run_id, step_id, position, type, agent_id, status)
				VALUES (${runId}, ${step.id}, ${position}, ${step.type}, ${agentId}, 'pending')`
		})
	}

	run(runId: string): RunRow | undefined {
		return this.#runs(this.#sql`SELECT * FROM hare_workflow_runs WHERE run_id = ${runId}`)[0]
	}

	runByKey(key: string): RunRow | undefined {
		return this.#runs(this.#sql`SELECT * FROM hare_workflow_runs WHERE idempotency_key = ${key}`)[0]
	}

	active(): RunRow[] {
		return this.#runs(this.#sql`SELECT * FROM hare_workflow_runs WHERE ended_at IS NULL`)
	}

	recent(limit: number): RunRow[] {
		return this.#runs(
			this
				.#sql`SELECT * FROM hare_workflow_runs ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`,
		)
	}

	#runs(rows: Record<string, unknown>[]): RunRow[] {
		return rows.map((r) => ({
			runId: r.run_id as string,
			orgId: r.org_id as string,
			agentId: r.agent_id as string,
			userId: r.user_id as string,
			workflow: r.workflow as string,
			trigger: r.trigger_kind as WorkflowRunTrigger,
			input: r.input as string,
			idempotencyKey: r.idempotency_key as string | null,
			status: r.status as WorkflowRunStatus,
			error: r.error as string | null,
			createdAt: r.created_at as number,
			endedAt: r.ended_at as number | null,
			checkedAt: r.checked_at as number,
		}))
	}

	steps(runId: string): StepRow[] {
		return this.#sql<StepRow>`SELECT step_id AS stepId, type, agent_id AS agentId, status, text,
			output_json AS outputJson, error, cost_micro_usd AS costMicroUsd, started_at AS startedAt,
			ended_at AS endedAt, event_pending AS eventPending
			FROM hare_workflow_steps WHERE run_id = ${runId} ORDER BY position`
	}

	step(runId: string, stepId: string): StepRow | undefined {
		return this.#sql<StepRow>`SELECT step_id AS stepId, type, agent_id AS agentId, status, text,
			output_json AS outputJson, error, cost_micro_usd AS costMicroUsd, started_at AS startedAt,
			ended_at AS endedAt, event_pending AS eventPending
			FROM hare_workflow_steps WHERE run_id = ${runId} AND step_id = ${stepId} LIMIT 1`[0]
	}

	/** Narrow projection of running steps (avoids reading text/output_json blobs when stopping a run). */
	runningSteps(runId: string): Array<{ stepId: string; agentId: string | null }> {
		return this.#sql<{ stepId: string; agentId: string | null }>`SELECT step_id AS stepId,
			agent_id AS agentId FROM hare_workflow_steps
			WHERE run_id = ${runId} AND status = 'running'`
	}

	/** Narrow projection of steps whose turn may still need stopping after failure/cancellation. */
	unfinishedStoppedSteps(
		runId: string,
		since: number,
	): Array<{ stepId: string; agentId: string | null }> {
		return this.#sql<{ stepId: string; agentId: string | null }>`SELECT step_id AS stepId,
			agent_id AS agentId FROM hare_workflow_steps
			WHERE run_id = ${runId} AND started_at IS NOT NULL AND ended_at IS NOT NULL
			AND ended_at >= ${since} AND status != 'completed'`
	}

	/** Narrow projection of approval steps with undelivered decision events. */
	pendingEventStepIds(runId: string): string[] {
		return this.#sql<{ stepId: string }>`SELECT step_id AS stepId FROM hare_workflow_steps
			WHERE run_id = ${runId} AND event_pending = 1`.map((r) => r.stepId)
	}

	/** Marks a step under way. The caller has checked that its run is active. */
	begin(options: {
		runId: string
		stepId: string
		status: 'running' | 'waiting'
		text: string | null
	}) {
		const { runId, stepId, status, text } = options
		const now = Date.now()
		this.#sql`UPDATE hare_workflow_steps SET status = ${status}, text = ${text}, started_at = ${now}
			WHERE run_id = ${runId} AND step_id = ${stepId} AND status = 'pending'`
		this.#sql`UPDATE hare_workflow_runs SET status = 'running', checked_at = ${now}
			WHERE run_id = ${runId} AND ended_at IS NULL`
	}

	/** Ends a step once; false when it, or its run, had already ended. */
	endStep(options: { runId: string; stepId: string; end: StepEnd; eventPending?: boolean }) {
		const { runId, stepId, end, eventPending = false } = options
		return (
			this.#sql`UPDATE hare_workflow_steps SET status = ${end.status}, text = ${end.text ?? null},
				output_json = ${end.outputJson ?? null}, error = ${end.error ?? null},
				cost_micro_usd = MAX(cost_micro_usd, ${end.costMicroUsd ?? 0}), ended_at = ${Date.now()},
				event_pending = ${eventPending ? 1 : 0}
				WHERE run_id = ${runId} AND step_id = ${stepId} AND ended_at IS NULL
				AND EXISTS (SELECT 1 FROM hare_workflow_runs r WHERE r.run_id = ${runId} AND r.ended_at IS NULL)
				RETURNING step_id`.length > 0
		)
	}

	/** Spend found after a step ended (a stopped turn settles late). */
	raiseStepCost(options: { runId: string; stepId: string; costMicroUsd: number }) {
		const { runId, stepId, costMicroUsd } = options
		this.#sql`UPDATE hare_workflow_steps SET cost_micro_usd = MAX(cost_micro_usd, ${costMicroUsd})
			WHERE run_id = ${runId} AND step_id = ${stepId}`
	}

	eventDelivered(runId: string, stepId: string) {
		this.#sql`UPDATE hare_workflow_steps SET event_pending = 0
			WHERE run_id = ${runId} AND step_id = ${stepId}`
	}

	/** Ends a run once, cancelling the steps that had not ended; false when it had already ended. */
	endRun(options: {
		runId: string
		status: 'completed' | 'failed' | 'cancelled'
		error?: string | null
		/** Frees the idempotency key, for a run that never started. */
		releaseKey?: boolean
	}) {
		const { runId, status, error = null, releaseKey = false } = options
		const now = Date.now()
		const ended = this.#sql`UPDATE hare_workflow_runs SET status = ${status}, error = ${error},
			ended_at = ${now}, idempotency_key = CASE WHEN ${releaseKey ? 1 : 0} = 1 THEN NULL ELSE idempotency_key END
			WHERE run_id = ${runId} AND ended_at IS NULL RETURNING run_id`
		if (ended.length === 0) return false
		this
			.#sql`UPDATE hare_workflow_steps SET status = 'cancelled', ended_at = ${now}, event_pending = 0
			WHERE run_id = ${runId} AND ended_at IS NULL`
		return true
	}

	checked(runId: string, at = Date.now()) {
		this.#sql`UPDATE hare_workflow_runs SET checked_at = ${at} WHERE run_id = ${runId}`
	}

	/** Deletes finished runs past the newest 100 and returns their ids. */
	prune(): string[] {
		const old = this.#sql<{ run_id: string }>`SELECT run_id FROM hare_workflow_runs
			WHERE ended_at IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ${FINISHED_RUNS_KEPT}`
		if (old.length === 0) return []
		// Common case: prune() runs on each insert, so at most one finished run ages out at a time.
		if (old.length === 1) {
			const id = old[0]!.run_id
			this.#sql`DELETE FROM hare_workflow_steps WHERE run_id = ${id}`
			this.#sql`DELETE FROM hare_workflow_runs WHERE run_id = ${id}`
			return [id]
		}
		this.#sql`DELETE FROM hare_workflow_steps WHERE run_id IN (
			SELECT run_id FROM hare_workflow_runs
			WHERE ended_at IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ${FINISHED_RUNS_KEPT}
		)`
		this.#sql`DELETE FROM hare_workflow_runs WHERE run_id IN (
			SELECT run_id FROM hare_workflow_runs
			WHERE ended_at IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ${FINISHED_RUNS_KEPT}
		)`
		return old.map((r) => r.run_id)
	}

	/** Fetches up to `limit` recent run summaries in a single SQLite query (eliminates N+1 step reads). */
	recentSummaries(limit: number): WorkflowRunSummary[] {
		const rows = this.#sql<{
			runId: string
			agentId: string
			workflow: string
			trigger: WorkflowRunTrigger
			status: WorkflowRunStatus
			error: string | null
			createdAt: number
			endedAt: number | null
			costMicroUsd: number
			hasWaiting: number
			hasRunning: number
		}>`SELECT r.run_id AS runId, r.agent_id AS agentId, r.workflow, r.trigger_kind AS trigger,
			r.status, r.error, r.created_at AS createdAt, r.ended_at AS endedAt,
			COALESCE(SUM(s.cost_micro_usd), 0) AS costMicroUsd,
			COALESCE(MAX(CASE WHEN s.status = 'waiting' THEN 1 ELSE 0 END), 0) AS hasWaiting,
			COALESCE(MAX(CASE WHEN s.status = 'running' THEN 1 ELSE 0 END), 0) AS hasRunning
			FROM (
				SELECT rowid AS row_num, run_id, agent_id, workflow, trigger_kind, status, error, created_at, ended_at
				FROM hare_workflow_runs
				ORDER BY created_at DESC, rowid DESC
				LIMIT ${limit}
			) r
			LEFT JOIN hare_workflow_steps s ON s.run_id = r.run_id
			GROUP BY r.run_id
			ORDER BY r.created_at DESC, r.row_num DESC`
		return rows.map((r) => ({
			runId: r.runId,
			agentId: r.agentId,
			workflow: r.workflow,
			trigger: r.trigger,
			status:
				r.status === 'running' && r.hasWaiting === 1 && r.hasRunning === 0 ? 'waiting' : r.status,
			error: r.error,
			costMicroUsd: r.costMicroUsd,
			createdAt: r.createdAt,
			endedAt: r.endedAt,
		}))
	}

	summary(run: RunRow, steps = this.steps(run.runId)): WorkflowRunSummary {
		let hasWaiting = false
		let hasRunning = false
		let costMicroUsd = 0
		for (const s of steps) {
			if (s.status === 'waiting') hasWaiting = true
			else if (s.status === 'running') hasRunning = true
			costMicroUsd += s.costMicroUsd
		}
		return {
			runId: run.runId,
			agentId: run.agentId,
			workflow: run.workflow,
			trigger: run.trigger,
			status: run.status === 'running' && hasWaiting && !hasRunning ? 'waiting' : run.status,
			error: run.error,
			costMicroUsd,
			createdAt: run.createdAt,
			endedAt: run.endedAt,
		}
	}

	view(run: RunRow): WorkflowRunView {
		const steps = this.steps(run.runId)
		return {
			...this.summary(run, steps),
			input: run.input,
			steps: steps.map((s) => ({
				id: s.stepId,
				type: s.type,
				status: s.status,
				text: s.text,
				output: parseStepOutput(s.outputJson),
				error: s.error,
				costMicroUsd: s.costMicroUsd,
				startedAt: s.startedAt,
				endedAt: s.endedAt,
			})),
		}
	}
}
