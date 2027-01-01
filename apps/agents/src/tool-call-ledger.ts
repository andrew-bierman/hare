// The model's tool calls of the current reply, written before they run and again when they finish, so a
// reply that is recovered after an interruption does not run one a second time (#1116).
//
// The repeat is a new call with a new id, so it is known by its tool and input. What the record covers
// is told by the turns that ran, never by the thread: approvals and live calls both change its shape.
// A turn run again keeps its operation id, an approval continues the reply in a turn marked as a
// continuation, and any other turn starts a new reply.
//
// Think's `action()` ledger keys a call by its id, which the repeat does not share, and covers only tools
// declared as actions; codemode's log sees only the calls inside `execute`.
import { createHash } from 'node:crypto'
import type { SqlExec } from './hare-chat-turns'

const OUTCOME_UNKNOWN = {
	isError: true,
	error:
		'Not run again: this exact call was started before the reply was interrupted and never finished, so its outcome is unknown and it may have run. Say so, and ask the person before trying it again.',
}

interface Call {
	toolCallId: string
	tool: string
	input: unknown
}

export class ToolCallLedger {
	readonly #sql: SqlExec
	/** Tells this instance's calls from those of one that was evicted with them still running. */
	readonly #instance = crypto.randomUUID()
	#ready = false

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	#tables() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_tool_calls (
			tool_call_id TEXT NOT NULL, tool TEXT NOT NULL, input_hash TEXT NOT NULL,
			instance TEXT NOT NULL, finished INTEGER NOT NULL DEFAULT 0, output TEXT,
			interrupted INTEGER NOT NULL DEFAULT 0)`
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_reply (
			id INTEGER PRIMARY KEY CHECK (id = 1), turn TEXT NOT NULL)`
		this.#ready = true
	}

	/**
	 * Notes the turn about to run, by its operation id. A new reply, such as to a new message or a
	 * regenerate, makes new calls, so the record of the last one goes.
	 */
	begin(turn: string, continuation: boolean) {
		this.#tables()
		const [last] = this.#sql<{ turn: string }>`SELECT turn FROM hare_reply`
		if (last?.turn === turn) return
		if (!continuation) void this.#sql`DELETE FROM hare_tool_calls`
		void this.#sql`INSERT OR REPLACE INTO hare_reply (id, turn) VALUES (1, ${turn})`
	}

	/**
	 * Records a call that is about to run, or returns what to answer instead of running it: this reply
	 * made the same call before it was interrupted.
	 */
	start({ toolCallId, tool, input }: Call): { output: unknown } | undefined {
		this.#tables()
		const hash = createHash('sha256').update(stableJson(input)).digest('hex')
		// An unfinished call of another instance was cut off, whether or not recovery has said so yet. The
		// same id again is that call itself being driven, such as after an approval.
		const [before] = this.#sql<{ finished: number; output: string | null }>`
			SELECT finished, output FROM hare_tool_calls
			WHERE tool = ${tool} AND input_hash = ${hash}
				AND (interrupted = 1 OR (finished = 0 AND instance <> ${this.#instance} AND tool_call_id <> ${toolCallId}))
			ORDER BY finished DESC LIMIT 1`
		if (before)
			return { output: before.finished ? JSON.parse(before.output ?? 'null') : OUTCOME_UNKNOWN }
		void this.#sql`
			INSERT INTO hare_tool_calls (tool_call_id, tool, input_hash, instance)
			VALUES (${toolCallId}, ${tool}, ${hash}, ${this.#instance})`
		return undefined
	}

	/** Keeps a finished call's result. A call already marked interrupted stays unfinished: it was cut off. */
	finish(toolCallId: string, output: unknown) {
		this.#tables()
		void this.#sql`
			UPDATE hare_tool_calls SET finished = 1, output = ${JSON.stringify(output) ?? 'null'}
			WHERE tool_call_id = ${toolCallId} AND interrupted = 0`
	}

	/** From here on, a call this reply has already made is not run again. */
	interrupted() {
		this.#tables()
		void this.#sql`UPDATE hare_tool_calls SET interrupted = 1`
	}
}

/** JSON with object keys in order, so the same input reads the same however the model wrote it. */
function stableJson(value: unknown): string {
	return (
		JSON.stringify(value, (_key, v) =>
			v && typeof v === 'object' && !Array.isArray(v)
				? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
				: v,
		) ?? 'null'
	)
}
