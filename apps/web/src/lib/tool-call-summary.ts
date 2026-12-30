// Pure summarization, secret-safe preview, output metrics, and shared 1s ticker helpers for chat tool calls.
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import { type groupMessageParts, toolBadgeState, toolTitle } from '@/lib/chat-view'

const PRIORITY_INPUT_KEYS = [
	'query',
	'q',
	'url',
	'href',
	'path',
	'filePath',
	'file',
	'command',
	'cmd',
	'code',
	'sql',
	'title',
	'name',
	'prompt',
	'task',
	'message',
	'subject',
	'email',
	'agent',
	'skill',
	'id',
] as const

const SENSITIVE_KEY_PATTERN =
	/(?:token|secret|password|passwd|api[-_]?key|auth|authorization|cookie|credential|private[-_]?key|bearer)/i

const SAFE_PRIORITY_INPUT_KEYS = PRIORITY_INPUT_KEYS.filter(
	(key) => !SENSITIVE_KEY_PATTERN.test(key),
)

const MAX_PREVIEW_CHARS = 72
const MAX_TOOL_PREVIEW_NAMES = 3

/** Counts UTF-8 byte length without allocating an encoded `Uint8Array`. */
export function utf8ByteLength(text: string): number {
	let bytes = 0
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		if (code < 0x80) {
			bytes += 1
		} else if (code < 0x800) {
			bytes += 2
		} else if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(i + 1)
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4
				i += 1
			} else {
				// Lone surrogate encodes as U+FFFD (3 bytes) in TextEncoder.
				bytes += 3
			}
		} else {
			bytes += 3
		}
	}
	return bytes
}

function countLines(text: string): number {
	if (text.length === 0) return 0
	let lines = 1
	let pos = text.indexOf('\n')
	while (pos !== -1) {
		lines += 1
		pos = text.indexOf('\n', pos + 1)
	}
	return lines
}

function collapseAndTruncate(text: string, maxChars = MAX_PREVIEW_CHARS): string {
	const singleLine = text.replace(/\s+/g, ' ').trim()
	if (singleLine.length <= maxChars) return singleLine
	return `${singleLine.slice(0, maxChars - 1).trimEnd()}…`
}

function formatPrimitiveValue(value: unknown): string | null {
	if (typeof value === 'string') {
		const trimmed = collapseAndTruncate(value)
		return trimmed ? trimmed : null
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value)
	}
	if (Array.isArray(value)) {
		return `${value.length} ${value.length === 1 ? 'item' : 'items'}`
	}
	return null
}

/**
 * Produces a concise, single-line, secret-safe summary of a tool call's input arguments so
 * collapsed tool cards remain scannable without exposing tokens or credentials.
 */
export function summarizeToolInput(input: unknown): string | null {
	if (input === null || input === undefined) return null
	if (typeof input === 'string') {
		const trimmed = collapseAndTruncate(input)
		return trimmed || null
	}
	if (typeof input === 'number' || typeof input === 'boolean') {
		return String(input)
	}
	if (Array.isArray(input)) {
		if (input.length === 0) return null
		return `${input.length} ${input.length === 1 ? 'item' : 'items'}`
	}
	if (typeof input !== 'object') return null

	const record = input as Record<string, unknown>
	const keys = Object.keys(record)
	if (keys.length === 0) return null

	for (const priorityKey of SAFE_PRIORITY_INPUT_KEYS) {
		if (!Object.hasOwn(record, priorityKey)) continue
		const formatted = formatPrimitiveValue(record[priorityKey])
		if (formatted) {
			return `${priorityKey}: ${formatted}`
		}
	}

	for (const key of keys) {
		if (SENSITIVE_KEY_PATTERN.test(key)) continue
		const formatted = formatPrimitiveValue(record[key])
		if (formatted) {
			return `${key}: ${formatted}`
		}
	}

	return `${keys.length} ${keys.length === 1 ? 'arg' : 'args'}`
}

