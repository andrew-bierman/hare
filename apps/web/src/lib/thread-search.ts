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

let cachedHighlightQuery: string | null = null
let cachedHighlightPattern: RegExp | null = null

function getHighlightPattern(query: string): RegExp | null {
	if (query === cachedHighlightQuery) return cachedHighlightPattern
	const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
		.sort((a, b) => b.length - a.length)
		.map((term) => term.replace(REGEX_SPECIALS, '\\$&'))
	cachedHighlightQuery = query
	cachedHighlightPattern = terms.length === 0 ? null : new RegExp(`(${terms.join('|')})`, 'gi')
	return cachedHighlightPattern
}

/** Splits a snippet into plain and matching segments for each whitespace-separated query term (case-insensitive). */
export function highlightSegments(snippet: string, query: string): SnippetSegment[] {
	if (!snippet) return [{ text: snippet, match: false }]
	const pattern = getHighlightPattern(query)
	if (!pattern) return [{ text: snippet, match: false }]
	pattern.lastIndex = 0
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

const CSS_STRING_ESCAPE_RE = /[\\"\r\n\f]/g

function escapeCssAttributeString(value: string): string {
	return value.replace(CSS_STRING_ESCAPE_RE, (ch) => {
		if (ch === '\\' || ch === '"') return `\\${ch}`
		return `\\${(ch.codePointAt(0) ?? 0).toString(16)} `
	})
}

type MessageSearchRoot = Pick<ParentNode, 'querySelectorAll'> &
	Partial<Pick<ParentNode, 'querySelector'>>

/** The rendered message element for an id, or null when it is not in the loaded window. */
export function findMessageElement(root: MessageSearchRoot, messageId: string): HTMLElement | null {
	const direct = root.querySelector?.<HTMLElement>(
		`[${MESSAGE_ID_ATTRIBUTE}="${escapeCssAttributeString(messageId)}"]`,
	)
	if (direct !== undefined) return direct
	for (const el of root.querySelectorAll<HTMLElement>(`[${MESSAGE_ID_ATTRIBUTE}]`)) {
		if (el.getAttribute(MESSAGE_ID_ATTRIBUTE) === messageId) return el
	}
	return null
}
