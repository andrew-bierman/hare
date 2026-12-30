/**
 * Full-text search over the whole thread, through the session's own search
 * (an FTS5 index the session builds on first use and keeps current). It reads
 * every stored message, including those a compaction summary stands in for.
 * The session matches the query as one phrase. Ported from Tern
 * `src/agent/search.ts`; message times come through a `HistoryStore`.
 */
import { type HistoryStore, messageTimes } from './history'

export const DEFAULT_SEARCH_LIMIT = 10
export const MAX_SEARCH_LIMIT = 50
const MAX_QUERY_CHARS = 200
/** Characters of context kept on each side of the hit in a snippet. */
const SNIPPET_CONTEXT = 80

export interface SearchableSession {
	search(
		query: string,
		options?: { limit?: number },
	): Promise<Array<{ id: string; role: string; content: string }>>
}

export interface HistoryMatch {
	id: string
	role: string
	/** When the message was stored, in epoch milliseconds; null if unknown. */
	createdAt: number | null
	/** A short window of the message's text around the match. */
	snippet: string
}

/** Best match first. Throws on an empty or overlong query and an invalid limit. */
export async function searchThread(
	session: SearchableSession,
	store: Pick<HistoryStore, 'createdAt' | 'createdAtBatch'>,
	query: unknown,
	limit: unknown = DEFAULT_SEARCH_LIMIT,
): Promise<HistoryMatch[]> {
	const text = typeof query === 'string' ? query.trim() : ''
	if (!text) throw new Error('Enter something to search for')
	if (text.length > MAX_QUERY_CHARS) {
		throw new Error(`A search is at most ${MAX_QUERY_CHARS} characters`)
	}
	const count = limit ?? DEFAULT_SEARCH_LIMIT
	if (
		typeof count !== 'number' ||
		!Number.isInteger(count) ||
		count < 1 ||
		count > MAX_SEARCH_LIMIT
	) {
		throw new Error(`The limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}`)
	}
	const results = await session.search(text, { limit: count })
	if (results.length === 0) return []
	const times = messageTimes(
		store,
		results.map((result) => result.id),
	)
	return results.map((result) => {
		// The stored row's time; the search result itself does not carry one.
		return {
			id: result.id,
			role: result.role,
			createdAt: times[result.id] ?? null,
			snippet: snippet(result.content, text),
		}
	})
}

/**
 * The text around the first place the query, or failing that one of its
 * words, appears. The index stems words, so a match can have no literal hit;
 * then the snippet is the text's start.
 */
export function snippet(content: string, query: string) {
	const flat = content.replace(/\s+/g, ' ').trim()
	const lower = flat.toLowerCase()
	const lowerQuery = query.toLowerCase()
	let at = lower.indexOf(lowerQuery)
	let length = query.length
	if (at < 0) {
		for (const word of lowerQuery.split(/\s+/)) {
			// A stemmed match shares at least the word's first few letters.
			const stem = word.slice(0, Math.max(3, word.length - 3))
			at = lower.indexOf(stem)
			if (at >= 0) {
				length = stem.length
				break
			}
		}
	}
	if (at < 0) {
		at = 0
		length = 0
	}
	const start = Math.max(0, at - SNIPPET_CONTEXT)
	const end = Math.min(flat.length, at + length + SNIPPET_CONTEXT)
	return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}