/** Formats a byte count into a compact human-readable size (`B`, `KB`, `MB`). */
export function formatCompactBytes(bytes: number): string {
	const safe = Math.max(0, Math.floor(bytes))
	if (safe < 1024) return `${safe} B`
	if (safe < 1024 * 1024) {
		const kb = safe / 1024
		return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`
	}
	const mb = safe / (1024 * 1024)
	return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
}

function safeJsonSerialize(value: unknown): string | null {
	try {
		return JSON.stringify(value, null, 2)
	} catch {
		return null
	}
}

export interface ToolOutputSummary {
	readonly kind: 'ok' | 'error'
	readonly label: string
	readonly copyText: string | null
}

/** Summarizes a tool output or error with compact size/line/key metrics and copyable text. */
export function summarizeToolOutput(
	output: unknown,
	errorText: string | undefined,
): ToolOutputSummary | null {
	if (errorText) {
		return {
			kind: 'error',
			label: 'Error',
			copyText: errorText,
		}
	}
	if (output === null || output === undefined) return null

	if (typeof output === 'string') {
		const lineCount = countLines(output)
		const bytes = utf8ByteLength(output)
		const label =
			lineCount > 1
				? `${lineCount} lines · ${formatCompactBytes(bytes)}`
				: formatCompactBytes(bytes)
		return {
			kind: 'ok',
			label,
			copyText: output,
		}
	}

	const serialized = safeJsonSerialize(output)
	const bytes = serialized ? utf8ByteLength(serialized) : 0

	if (Array.isArray(output)) {
		const countLabel = `${output.length} ${output.length === 1 ? 'item' : 'items'}`
		return {
			kind: 'ok',
			label: bytes > 0 ? `${countLabel} · ${formatCompactBytes(bytes)}` : countLabel,
			copyText: serialized,
		}
	}

	if (typeof output === 'object') {
		const keyCount = Object.keys(output).length
		const keyLabel = `${keyCount} ${keyCount === 1 ? 'field' : 'fields'}`
		return {
			kind: 'ok',
			label: bytes > 0 ? `${keyLabel} · ${formatCompactBytes(bytes)}` : keyLabel,
			copyText: serialized,
		}
	}

	if (typeof output === 'number' || typeof output === 'boolean' || typeof output === 'bigint') {
		const text = String(output)
		return {
			kind: 'ok',
			label: text,
			copyText: text,
		}
	}

	return null
}

/** Serializes tool input cleanly for one-click clipboard copy. */
export function formatToolCopyText(value: unknown): string | null {
	if (value === null || value === undefined) return null
	if (typeof value === 'string') return value
	return safeJsonSerialize(value)
}

export interface ActivityEntriesSummary {
	readonly reasoningCount: number
	readonly toolCount: number
	readonly runningCount: number
	readonly approvalCount: number
	readonly errorCount: number
	readonly completedCount: number
	readonly hasRunning: boolean
	readonly headerLabel: string
	readonly toolPreview: string | null
}

type ActivityEntries = Extract<
	ReturnType<typeof groupMessageParts>[number],
	{ kind: 'activity' }
>['entries']

/** Single-pass status, count, and tool-name summary for a grouped `ChatActivityBlock`. */
export function summarizeActivityEntries(
	entries: ActivityEntries,
	options: {
		streaming: boolean
		totalParts: number
		hasRunningToolRun: (toolCallId: string) => boolean
	},
): ActivityEntriesSummary {
	let reasoningCount = 0
	let toolCount = 0
	let runningCount = 0
	let approvalCount = 0
	let errorCount = 0
	let completedCount = 0
	let reasoningActive = false
	const uniqueToolTitles: string[] = []
	const seenTitles = new Set<string>()

	for (const entry of entries) {
		const { part, index } = entry
		if (isReasoningUIPart(part)) {
			reasoningCount += 1
			if (options.streaming && index === options.totalParts - 1) {
				reasoningActive = true
			}
			continue
		}
		if (isToolUIPart(part)) {
			toolCount += 1
			const title = part.type === 'dynamic-tool' ? toolTitle(part.toolName) : toolTitle(part.type)
			if (!seenTitles.has(title)) {
				seenTitles.add(title)
				uniqueToolTitles.push(title)
			}
			const badge = toolBadgeState(part)
			const runActive = options.hasRunningToolRun(part.toolCallId)
			if (badge === 'approval-requested') {
				approvalCount += 1
			} else if (badge === 'output-error' || badge === 'output-denied') {
				errorCount += 1
			} else if (runActive || badge === 'input-streaming' || badge === 'input-available') {
				runningCount += 1
			} else if (badge === 'output-available') {
				completedCount += 1
			}
		}
	}

	const hasRunning = reasoningActive || runningCount > 0
	const summaryParts = [
		reasoningCount > 0 ? (hasRunning ? 'Thinking' : 'Reasoning') : null,
		toolCount > 0 ? `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}` : null,
	].filter(Boolean)

	let toolPreview: string | null = null
	if (uniqueToolTitles.length > 0) {
		const shown = uniqueToolTitles.slice(0, MAX_TOOL_PREVIEW_NAMES).join(', ')
		const extra = uniqueToolTitles.length - MAX_TOOL_PREVIEW_NAMES
		toolPreview = extra > 0 ? `${shown} +${extra}` : shown
	}

	return {
		reasoningCount,
		toolCount,
		runningCount,
		approvalCount,
		errorCount,
		completedCount,
		hasRunning,
		headerLabel: summaryParts.join(' · ') || 'Activity',
		toolPreview,
	}
}

/** Formats elapsed milliseconds as `12s` or `2m 5s`. */
export function formatElapsedDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000))
	const minutes = Math.floor(totalSeconds / 60)
	const seconds = totalSeconds % 60
	return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

// Shared 1-second ticker so N concurrent running background tools share a single interval.
const secondListeners = new Set<() => void>()
let secondTickerId: ReturnType<typeof setInterval> | null = null
let secondTickNow = Date.now()

export function subscribeSecondTicker(listener: () => void): () => void {
	secondListeners.add(listener)
	if (secondTickerId === null && typeof globalThis.setInterval === 'function') {
		secondTickNow = Date.now()
		secondTickerId = setInterval(() => {
			secondTickNow = Date.now()
			for (const cb of secondListeners) cb()
		}, 1000)
	}
	return () => {
		secondListeners.delete(listener)
		if (secondListeners.size === 0 && secondTickerId !== null) {
			clearInterval(secondTickerId)
			secondTickerId = null
		}
	}
}

export function getSecondTickerSnapshot(): number {
	return secondTickNow
}

export function getActiveSecondTickerListenerCount(): number {
	return secondListeners.size
}

/** The name the tool is registered under. */
export function toolName(
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>,
): string {
	return part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length)
}

/** Returns the display title for a tool UI part (`dynamic-tool` or typed `tool-*`). */
export function toolPartDisplayTitle(
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>,
): string {
	return part.type === 'dynamic-tool' ? toolTitle(part.toolName) : toolTitle(part.type)
}
