// Pure frame parsing, deduplication, and query validation for post-turn errors and thread history search.
import type { PostTurnErrorKind, PostTurnErrorRow } from './hare-chat'

export const POST_TURN_ERROR_FRAME = 'hare_post_turn_error'
export const MAX_THREAD_SEARCH_CHARS = 200

const VALID_KINDS = new Set<string>(['compaction', 'push', 'hook'])

/** Parses a live `hare_post_turn_error` WebSocket frame, or returns null for any other frame. */
export function postTurnErrorFromFrame(data: unknown): PostTurnErrorRow | null {
	if (typeof data !== 'string' || !data.includes(POST_TURN_ERROR_FRAME)) return null
	try {
		const frame = JSON.parse(data) as {
			type?: unknown
			kind?: unknown
			message?: unknown
			createdAt?: unknown
		}
		if (frame.type !== POST_TURN_ERROR_FRAME) return null
		if (typeof frame.kind !== 'string' || !VALID_KINDS.has(frame.kind)) return null
		if (typeof frame.message !== 'string' || !frame.message.trim()) return null
		if (typeof frame.createdAt !== 'number' || !Number.isFinite(frame.createdAt)) return null
		return {
			kind: frame.kind as PostTurnErrorKind,
			message: frame.message.trim(),
			createdAt: frame.createdAt,
		}
	} catch {
		return null
	}
}

/** Prepends a live post-turn error, deduplicating identical entries and capping list length. */
export function mergePostTurnErrors(
	existing: readonly PostTurnErrorRow[],
	incoming: PostTurnErrorRow,
	maxItems = 20,
): PostTurnErrorRow[] {
	const key = (row: PostTurnErrorRow) => `${row.kind}:${row.createdAt}:${row.message}`
	const seen = new Set<string>([key(incoming)])
	const merged: PostTurnErrorRow[] = [incoming]
	for (const row of existing) {
		const k = key(row)
		if (seen.has(k)) continue
		seen.add(k)
		merged.push(row)
		if (merged.length >= maxItems) break
	}
	return merged.slice(0, Math.max(1, maxItems))
}

/** Filters errors to those newer than the user's last dismiss watermark. */
export function visiblePostTurnErrors(
	errors: readonly PostTurnErrorRow[],
	dismissedBefore: number,
): PostTurnErrorRow[] {
	return errors.filter((row) => row.createdAt > dismissedBefore)
}

/** Human-readable label for a background post-turn error category. */
export function postTurnErrorLabel(kind: PostTurnErrorKind): string {
	switch (kind) {
		case 'compaction':
			return 'Thread compaction'
		case 'push':
			return 'Push notification'
		case 'hook':
			return 'Post-turn hook'
	}
}

/** Validates and normalizes a thread history search query to match `@hare/kit` limits. */
export function validateThreadSearchQuery(raw: string): { query: string; error: string | null } {
	const query = raw.trim()
	if (!query) return { query: '', error: 'Enter something to search for.' }
	if (query.length > MAX_THREAD_SEARCH_CHARS) {
		return {
			query,
			error: `A search is at most ${MAX_THREAD_SEARCH_CHARS} characters.`,
		}
	}
	return { query, error: null }
}
