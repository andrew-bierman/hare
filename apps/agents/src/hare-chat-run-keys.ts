export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export type RunKeyLookup<TOutcome> =
	| { kind: 'conflict' }
	| { kind: 'cached'; outcome: TOutcome }
	| { kind: 'running'; promise: Promise<TOutcome> }
	| { kind: 'new' }

/** Retain completed idempotency keys for 24 hours, capped at 500 rows per DO SQLite table. */
export const RUN_KEY_RETENTION_MS = 24 * 60 * 60 * 1_000
export const MAX_STORED_RUN_KEYS = 500

/**
 * Durable Object SQLite + in-memory store for idempotent API run keys (`hare_run_keys`).
 */
export class HareRunKeyStore<TOutcome> {
	readonly #sql: SqlExec
	readonly #inFlight = new Map<string, Promise<TOutcome>>()
	readonly #pendingFingerprints = new Map<string, string>()
	#ready = false
	#completedCount: number | null = null
	#lastExpiredSweepAt: number | null = null

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_run_keys (
			key TEXT PRIMARY KEY, prompt TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_run_keys_created_at_idx
			ON hare_run_keys (created_at)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_run_keys_completed_created_at_idx
			ON hare_run_keys (created_at DESC) WHERE result IS NOT NULL`
		this.#ready = true
	}

	prune(now = Date.now()) {
		this.ensureTable()
		void this.#sql`DELETE FROM hare_run_keys
			WHERE result IS NOT NULL AND created_at < ${now - RUN_KEY_RETENTION_MS}`
		void this.#sql`DELETE FROM hare_run_keys
			WHERE key IN (
				SELECT key FROM hare_run_keys
				WHERE result IS NOT NULL
				ORDER BY created_at DESC
				LIMIT -1 OFFSET ${MAX_STORED_RUN_KEYS}
			)`
		this.#lastExpiredSweepAt = now
		this.#completedCount = null
	}

	#pruneOnReserve(now: number) {
		if (
			this.#lastExpiredSweepAt === null ||
			now < this.#lastExpiredSweepAt ||
			now - this.#lastExpiredSweepAt >= 1_000
		) {
			void this.#sql`DELETE FROM hare_run_keys
				WHERE result IS NOT NULL AND created_at < ${now - RUN_KEY_RETENTION_MS}`
			this.#lastExpiredSweepAt = now
		}
		if (this.#completedCount !== null && this.#completedCount <= MAX_STORED_RUN_KEYS) {
			return
		}
		const [countRow] = this.#sql<{ total?: number }>`
			SELECT COUNT(*) AS total FROM hare_run_keys WHERE result IS NOT NULL`
		const total = countRow?.total
		if (typeof total === 'number') {
			if (total <= MAX_STORED_RUN_KEYS) {
				this.#completedCount = total
				return
			}
			void this.#sql`DELETE FROM hare_run_keys
				WHERE key IN (
					SELECT key FROM hare_run_keys
					WHERE result IS NOT NULL
					ORDER BY created_at DESC
					LIMIT -1 OFFSET ${MAX_STORED_RUN_KEYS}
				)`
			this.#completedCount = MAX_STORED_RUN_KEYS
			return
		}
		void this.#sql`DELETE FROM hare_run_keys
			WHERE key IN (
				SELECT key FROM hare_run_keys
				WHERE result IS NOT NULL
				ORDER BY created_at DESC
				LIMIT -1 OFFSET ${MAX_STORED_RUN_KEYS}
			)`
	}

	lookupOrReserve(key: string, fingerprint: string, now = Date.now()): RunKeyLookup<TOutcome> {
		const running = this.#inFlight.get(key)
		const inFlightFingerprint = running ? this.#pendingFingerprints.get(key) : undefined
		if (running && inFlightFingerprint !== undefined) {
			return inFlightFingerprint !== fingerprint
				? { kind: 'conflict' }
				: { kind: 'running', promise: running }
		}
		this.ensureTable()
		const [known] = this.#sql<{ prompt: string; result: string | null }>`
			SELECT prompt, result FROM hare_run_keys WHERE key = ${key}`
		if (known && known.prompt !== fingerprint) {
			return { kind: 'conflict' }
		}
		if (known?.result) {
			try {
				return { kind: 'cached', outcome: JSON.parse(known.result) as TOutcome }
			} catch {
				// Corrupted cached JSON should not permanently brick this idempotency key.
				this.release(key)
			}
		}
		if (running) {
			this.#pendingFingerprints.set(key, fingerprint)
			return { kind: 'running', promise: running }
		}
		this.#pruneOnReserve(now)
		void this.#sql`INSERT OR IGNORE INTO hare_run_keys (key, prompt, created_at)
			VALUES (${key}, ${fingerprint}, ${now})`
		this.#pendingFingerprints.set(key, fingerprint)
		return { kind: 'new' }
	}

	track(key: string, run: Promise<TOutcome>): Promise<TOutcome> {
		const tracked = run.finally(() => {
			if (this.#inFlight.get(key) === tracked) {
				this.#inFlight.delete(key)
				this.#pendingFingerprints.delete(key)
			}
		})
		this.#inFlight.set(key, tracked)
		return tracked
	}

	saveResult(key: string, outcome: TOutcome) {
		this.ensureTable()
		void this.#sql`UPDATE hare_run_keys SET result = ${JSON.stringify(outcome)} WHERE key = ${key}`
		this.#inFlight.delete(key)
		this.#pendingFingerprints.delete(key)
		if (this.#completedCount !== null) {
			this.#completedCount += 1
		}
	}

	release(key: string) {
		this.ensureTable()
		void this.#sql`DELETE FROM hare_run_keys WHERE key = ${key}`
		this.#inFlight.delete(key)
		this.#pendingFingerprints.delete(key)
		this.#completedCount = null
	}
}
