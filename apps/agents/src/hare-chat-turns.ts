import { type TurnOrigin } from '@hare/kit'

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export interface HareTurnSummary {
	requestId: string
	versionId: string
	model: string
	answeredBy: string | null
	fallback: boolean
	status: string | null
	startedAt: number
	endedAt: number | null
	costMicroUsd: number
	origin: TurnOrigin
	structuredOutput: unknown
}

export interface HareTurnOutcomeRow {
	model: string
	answeredBy: string | null
	fallback: number
	costMicroUsd: number
}

/**
 * Durable Object SQLite store for turn execution ledger & billing metadata (`hare_turns`).
 */
export class HareTurnStore {
	readonly #sql: SqlExec
	#ready = false
	// Number of recordStart calls since the last sweep. A sweep is only skipped when no turn has
	// started since the previous one: recordStart is the only way an incomplete row appears, so
	// an unchanged count means no new incomplete row can exist. (onStart may run twice on one
	// instance if it throws after the first sweep, so the skip must not rely on a one-time flag.)
	#starts = 0
	#sweptStarts = -1

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_turns (
			request_id TEXT PRIMARY KEY, version_id TEXT NOT NULL, model TEXT NOT NULL,
			answered_by TEXT, fallback INTEGER NOT NULL DEFAULT 0, status TEXT,
			started_at INTEGER NOT NULL, ended_at INTEGER, cost_micro_usd INTEGER NOT NULL DEFAULT 0,
			origin TEXT NOT NULL DEFAULT 'user', structured_output TEXT, charge_seq INTEGER NOT NULL DEFAULT 0)`
		// Tables made before the ledger lack the cost column.
		const columns = new Set(
			this.#sql<{ name: string }>`PRAGMA table_info(hare_turns)`.map((c) => c.name),
		)
		if (!columns.has('cost_micro_usd'))
			void this.#sql`ALTER TABLE hare_turns ADD COLUMN cost_micro_usd INTEGER NOT NULL DEFAULT 0`
		if (!columns.has('origin'))
			void this.#sql`ALTER TABLE hare_turns ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'`
		if (!columns.has('structured_output'))
			void this.#sql`ALTER TABLE hare_turns ADD COLUMN structured_output TEXT`
		if (!columns.has('charge_seq'))
			void this.#sql`ALTER TABLE hare_turns ADD COLUMN charge_seq INTEGER NOT NULL DEFAULT 0`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_turns_started_at_idx
			ON hare_turns (started_at DESC)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_turns_incomplete_idx
			ON hare_turns (request_id) WHERE ended_at IS NULL`
		this.#ready = true
	}

	recordStart(input: {
		requestId: string
		versionId: string
		model: string
		origin: TurnOrigin
		startedAt?: number
	}) {
		this.ensureTable()
		this.#starts += 1
		void this
			.#sql`INSERT OR IGNORE INTO hare_turns (request_id, version_id, model, origin, started_at)
			VALUES (${input.requestId}, ${input.versionId}, ${input.model}, ${input.origin}, ${input.startedAt ?? Date.now()})`
	}

	recordAnsweredBy(requestId: string, answeredBy: string) {
		this.ensureTable()
		void this.#sql`UPDATE hare_turns SET answered_by = ${answeredBy},
			fallback = CASE WHEN model = ${answeredBy} THEN 0 ELSE 1 END
			WHERE request_id = ${requestId}`
	}

	recordEnd(input: {
		requestId: string
		status: string
		structuredJson: string | null
		endedAt?: number
	}) {
		this.ensureTable()
		const endedAt = input.endedAt ?? Date.now()
		if (input.structuredJson !== null) {
			void this.#sql`UPDATE hare_turns SET status = ${input.status}, ended_at = ${endedAt},
				structured_output = ${input.structuredJson}
				WHERE request_id = ${input.requestId}`
		} else {
			void this.#sql`UPDATE hare_turns SET status = ${input.status}, ended_at = ${endedAt}
				WHERE request_id = ${input.requestId}`
		}
	}

	addCost(requestId: string, amountMicroUsd: number) {
		this.ensureTable()
		void this.#sql`UPDATE hare_turns SET cost_micro_usd = cost_micro_usd + ${amountMicroUsd}
			WHERE request_id = ${requestId}`
	}

	nextChargeSeq(requestId: string): number | undefined {
		this.ensureTable()
		return this.#sql<{ charge_seq: number }>`UPDATE hare_turns SET charge_seq = charge_seq + 1
			WHERE request_id = ${requestId} RETURNING charge_seq`.at(0)?.charge_seq
	}

	sweepIncomplete(endedAt = Date.now()): string[] {
		this.ensureTable()
		if (this.#sweptStarts === this.#starts) return []
		const swept = this.#sql<{ requestId: string }>`UPDATE hare_turns
			SET status = 'interrupted', ended_at = ${endedAt} WHERE ended_at IS NULL
			RETURNING request_id AS requestId`.map((r) => r.requestId)
		this.#sweptStarts = this.#starts
		return swept
	}

	setStructuredOutput(requestId: string, outputJson: string) {
		this.ensureTable()
		void this.#sql`UPDATE hare_turns SET structured_output = ${outputJson}
			WHERE request_id = ${requestId}`
	}

	getOutcomeRow(requestId: string): HareTurnOutcomeRow | undefined {
		this.ensureTable()
		return this
			.#sql<HareTurnOutcomeRow>`SELECT model, answered_by AS answeredBy, fallback, cost_micro_usd AS costMicroUsd
			FROM hare_turns WHERE request_id = ${requestId} LIMIT 1`.at(0)
	}

	totalCost(): number {
		this.ensureTable()
		return (
			this.#sql<{
				cost: number
			}>`SELECT COALESCE(SUM(cost_micro_usd), 0) AS cost FROM hare_turns`.at(0)?.cost ?? 0
		)
	}

	list(limit = 20): HareTurnSummary[] {
		this.ensureTable()
		const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100)
		return this.#sql<{
			requestId: string
			versionId: string
			model: string
			answeredBy: string | null
			fallback: number
			status: string | null
			startedAt: number
			endedAt: number | null
			costMicroUsd: number
			origin: TurnOrigin
			structuredOutput: string | null
		}>`SELECT request_id AS requestId, version_id AS versionId, model, answered_by AS answeredBy,
			fallback, status, started_at AS startedAt, ended_at AS endedAt, cost_micro_usd AS costMicroUsd,
			origin, structured_output AS structuredOutput
			FROM hare_turns ORDER BY started_at DESC LIMIT ${n}`.map((t) => ({
			...t,
			fallback: t.fallback === 1,
			structuredOutput:
				t.structuredOutput !== null ? (JSON.parse(t.structuredOutput) as unknown) : null,
		}))
	}
}
