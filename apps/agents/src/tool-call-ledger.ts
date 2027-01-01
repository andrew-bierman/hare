// The model's tool calls, written before they run, so a turn that is recovered after an interruption does
// not run one a second time. Think's repair only tells the model a cut-off call "may still have run", and
// nothing stops the model from making it again (#1116). Think's `action()` ledger covers only tools
// declared as actions and replays a key in every turn; codemode's log sees only the calls inside `execute`.
import { createHash } from 'node:crypto'
import type { SqlExec } from './hare-chat-turns'

const MAY_HAVE_RUN = {
	isError: true,
	error:
		'Not run again: this exact call was started before the turn was interrupted and no result was recorded, so it may have run. Say so, and ask the person before trying it again.',
}

const KEEP_MS = 24 * 60 * 60 * 1000

interface Call {
	/** The user message being answered: an approval continues its reply in a new turn. */
	message: string
	/** The turn's operation id, which a recovered turn keeps. */
	turn: string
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

	#table() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_tool_calls (
			message TEXT NOT NULL, turn TEXT NOT NULL, tool_call_id TEXT NOT NULL, tool TEXT NOT NULL, input_hash TEXT NOT NULL,
			instance TEXT NOT NULL, finished INTEGER NOT NULL DEFAULT 0, output TEXT,
			interrupted INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL)`
		this.#ready = true
	}

	/**
	 * Records a call that is about to run, or returns what to answer instead of running it: the same call
	 * was made for this message before an interruption.
	 */
	start({ message, turn, toolCallId, tool, input }: Call): { output: unknown } | undefined {
		this.#table()
		const hash = createHash('sha256').update(stableJson(input)).digest('hex')
		// A running call of another instance was cut off, whether or not recovery has said so yet. The same
		// id again is that call itself being driven, such as after an approval.
		const [before] = this.#sql<{ finished: number; output: string | null }>`
			SELECT finished, output FROM hare_tool_calls
			WHERE message = ${message} AND tool = ${tool} AND input_hash = ${hash}
				AND (interrupted = 1 OR (finished = 0 AND instance <> ${this.#instance} AND tool_call_id <> ${toolCallId}))
			ORDER BY finished DESC LIMIT 1`
		if (before)
			return { output: before.finished ? JSON.parse(before.output ?? 'null') : MAY_HAVE_RUN }
		const now = Date.now()
		void this.#sql`DELETE FROM hare_tool_calls WHERE started_at < ${now - KEEP_MS}`
		void this.#sql`
			INSERT INTO hare_tool_calls (message, turn, tool_call_id, tool, input_hash, instance, started_at)
			VALUES (${message}, ${turn}, ${toolCallId}, ${tool}, ${hash}, ${this.#instance}, ${now})`
		return undefined
	}

	/** Keeps a finished call's result. A call already marked interrupted stays unfinished: it was cut off. */
	finish(turn: string, toolCallId: string, output: unknown) {
		this.#table()
		void this.#sql`
			UPDATE hare_tool_calls SET finished = 1, output = ${JSON.stringify(output) ?? 'null'}
			WHERE turn = ${turn} AND tool_call_id = ${toolCallId} AND interrupted = 0`
	}

	/** From here on, a call already made for this message is not run again. */
	interrupted(message: string) {
		this.#table()
		void this.#sql`UPDATE hare_tool_calls SET interrupted = 1 WHERE message = ${message}`
	}

	/** A reply the person asked for afresh, such as a regenerate: its calls are new ones. */
	startOver(message: string, turn: string) {
		this.#table()
		void this.#sql`DELETE FROM hare_tool_calls WHERE message = ${message} AND turn <> ${turn}`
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
