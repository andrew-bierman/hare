// Pure helpers for the thread-search dialog: result keyboard navigation and snippet highlighting.

/** Moves the active result with wrap-around; `null` means "no result active" (focus stays in the input). */
export function nextActiveIndex(
	current: number | null,
	count: number,
	key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): number | null {
	if (count <= 0) return null
	switch (key) {
		case 'Home':
			return 0
		case 'End':
			return count - 1
		case 'ArrowDown':
			return current === null ? 0 : (current + 1) % count
		case 'ArrowUp':
			return current === null ? count - 1 : (current - 1 + count) % count
	}
}

export interface SnippetSegment {
	text: string
	match: boolean
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g

/** Splits a snippet into plain and matching segments for each whitespace-separated query term (case-insensitive). */
export function highlightSegments(snippet: string, query: string): SnippetSegment[] {
	const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
		.sort((a, b) => b.length - a.length)
		.map((term) => term.replace(REGEX_SPECIALS, '\\$&'))
	if (terms.length === 0 || !snippet) return [{ text: snippet, match: false }]
	const pattern = new RegExp(`(${terms.join('|')})`, 'gi')
	const segments: SnippetSegment[] = []
	let last = 0
	for (const found of snippet.matchAll(pattern)) {
		const start = found.index
		if (found[0].length === 0) continue
		if (start > last) segments.push({ text: snippet.slice(last, start), match: false })
		segments.push({ text: found[0], match: true })
		last = start + found[0].length
	}
	if (last < snippet.length) segments.push({ text: snippet.slice(last), match: false })
	return segments
}

/** DOM attribute a rendered chat message carries so a search hit can scroll to it. */
export const MESSAGE_ID_ATTRIBUTE = 'data-message-id'

/** The rendered message element for an id, or null when it is not in the loaded window. */
export function findMessageElement(root: ParentNode, messageId: string): HTMLElement | null {
	for (const el of root.querySelectorAll<HTMLElement>(`[${MESSAGE_ID_ATTRIBUTE}]`)) {
		if (el.getAttribute(MESSAGE_ID_ATTRIBUTE) === messageId) return el
	}
	return null
}
