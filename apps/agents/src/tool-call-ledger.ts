// The model's tool calls, written under the reply that made them before they run and again when they finish, so a
// reply that is recovered after an interruption does not run one a second time (#1116).
//
// The repeat is a new call with a new id, so it is known by its tool and input. What the record covers
// is told by the turns that ran, never by the thread: approvals and live calls both change its shape.
// Replies are numbered. A turn run again keeps its operation id, an approval continues the reply in a
// turn marked as a continuation, and any other turn starts a new reply. A code run paused for approval
// can be approved after newer replies, so its reply's record is kept, and the turn that continues it
// goes back to that reply.
//
// Think's `action()` ledger keys a call by its id, which the repeat does not share, and covers only tools
// declared as actions; codemode's log sees only the calls inside `execute`.
import { createHash } from 'node:crypto'
import type { SqlExec } from './hare-chat-turns'
import { describeError } from './describe-error'

export const OUTCOME_UNKNOWN = {
	isError: true,
	error:
		'Not run again: this exact call was started before the reply was interrupted and never finished, so its outcome is unknown and it may have run. Say so, and ask the person before trying it again.',
}

/** The operation id Think gives the turn that continues a decided run, followed by the execution id. */
const DECIDED = 'decision-continue:'

/** The turn that continues a code run once a person decides on it. */
export const decidedTurnId = (executionId: string) => `${DECIDED}${executionId}`

/** The longest result kept, as JSON: well inside what one SQLite row holds, at any encoding. */
const MAX_OUTPUT_CHARS = 512_000

const RESULT_NOT_KEPT = {
	note: 'Not run again: this exact call already finished before the reply was interrupted, and its result was too large or unreadable to keep.',
}

interface Call {
	toolCallId: string
	tool: string
	input: unknown
}

interface Replies {
	turn: string
	/** The reply the running turn belongs to. */
	reply: number
	/** The newest reply's number. */
	latest: number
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
			reply INTEGER NOT NULL, tool_call_id TEXT NOT NULL, tool TEXT NOT NULL,
			input_hash TEXT NOT NULL, instance TEXT NOT NULL, finished INTEGER NOT NULL DEFAULT 0,
			output TEXT, interrupted INTEGER NOT NULL DEFAULT 0)`
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_replies (
			id INTEGER PRIMARY KEY CHECK (id = 1), turn TEXT NOT NULL, reply INTEGER NOT NULL,
			latest INTEGER NOT NULL)`
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_paused_runs (
			execution_id TEXT PRIMARY KEY, reply INTEGER NOT NULL, resumed INTEGER NOT NULL DEFAULT 0)`
		this.#ready = true
	}

	#replies(): Replies {
		this.#tables()
		const [row] = this.#sql<Replies & Record<string, string | number>>`
			SELECT turn, reply, latest FROM hare_replies`
		return row ?? { turn: '', reply: 0, latest: 0 }
	}

	#save({ turn, reply, latest }: Replies) {
		void this.#sql`INSERT OR REPLACE INTO hare_replies (id, turn, reply, latest)
			VALUES (1, ${turn}, ${reply}, ${latest})`
	}

	/** Goes back to the reply of the paused run this turn continues, if it continues one. */
	#resume(turn: string) {
		if (!turn.startsWith(DECIDED)) return false
		const id = turn.slice(DECIDED.length)
		const replies = this.#replies()
		const [paused] = this.#sql<{ reply: number }>`
			SELECT reply FROM hare_paused_runs WHERE execution_id = ${id}`
		if (!paused) return false
		void this.#sql`UPDATE hare_paused_runs SET resumed = 1 WHERE execution_id = ${id}`
		this.#save({ ...replies, turn, reply: paused.reply })
		return true
	}

	/**
	 * Notes the turn about to run, by its operation id. A new reply, such as to a new message or a
	 * regenerate, makes new calls. What earlier replies recorded goes, unless a paused run can resume one.
	 */
	begin(turn: string, continuation: boolean) {
		this.#tables()
		if (this.#resume(turn)) return
		const replies = this.#replies()
		if (replies.turn === turn) return
		if (continuation) return this.#save({ ...replies, turn })
		const reply = replies.latest + 1
		this.#save({ turn, reply, latest: reply })
		void this.#sql`DELETE FROM hare_paused_runs WHERE resumed = 1`
		void this.#sql`DELETE FROM hare_tool_calls
			WHERE reply <> ${reply} AND reply NOT IN (SELECT reply FROM hare_paused_runs)`
	}

	/**
	 * Records a call that is about to run, or returns what to answer instead of running it: this reply
	 * made the same call before it was interrupted.
	 */
	start({ toolCallId, tool, input }: Call): { output: unknown } | undefined {
		const { reply } = this.#replies()
		const hash = createHash('sha256').update(stableJson(input)).digest('hex')
		// An unfinished call of another instance was cut off, whether or not recovery has said so yet. The
		// same id again is that call itself being driven, such as after an approval.
		const [before] = this.#sql<{ finished: number; output: string | null }>`
			SELECT finished, output FROM hare_tool_calls
			WHERE reply = ${reply} AND tool = ${tool} AND input_hash = ${hash}
				AND (interrupted = 1 OR (finished = 0 AND instance <> ${this.#instance} AND tool_call_id <> ${toolCallId}))
			ORDER BY finished DESC LIMIT 1`
		if (before) {
			if (!before.finished) return { output: OUTCOME_UNKNOWN }
			return { output: before.output === null ? RESULT_NOT_KEPT : JSON.parse(before.output) }
		}
		void this.#sql`
			INSERT INTO hare_tool_calls (reply, tool_call_id, tool, input_hash, instance)
			VALUES (${reply}, ${toolCallId}, ${tool}, ${hash}, ${this.#instance})`
		return undefined
	}

	/**
	 * Keeps a finished call's result. A call already marked interrupted stays unfinished: it was cut off.
	 * Never throws: the call has happened, and one left unfinished is only reported as outcome unknown.
	 */
	finish(toolCallId: string, output: unknown) {
		try {
			const { reply } = this.#replies()
			const paused = output as { status?: unknown; executionId?: unknown } | null | undefined
			if (paused?.status === 'paused' && typeof paused.executionId === 'string')
				void this.#sql`INSERT OR REPLACE INTO hare_paused_runs (execution_id, reply)
					VALUES (${paused.executionId}, ${reply})`
			void this.#sql`
				UPDATE hare_tool_calls SET finished = 1, output = ${keptJson(output)}
				WHERE reply = ${reply} AND tool_call_id = ${toolCallId} AND interrupted = 0`
		} catch (error) {
			console.error('Recording a finished tool call failed', describeError(error))
		}
	}

	/** A paused run that will never continue its reply, such as one rejected without continuing. */
	forget(executionId: string) {
		this.#tables()
		void this.#sql`DELETE FROM hare_paused_runs WHERE execution_id = ${executionId}`
	}

	/** From here on, a call the turn's reply has already made is not run again. */
	interrupted(turn: string) {
		this.#tables()
		this.#resume(turn)
		void this.#sql`UPDATE hare_tool_calls SET interrupted = 1
			WHERE reply = ${this.#replies().reply}`
	}
}

/** The result as JSON, or null when it is too large or cannot be written as JSON. */
function keptJson(output: unknown) {
	try {
		const json = JSON.stringify(output) ?? 'null'
		return json.length > MAX_OUTPUT_CHARS ? null : json
	} catch {
		return null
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
