/**
 * Raw history pager. Every public session read shows a compaction summary in
 * place of the rows it covers, so the app cannot scroll past a summary through
 * them. This walks `parent_id` back from the active leaf (the newest row), so
 * only the visible branch is returned, and joins rows split across
 * continuation chunks.
 *
 * The walk reads through a `HistoryStore`; `sqlHistoryStore` is the store over
 * the session's internal tables (`cf_agents_session_messages` and
 * `cf_agents_session_message_chunks`), which is why `agents` is pinned to an
 * exact version where it is used. Ported from Tern `src/agent/history.ts`.
 */
import type { UIMessage } from 'ai'
import type { Sql } from './sql'

export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 200
/** Id prefix of summary rows stored by `agents` releases before summaries became overlays. */
export const COMPACTION_PREFIX = 'compaction_'

export interface HistoryRow {
	id: string
	parentId: string | null
	/** The row's JSON, with any continuation chunks already joined. */
	content: string
}

export interface HistoryWindow {
	/** The starting row id (`before`'s parent when `before` is passed, or `leaf()` when omitted). */
	startId: string | null
	/** Prefetched rows keyed by message id, with continuation chunks already joined. */
	rows: ReadonlyMap<string, HistoryRow>
}

export interface HistoryStore {
	/** The newest row's id, or null for an empty thread. */
	leaf(): string | null
	row(id: string): HistoryRow | undefined
	/** When a row was written, in epoch milliseconds. */
	createdAt(id: string): number | undefined
	/** Optional batched timestamp lookup to avoid N+1 SQLite queries. */
	createdAtBatch?(ids: readonly string[]): Record<string, number>
	/** Optional single-query window prefetch to avoid N+1 SQLite parent-walk queries. */
	prefetchWindow?(request: { before?: string; limit: number }): HistoryWindow
}

export interface HistoryPageRequest {
	/** Return messages older than this message id; omit for the newest page. */
	before?: string
	/** At most this many messages. */
	limit?: number
}

export interface HistoryPage {
	/** Stored messages, newest first. */
	messages: UIMessage[]
	/** Pass as `before` for the next older page; null when nothing is older. */
	nextBefore: string | null
}

