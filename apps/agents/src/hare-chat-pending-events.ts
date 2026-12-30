export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export interface PendingEventMetadata {
	origin: 'event'
	webhookId: string
	receivedAt: number
}

export interface PendingEventItem {
	webhookId: string
	prompt: string
	metadata: PendingEventMetadata
}

function parsePendingEventMetadata(
	raw: string,
	webhookId: string,
	receivedAt: number,
): PendingEventMetadata {
	try {
		const parsed: unknown = JSON.parse(raw)
		if (
			parsed !== null &&
			typeof parsed === 'object' &&
			!Array.isArray(parsed) &&
			(parsed as { origin?: unknown }).origin === 'event'
		) {
			return parsed as PendingEventMetadata
		}
	} catch {
		// Fall back to reconstructed metadata below when stored JSON is malformed.
	}
	return { origin: 'event', webhookId, receivedAt }
}

/**
 * Durable Object SQLite store for webhook events held during an active voice call (`hare_pending_events`).
 */
export class HarePendingEventStore {
	readonly #sql: SqlExec
	#ready = false
	#hasHeldEvents: boolean | null = null
	#holdGeneration = 0

	constructor(sql: SqlExec) {
		this.#sql = sql
	}

	ensureTable() {
		if (this.#ready) return
		void this.#sql`CREATE TABLE IF NOT EXISTS hare_pending_events (
			webhook_id TEXT PRIMARY KEY,
			prompt TEXT NOT NULL,
			metadata TEXT NOT NULL,
			received_at INTEGER NOT NULL)`
		void this.#sql`CREATE INDEX IF NOT EXISTS hare_pending_events_received_at_idx
			ON hare_pending_events (received_at ASC)`
		this.#ready = true
	}

	hold(event: PendingEventItem & { receivedAt: number }) {
		this.ensureTable()
		this.#holdGeneration += 1
		this.#hasHeldEvents = true
		void this
			.#sql`INSERT OR IGNORE INTO hare_pending_events (webhook_id, prompt, metadata, received_at)
			VALUES (${event.webhookId}, ${event.prompt}, ${JSON.stringify(event.metadata)}, ${event.receivedAt})`
	}

	async flush(options: {
		hasActiveCall: () => boolean
		submit: (event: PendingEventItem) => Promise<void>
		isUnavailable: (error: unknown) => boolean
	}) {
		if (options.hasActiveCall() || this.#hasHeldEvents === false) return
		this.ensureTable()
		const generationAtRead = this.#holdGeneration
		const rows = this.#sql<{
			webhookId: string
			prompt: string
			metadata: string
			receivedAt: number
		}>`SELECT webhook_id AS webhookId, prompt, metadata, received_at AS receivedAt
			FROM hare_pending_events ORDER BY received_at ASC`
		if (rows.length === 0) {
			if (this.#holdGeneration === generationAtRead) this.#hasHeldEvents = false
			return
		}
		for (const row of rows) {
			if (options.hasActiveCall()) return
			const metadata = parsePendingEventMetadata(row.metadata, row.webhookId, row.receivedAt)
			try {
				await options.submit({
					webhookId: row.webhookId,
					prompt: row.prompt,
					metadata,
				})
				void this.#sql`DELETE FROM hare_pending_events WHERE webhook_id = ${row.webhookId}`
			} catch (error) {
				if (options.isUnavailable(error)) {
					const message = error instanceof Error ? error.message : String(error)
					console.warn(`Held webhook event ${row.webhookId} not run: ${message}`)
					void this.#sql`DELETE FROM hare_pending_events WHERE webhook_id = ${row.webhookId}`
					continue
				}
				throw error
			}
		}
		if (this.#holdGeneration === generationAtRead) {
			this.#hasHeldEvents = false
		}
	}
}
