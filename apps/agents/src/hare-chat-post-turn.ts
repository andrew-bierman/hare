import { createDb, notifyUser } from '@hare/data'
import { mcpUrlProblem } from '@hare/definition'

export interface PushNotification {
	title: string
	previewText: string | null
	url: string
}

const POST_TURN_PUSH_TIMEOUT_MS = 10_000
/** Maximum retained post-turn error rows per DO SQLite table (matches `list()` max limit). */
export const MAX_STORED_POST_TURN_ERRORS = 100
/** A failure older than this is no longer news; the Worker logs keep it. */
export const POST_TURN_ERROR_TTL_MS = 24 * 60 * 60 * 1000
/** Tells open clients that rows were removed, so they read the list again. */
const CLEARED_FRAME = JSON.stringify({ type: 'hare_post_turn_errors_cleared' })

export type PostTurnErrorKind = 'compaction' | 'push' | 'hook'

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export interface VapidConfig {
	publicKey?: string
	privateKey?: string
	subject?: string
}

/**
 * Durable Object SQLite store for post-turn background failures (`hare_post_turn_errors`).
 */
export class HarePostTurnErrorStore {
	readonly #sql: SqlExec
	readonly #broadcast: (message: string) => void
	#ready = false

	constructor(options: { sql: SqlExec; broadcast: (message: string) => void }) {
		this.#sql = options.sql
		this.#broadcast = options.broadcast
	}

	ensureTable() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_post_turn_errors (
			id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, message TEXT NOT NULL,
			created_at INTEGER NOT NULL)`
		this.#ready = true
	}

	report(kind: PostTurnErrorKind, error: unknown) {
		const message = error instanceof Error ? error.message : String(error)
		// The name and message as their own argument: an error object alone logs only its stack.
		if (kind === 'compaction') console.error('Session compaction failed', message, error)
		else if (kind === 'push') console.error('Push notification failed', error)
		else console.error('Post-turn hook failed', error)
		const createdAt = Date.now()
		try {
			this.ensureTable()
			const [inserted] = this.#sql<{ id?: number }>`
				INSERT INTO hare_post_turn_errors (kind, message, created_at)
				VALUES (${kind}, ${message}, ${createdAt})
				RETURNING id`
			const insertedId = inserted?.id
			if (typeof insertedId === 'number') {
				if (insertedId > MAX_STORED_POST_TURN_ERRORS) {
					void this.#sql`DELETE FROM hare_post_turn_errors
						WHERE id <= ${insertedId - MAX_STORED_POST_TURN_ERRORS}`
				}
			} else {
				void this.#sql`DELETE FROM hare_post_turn_errors
					WHERE id <= (SELECT COALESCE(MAX(id), 0) - ${MAX_STORED_POST_TURN_ERRORS} FROM hare_post_turn_errors)`
			}
		} catch (recordError) {
			console.error('Post-turn failure could not be recorded', recordError)
		}
		try {
			this.#broadcast(JSON.stringify({ type: 'hare_post_turn_error', kind, message, createdAt }))
		} catch (broadcastError) {
			console.error('Post-turn failure could not be broadcast', broadcastError)
		}
	}

	list(limit = 20): Array<{ kind: PostTurnErrorKind; message: string; createdAt: number }> {
		this.ensureTable()
		const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100)
		const since = Date.now() - POST_TURN_ERROR_TTL_MS
		return this.#sql<{ kind: PostTurnErrorKind; message: string; createdAt: number }>`
			SELECT kind, message, created_at AS createdAt FROM hare_post_turn_errors
			WHERE created_at > ${since} ORDER BY id DESC LIMIT ${n}`
	}

	/**
	 * Removes the failures recorded up to `upTo`, so one that lands after the member looked still shows.
	 * Without a `kind` it removes every kind.
	 */
	dismiss(upTo: number, kind?: PostTurnErrorKind) {
		if (!Number.isFinite(upTo)) return
		this.ensureTable()
		const only = kind ?? null
		void this.#sql`DELETE FROM hare_post_turn_errors
			WHERE created_at <= ${upTo} AND (${only} IS NULL OR kind = ${only})`
		this.#broadcast(CLEARED_FRAME)
	}

	/** A task that has now succeeded leaves nothing to report. Never throws into the task's path. */
	resolve(kind: PostTurnErrorKind) {
		try {
			this.ensureTable()
			const gone = this.#sql`DELETE FROM hare_post_turn_errors WHERE kind = ${kind} RETURNING id`
			if (gone.length > 0) this.#broadcast(CLEARED_FRAME)
		} catch (error) {
			console.error('Post-turn failures could not be cleared', error)
		}
	}
}

/**
 * Sends a Web Push notification with per-request timeout and endpoint SSRF validation.
 */
export async function deliverBoundedPush(options: {
	db: D1Database
	userId: string
	notification: PushNotification
	vapid: VapidConfig
	hareHosts: string[]
	pushFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
	onFailure: (error: unknown) => void
}) {
	const failures: unknown[] = []
	const boundedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const controller = new AbortController()
		const timeoutError = new Error(
			`Push notification timed out after ${POST_TURN_PUSH_TIMEOUT_MS}ms`,
		)
		let timer: ReturnType<typeof setTimeout> | undefined
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				controller.abort(timeoutError)
				reject(timeoutError)
			}, POST_TURN_PUSH_TIMEOUT_MS)
		})
		try {
			const response = await Promise.race([
				options.pushFetch(input, { ...init, signal: controller.signal }),
				timeout,
			])
			if (!response.ok && response.status !== 404 && response.status !== 410) {
				failures.push(new Error(`Push endpoint returned ${response.status}`))
			}
			return response
		} catch (error) {
			failures.push(error)
			throw error
		} finally {
			if (timer !== undefined) clearTimeout(timer)
		}
	}
	try {
		await notifyUser({
			db: createDb(options.db),
			userId: options.userId,
			...options.notification,
			vapidPublicKey: options.vapid.publicKey!,
			vapidPrivateKey: options.vapid.privateKey!,
			vapidSubject: options.vapid.subject!,
			allowEndpoint: (endpoint) =>
				mcpUrlProblem(endpoint, { hareHosts: options.hareHosts }) === null,
			fetch: boundedFetch,
		})
	} catch (error) {
		failures.push(error)
	}
	for (const failure of failures) options.onFailure(failure)
}