export function pageRawHistory(store: HistoryStore, request: HistoryPageRequest = {}): HistoryPage {
	const limit = Math.min(Math.max(Math.floor(request.limit ?? DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE)
	const prefetched = store.prefetchWindow?.({ before: request.before, limit })
	let next = prefetched
		? prefetched.startId
		: request.before
			? (store.row(request.before)?.parentId ?? null)
			: store.leaf()

	const readRow = (id: string): HistoryRow | undefined => prefetched?.rows.get(id) ?? store.row(id)

	const messages: UIMessage[] = []
	while (next && messages.length < limit) {
		const row = readRow(next)
		if (!row) break
		next = row.parentId
		// A summary row stored by an earlier release stands in for others; skip it.
		if (row.id.startsWith(COMPACTION_PREFIX)) continue
		const message = parse(row.content)
		if (message) messages.push(message)
	}

	const oldest = messages.at(-1)
	return { messages, nextBefore: next && oldest ? oldest.id : null }
}

function parse(json: string): UIMessage | null {
	try {
		const message = JSON.parse(json) as UIMessage
		return typeof message?.id === 'string' && Array.isArray(message.parts) ? message : null
	} catch {
		return null
	}
}

/** When each of the given stored messages was written; unknown ids are left out. */
export function messageTimes(
	store: Pick<HistoryStore, 'createdAt' | 'createdAtBatch'>,
	ids: readonly string[],
) {
	if (ids.length === 0) return {}
	if (store.createdAtBatch) return store.createdAtBatch(ids)
	const times: Record<string, number> = {}
	for (const id of ids) {
		const at = store.createdAt(id)
		if (typeof at === 'number') times[id] = at
	}
	return times
}

interface RawSessionMessageRow {
	id: string
	parent_id: string | null
	content: string
	content_chunks: number
}

function materializeWindowRows(
	sql: Sql,
	sessionId: string,
	rawRows: readonly RawSessionMessageRow[],
): Map<string, HistoryRow> {
	let chunkedIds: string[] | undefined
	for (const row of rawRows) {
		if (row.content_chunks > 0) {
			if (!chunkedIds) chunkedIds = []
			chunkedIds.push(row.id)
		}
	}

	let chunksById: Map<string, string[]> | undefined
	if (chunkedIds) {
		chunksById = new Map<string, string[]>()
		const chunkRows = sql<{ id: string; content: string }>`
			SELECT id, content FROM cf_agents_session_message_chunks
			WHERE session_id = ${sessionId}
				AND id IN (SELECT value FROM json_each(${JSON.stringify(chunkedIds)}))
			ORDER BY id ASC, idx ASC`
		for (const chunk of chunkRows) {
			const list = chunksById.get(chunk.id)
			if (list) list.push(chunk.content)
			else chunksById.set(chunk.id, [chunk.content])
		}
	}

	const rows = new Map<string, HistoryRow>()
	for (const row of rawRows) {
		const extra = chunksById?.get(row.id)
		rows.set(row.id, {
			id: row.id,
			parentId: row.parent_id,
			content: extra ? row.content + extra.join('') : row.content,
		})
	}
	return rows
}

/**
 * The store over a Durable Object's session tables, for one session.
 * Upstream gap (agents 0.37.1 / @cloudflare/think 0.26.0): public Session reads apply compaction
 * overlays (no Session.rawHistory() / includeCompacted option) and omit createdAt from
 * SessionMessage, SessionRowStat, and runtime SessionsCore.search() rows (SearchResult types it optional).
 */
export function sqlHistoryStore(sql: Sql, sessionId: string): HistoryStore {
	return {
		leaf() {
			const [leaf] = sql<{ id: string }>`
				SELECT id FROM cf_agents_session_messages
				WHERE session_id = ${sessionId} ORDER BY seq DESC LIMIT 1`
			return leaf?.id ?? null
		},
		row(id) {
			const [row] = sql<RawSessionMessageRow>`
				SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages
				WHERE session_id = ${sessionId} AND id = ${id}`
			if (!row) return undefined
			let content = row.content
			if (row.content_chunks > 0) {
				content += sql<{ content: string }>`
					SELECT content FROM cf_agents_session_message_chunks
					WHERE session_id = ${sessionId} AND id = ${id} ORDER BY idx ASC`
					.map((chunk) => chunk.content)
					.join('')
			}
			return { id: row.id, parentId: row.parent_id, content }
		},
		createdAt(id) {
			const [row] = sql<{ created_at: number }>`
				SELECT created_at FROM cf_agents_session_messages
				WHERE session_id = ${sessionId} AND id = ${id}`
			return typeof row?.created_at === 'number' ? row.created_at : undefined
		},
		createdAtBatch(ids) {
			const uniqueIds = [...new Set(ids)]
			if (uniqueIds.length === 0) return {}
			const found = sql<{ id: string; created_at: number }>`
				SELECT id, created_at FROM cf_agents_session_messages
				WHERE session_id = ${sessionId}
					AND id IN (SELECT value FROM json_each(${JSON.stringify(uniqueIds)}))`
			const times: Record<string, number> = {}
			for (const row of found) {
				if (typeof row.created_at === 'number') times[row.id] = row.created_at
			}
			return times
		},
		prefetchWindow({ before, limit }) {
			// Over-fetch slightly so skipped compaction rows or minor branches stay within one query.
			const fetchLimit = Math.min(limit + 8, MAX_PAGE_SIZE + 8)
			if (before === undefined) {
				const rawRows = sql<RawSessionMessageRow>`
					SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages
					WHERE session_id = ${sessionId} ORDER BY seq DESC LIMIT ${fetchLimit}`
				return {
					startId: rawRows[0]?.id ?? null,
					rows: materializeWindowRows(sql, sessionId, rawRows),
				}
			}
			const rawRows = sql<RawSessionMessageRow>`
				SELECT id, parent_id, content, content_chunks FROM cf_agents_session_messages
				WHERE session_id = ${sessionId}
					AND seq <= (
						SELECT seq FROM cf_agents_session_messages
						WHERE session_id = ${sessionId} AND id = ${before}
					)
				ORDER BY seq DESC LIMIT ${fetchLimit}`
			const rows = materializeWindowRows(sql, sessionId, rawRows)
			return {
				startId: rows.get(before)?.parentId ?? null,
				rows,
			}
		},
	}
}
