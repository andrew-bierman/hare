import emojiRegex from 'emoji-regex'
import removeMarkdown from 'remove-markdown'

/**
 * The callbacks of a streaming turn, as Think's `StreamCallback` declares them;
 * spelled out here so the kit does not depend on Think.
 */
export interface TurnStreamCallback {
	onStart(info: { requestId: string }): void | Promise<void>
	onEvent(json: string): void | Promise<void>
	onDone(): void | Promise<void>
	onError(error: string): void | Promise<void>
	onInterrupted?(): void | Promise<void>
}

/**
 * Voice helpers ported from Tern `src/agent/voice-bridge.ts`: the spoken-turn
 * instructions, a text stream over a turn that ends on barge-in, and
 * `speakable` for markdown-free speech.
 */

/**
 * Added to the system prompt of a spoken turn only. The reply is heard, not
 * read; anything worth reading stays in the chat thread the user can open.
 */
export const VOICE_TURN_INSTRUCTIONS =
	'This turn is a voice call: your reply is spoken aloud. Answer in a few short, plain sentences, as you would say them. Use no markdown, lists, tables, code, links or emoji. If the answer needs any of those, say so briefly and offer to put the details in the chat instead.'

const EMOJI = emojiRegex()
const TRAILING_WHITESPACE_RE = /\s$/
const NON_ASCII_RE = /\P{ASCII}/u
// Matches any character or line-start marker that `remove-markdown` or our fence/bold/table rules
// can transform; plain spoken prose bypasses the ~30-regex `remove-markdown` pass completely.
const MARKDOWN_SYNTAX_RE =
	/[`~*_#[\]<>\\!=]|(?:^|[\r\n\u2028\u2029])[^\S\r\n\u2028\u2029]*(?:[-+]|\d+\.)/
const FENCE_LINE_RE = /^[ \t]*(?:`{3,}|~{3,})[^`\n]*$/gm
const URL_RE = /https?:\/\/\S*[^\s.,;:!?'")\]}]/g
const ORPHAN_BOLD_RE = /(?<![\p{L}\p{N}*)\]])\*\*(?=[^\s*])|(?<=[^\s*])\*\*(?![\p{L}\p{N}*(])/gu
const TABLE_RULE_RE = /^[ \t|:]*---[ \t|:-]*$/gm
const MULTI_NEWLINE_RE = /\n{2,}/g
const MULTI_HSPACE_OR_TAB_RE = / {2,}|\t/
const HORIZONTAL_WS_RE = /[ \t]+/g
const SPEAKABLE_CHAR_RE = /[\p{L}\p{N}]/u

function isHorizontalSpace(code: number): boolean {
	return code === 32 || code === 9
}

function isEdgeCommaSpace(code: number): boolean {
	return code === 44 || code === 32 || code === 9
}

function isLineTerminator(code: number): boolean {
	return code === 10 || code === 13 || code === 8232 || code === 8233
}

// Linear-time replacement for table pipes and surrounding spaces/tabs (avoids regex backtracking).
function replaceTablePipes(text: string): string {
	let idx = text.indexOf('|')
	if (idx === -1) return text
	let out = ''
	let cursor = 0
	while (idx !== -1) {
		let start = idx
		while (start > cursor && isHorizontalSpace(text.charCodeAt(start - 1))) start--
		let end = idx + 1
		while (end < text.length && isHorizontalSpace(text.charCodeAt(end))) end++
		out += `${text.slice(cursor, start)}, `
		cursor = end
		idx = text.indexOf('|', cursor)
	}
	return out + text.slice(cursor)
}

// Linear-time replacement for leading/trailing commas, spaces, and tabs per line (avoids regex backtracking).
function stripLineEdgeCommaSpace(text: string): string {
	const len = text.length
	let out = ''
	let copied = 0
	let lineStart = 0
	while (lineStart < len) {
		let lineEnd = lineStart
		while (lineEnd < len && !isLineTerminator(text.charCodeAt(lineEnd))) lineEnd++
		let start = lineStart
		while (start < lineEnd && isEdgeCommaSpace(text.charCodeAt(start))) start++
		let end = lineEnd
		while (end > start && isEdgeCommaSpace(text.charCodeAt(end - 1))) end--
		if (start !== lineStart || end !== lineEnd) {
			out += text.slice(copied, lineStart) + text.slice(start, end)
			copied = lineEnd
		}
		lineStart = lineEnd + 1
	}
	return copied === 0 ? text : out + text.slice(copied)
}

/**
 * Runs one turn through a streaming turn API and returns its reply text as it
 * streams, for the voice pipeline to speak.
 *
 * The iterable ends when the turn finishes, including when it is aborted
 * (Think resolves a caller-cancelled turn without a terminal callback), and
 * throws if the turn reports an error.
 */
export function streamTurnText(
	run: (callback: TurnStreamCallback) => Promise<void>,
): AsyncIterable<string> {
	const queue: string[] = []
	let head = 0
	let finished = false
	let failure: Error | undefined
	let wake: (() => void) | undefined
	let endsMidLine = false

	const notify = () => {
		const resolve = wake
		wake = undefined
		resolve?.()
	}
	const finish = (error?: Error) => {
		if (finished) return
		finished = true
		failure = error
		notify()
	}

	run({
		onStart() {
			// Nothing to speak until text arrives.
		},
		onEvent(json) {
			if (finished) return
			// Skip JSON.parse on non-text streaming events (reasoning, tool deltas, metadata, heartbeats).
			if (
				!json.includes('text-') &&
				(!endsMidLine || !json.includes('tool-input-start')) &&
				!json.includes('\\u')
			) {
				return
			}
			const chunk = JSON.parse(json) as { type?: string; delta?: unknown }
			if (chunk.type === 'text-delta' && typeof chunk.delta === 'string') {
				if (chunk.delta) endsMidLine = !TRAILING_WHITESPACE_RE.test(chunk.delta)
				queue.push(chunk.delta)
				notify()
			} else if (
				endsMidLine &&
				(chunk.type === 'tool-input-start' || chunk.type === 'text-start')
			) {
				// Text parts carry no space between them. Without one, "Let me check." runs into the text
				// after the tool call, and the voice pipeline holds it back until that text arrives.
				endsMidLine = false
				queue.push(' ')
				notify()
			}
		},
		onDone() {
			finish()
		},
		onError(error) {
			finish(new Error(error))
		},
		onInterrupted() {
			finish()
		},
	}).then(
		() => finish(),
		(error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
	)

	return {
		async *[Symbol.asyncIterator]() {
			while (true) {
				if (head < queue.length) {
					const next = queue[head]
					queue[head] = ''
					head += 1
					if (head === queue.length) {
						queue.length = 0
						head = 0
					} else if (head >= 64 && head * 2 >= queue.length) {
						queue.splice(0, head)
						head = 0
					}
					yield next
					continue
				}
				if (finished) {
					if (failure) throw failure
					return
				}
				await new Promise<void>((resolve) => {
					wake = resolve
				})
			}
		},
	}
}

/**
 * Turns one chunk of a markdown reply into text worth speaking, using
 * remove-markdown, then says "link" for bare URLs and drops table pipes and
 * emoji. Returns null when nothing speakable is left.
 *
 * A chunk is one sentence, so a code fence or bold run can open in one and close
 * in another; remove-markdown only knows whole pairs, so the halves go here.
 */
export function speakable(text: string): string | null {
	let spoken: string
	if (MARKDOWN_SYNTAX_RE.test(text)) {
		const unfenced =
			text.includes('```') || text.includes('~~~') ? text.replace(FENCE_LINE_RE, '') : text
		spoken = removeMarkdown(unfenced, { gfm: true, useImgAltText: true })
	} else {
		spoken = text
	}
	if (NON_ASCII_RE.test(spoken)) spoken = spoken.replace(EMOJI, '')
	if (spoken.includes('http')) spoken = spoken.replace(URL_RE, 'link')
	if (spoken.includes('**')) spoken = spoken.replace(ORPHAN_BOLD_RE, '')
	if (spoken.includes('---')) spoken = spoken.replace(TABLE_RULE_RE, '')
	if (spoken.includes('|')) spoken = replaceTablePipes(spoken)
	spoken = stripLineEdgeCommaSpace(spoken)
	if (spoken.includes('\n\n')) spoken = spoken.replace(MULTI_NEWLINE_RE, '\n')
	if (MULTI_HSPACE_OR_TAB_RE.test(spoken)) spoken = spoken.replace(HORIZONTAL_WS_RE, ' ')
	spoken = spoken.trim()
	return SPEAKABLE_CHAR_RE.test(spoken) ? spoken : null
}
