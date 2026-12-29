export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export type RunKeyLookup<TOutcome> =
	| { kind: 'conflict' }
	| { kind: 'cached'; outcome: TOutcome }
	| { kind: 'running'; promise: Promise<TOutcome> }
	| { kind: 'new' }

/**
 * Durable Object SQLite + in-memory store for idempotent API run keys (`hare_run_keys`).
 */
export class HareRunKeyStore<TOutcome> {
	readonly #sql: SqlExec
	readonly #inFlight = new Map<string, Promise<TOutcome>>()
	#ready = false

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		this.#sql`CREATE TABLE IF NOT EXISTS hare_run_keys (
			key TEXT PRIMARY KEY, prompt TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL)`
		this.#ready = true
	}

	lookupOrReserve(key: string, fingerprint: string, now = Date.now()): RunKeyLookup<TOutcome> {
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
		const running = this.#inFlight.get(key)
		if (running) {
			return { kind: 'running', promise: running }
		}
		this.#sql`INSERT OR IGNORE INTO hare_run_keys (key, prompt, created_at)
			VALUES (${key}, ${fingerprint}, ${now})`
		return { kind: 'new' }
	}

	track(key: string, run: Promise<TOutcome>): Promise<TOutcome> {
		const tracked = run.finally(() => this.#inFlight.delete(key))
		this.#inFlight.set(key, tracked)
		return tracked
	}

	saveResult(key: string, outcome: TOutcome) {
		this.ensureTable()
		this.#sql`UPDATE hare_run_keys SET result = ${JSON.stringify(outcome)} WHERE key = ${key}`
	}

	release(key: string) {
		this.ensureTable()
		this.#sql`DELETE FROM hare_run_keys WHERE key = ${key}`
	}
}
