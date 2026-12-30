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

/** True for the frame that says rows were dismissed, expired by success, or otherwise removed. */
export function isPostTurnErrorsClearedFrame(data: unknown): boolean {
	return typeof data === 'string' && data.startsWith('{"type":"hare_post_turn_errors_cleared"')
}

/** The newest failure of each task, so a repeating one is a single line instead of a stack. */
export function latestPostTurnErrors(errors: readonly PostTurnErrorRow[]): PostTurnErrorRow[] {
	const latest = new Map<PostTurnErrorKind, PostTurnErrorRow>()
	for (const row of errors) {
		if (row.createdAt > (latest.get(row.kind)?.createdAt ?? -1)) latest.set(row.kind, row)
	}
	return [...latest.values()].sort((a, b) => b.createdAt - a.createdAt)
}

/** Plain wording for each background task; the raw error stays under the notice's details. */
export function postTurnErrorText(kind: PostTurnErrorKind): string {
	switch (kind) {
		case 'compaction':
			return 'Older messages could not be summarized. You can keep chatting.'
		case 'push':
			return 'A notification could not be sent.'
		case 'hook':
			return 'Some record keeping for a reply did not finish.'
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
