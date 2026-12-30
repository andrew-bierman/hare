// Pure UX helpers for live sub-agent runs, background tool runs, paused code approvals, and rich tool outputs.
import type { AsyncToolRunInfo } from '@hare/definition'
import { extractVaultedToolOutputRef } from '@hare/kit/browser'
import { isToolUIPart } from 'ai'
import { type ArtifactKind, detectArtifactKind, formatArtifactJson } from '@/lib/artifact-preview'
import type { groupMessageParts } from '@/lib/chat-view'
import type { PendingCodeAction } from '@/lib/hare-chat'
import { formatCompactBytes } from '@/lib/tool-call-summary'

const MAX_STREAM_PREVIEW_CHARS = 240
const RICH_TEXT_MIN_LINES = 4
const RICH_TEXT_MIN_CHARS = 240
const RICH_JSON_MIN_LINES = 3

export interface SubAgentMilestoneItem {
	readonly name: string
	readonly sequence: number
	readonly at: number
}

export interface SubAgentStreamPreview {
	readonly text: string | null
	readonly toolCallCount: number
}

export interface PausedCodeActionSummary {
	readonly jsonText: string
	readonly argSummary: string
	readonly byteLabel: string
}

export interface RichToolOutputPreview {
	readonly content: string
	readonly kind: ArtifactKind
}

export interface ActivitySubRunSummary {
	readonly subAgentCount: number
	readonly runningSubAgentCount: number
	readonly backgroundCount: number
	readonly runningBackgroundCount: number
}

/** Clamps a `[0, 1]` progress fraction into an integer percentage `0..100`, or `null` if unset. */
export function formatProgressPercent(fraction: number | undefined): number | null {
	if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return null
	return Math.round(Math.min(1, Math.max(0, fraction)) * 100)
}

/** Returns durable sub-agent milestones deduplicated by sequence and ordered chronologically. */
export function sortedRunMilestones(
	milestones: readonly SubAgentMilestoneItem[] | undefined,
): SubAgentMilestoneItem[] {
	if (!milestones || milestones.length === 0) return []
	const bySequence = new Map<number, SubAgentMilestoneItem>()
	for (const item of milestones) {
		const name = item.name.trim()
		if (!name) continue
		bySequence.set(item.sequence, { name, sequence: item.sequence, at: item.at })
	}
	return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence || a.at - b.at)
}

/** Extracts a compact live text preview and tool-call count from a sub-agent's streamed parts. */
export function extractSubAgentStreamPreview(
	parts: readonly unknown[] | undefined,
): SubAgentStreamPreview {
	if (!parts || parts.length === 0) return { text: null, toolCallCount: 0 }
	const chunks: string[] = []
	let toolCallCount = 0
	for (const raw of parts) {
		if (!raw || typeof raw !== 'object') continue
		const part = raw as { type?: unknown; text?: unknown }
		if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
			chunks.push(part.text)
		} else if (
			typeof part.type === 'string' &&
			(part.type === 'dynamic-tool' || part.type.startsWith('tool-'))
		) {
			toolCallCount += 1
		}
	}
	const combined = chunks.join(' ').replace(/\s+/g, ' ').trim()
	if (!combined) return { text: null, toolCallCount }
	const text =
		combined.length > MAX_STREAM_PREVIEW_CHARS
			? `…${combined.slice(-(MAX_STREAM_PREVIEW_CHARS - 1)).trimStart()}`
			: combined
	return { text, toolCallCount }
}

function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value ?? {}, null, 2) ?? '{}'
	} catch {
		return String(value)
	}
}

/** Formats a paused code-execution approval payload with pretty JSON and compact size metadata. */
export function summarizePausedCodeAction(action: PendingCodeAction): PausedCodeActionSummary {
	const rawArgs = action.args ?? {}
	const jsonText = safeJsonStringify(rawArgs)
	const bytes = new TextEncoder().encode(jsonText).byteLength
	let argSummary = 'Arguments'
	if (Array.isArray(rawArgs)) {
		argSummary =
			rawArgs.length === 0
				? 'No items'
				: `${rawArgs.length} ${rawArgs.length === 1 ? 'item' : 'items'}`
	} else if (rawArgs && typeof rawArgs === 'object') {
		const count = Object.keys(rawArgs).length
		argSummary = count === 0 ? 'No args' : `${count} ${count === 1 ? 'arg' : 'args'}`
	}
	return {
		jsonText,
		argSummary,
		byteLabel: formatCompactBytes(bytes),
	}
}

/** Whether a string benefits from the rich `ArtifactPreview` (unified diff, structured JSON, or multiline block). */
export function isRichPreviewableText(text: string | undefined | null): boolean {
	if (!text) return false
	const trimmed = text.trim()
	if (!trimmed) return false
	const kind = detectArtifactKind({ content: trimmed })
	if (kind === 'diff') return true
	if (kind === 'json') {
		const formatted = formatArtifactJson(trimmed)
		return Boolean(formatted.valid && formatted.formatted.split('\n').length >= RICH_JSON_MIN_LINES)
	}
	return trimmed.split('\n').length >= RICH_TEXT_MIN_LINES || trimmed.length >= RICH_TEXT_MIN_CHARS
}

/** Returns rich `ArtifactPreview` input for non-vaulted tool outputs when structured or multi-line. */
export function getRichToolOutputPreview(
	output: unknown,
	errorText: string | undefined,
): RichToolOutputPreview | null {
	if (errorText || output === null || output === undefined) return null
	if (extractVaultedToolOutputRef(output)) return null
	const content = typeof output === 'string' ? output : safeJsonStringify(output)
	if (!isRichPreviewableText(content)) return null
	return {
		content,
		kind: detectArtifactKind({ content }),
	}
}

type ActivityEntries = Extract<
	ReturnType<typeof groupMessageParts>[number],
	{ kind: 'activity' }
>['entries']

/** Counts sub-agent and background runs attached to tool calls inside a grouped activity block. */
export function summarizeActivitySubRuns(
	entries: ActivityEntries,
	getRunsForToolCall: (toolCallId: string) => readonly { status: string }[],
	getAsyncRunsForToolCall: (toolCallId: string) => readonly AsyncToolRunInfo[],
): ActivitySubRunSummary {
	let subAgentCount = 0
	let runningSubAgentCount = 0
	let backgroundCount = 0
	let runningBackgroundCount = 0
	for (const { part } of entries) {
		if (!isToolUIPart(part)) continue
		const subRuns = getRunsForToolCall(part.toolCallId)
		subAgentCount += subRuns.length
		for (const run of subRuns) {
			if (run.status === 'running') runningSubAgentCount += 1
		}
		const asyncRuns = getAsyncRunsForToolCall(part.toolCallId)
		backgroundCount += asyncRuns.length
		for (const run of asyncRuns) {
			if (run.status === 'running') runningBackgroundCount += 1
		}
	}
	return {
		subAgentCount,
		runningSubAgentCount,
		backgroundCount,
		runningBackgroundCount,
	}
}
