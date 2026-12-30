// What the chat shows, as pure functions over the agent's messages. Ported from Tern `src/client/chat.tsx`
// and `src/client/lib/connection.ts`.
import { REFUSALS, refusalFromMessage } from '@hare/data/refusals'
import { CODE_EXECUTION_TOOL_NAME } from '@hare/definition'
import { type DynamicToolUIPart, isToolUIPart, type ToolUIPart, type UIMessage } from 'ai'

/** How the socket to the agent stands, as the chat shows it. */
export type ConnectionStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline'

/**
 * `online` is the device's network state, `identified` whether the agent accepted the socket, and
 * `connectedBefore` whether it ever had on this page load.
 */
export function connectionStatus(options: {
	online: boolean
	identified: boolean
	connectedBefore: boolean
}): ConnectionStatus {
	if (!options.online) return 'offline'
	if (options.identified) return 'connected'
	return options.connectedBefore ? 'reconnecting' : 'connecting'
}

/**
 * Id prefix of the summary message a compaction shows in place of older messages (`COMPACTION_PREFIX` in
 * `agents/sessions`, which would pull the session store into the browser bundle if imported here).
 */
export const SUMMARY_ID_PREFIX = 'compaction_'

/** The messages after the newest compaction summary: the window the agent keeps verbatim. */
export function recentWindow(messages: readonly UIMessage[]): readonly UIMessage[] {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.id.startsWith(SUMMARY_ID_PREFIX)) {
			return messages.slice(i + 1)
		}
	}
	return messages
}

/**
 * The thread to draw: paged-in older messages (oldest first) ahead of the live window, or the live
 * messages as they are while nothing older is loaded.
 */
export function shownMessages(
	messages: readonly UIMessage[],
	recent: readonly UIMessage[],
	older: readonly UIMessage[],
) {
	if (older.length === 0) return messages
	const live = new Set<string>()
	for (const m of recent) live.add(m.id)
	const merged: UIMessage[] = []
	for (const m of older) {
		if (!live.has(m.id)) merged.push(m)
	}
	for (const m of recent) merged.push(m)
	return merged
}

/**
 * Whether a turn in progress shows nothing moving: no reply yet, or the reply's last part is finished
 * (a step ended, a tool returned) while the model works on the next step.
 */
export function awaitingOutput(last: UIMessage | undefined) {
	if (last?.role !== 'assistant') return true
	const part = last.parts.at(-1)
	if (!part || part.type === 'step-start') return true
	return isToolUIPart(part) && (part.state === 'output-available' || part.state === 'output-error')
}

const TOOL_PART_PREFIX_RE = /^tool-/
const MCP_TOOL_PREFIX_RE = /^tool_[A-Za-z0-9]+_/
const TOOL_TITLE_CACHE_MAX = 256
const toolTitleCache = new Map<string, string>()

/** A tool's display name: no `tool-` part prefix, no `tool_<server id>_` MCP prefix, spaces for underscores. */
export function toolTitle(name: string) {
	const cached = toolTitleCache.get(name)
	if (cached !== undefined) return cached
	const formatted = name
		.replace(TOOL_PART_PREFIX_RE, '')
		.replace(MCP_TOOL_PREFIX_RE, '')
		.replaceAll('_', ' ')
	if (toolTitleCache.size >= TOOL_TITLE_CACHE_MAX) {
		const oldest = toolTitleCache.keys().next().value
		if (oldest !== undefined) toolTitleCache.delete(oldest)
	}
	toolTitleCache.set(name, formatted)
	return formatted
}

/**
 * The ids of messages waiting behind the reply in progress, from a `cf_agent_chat_messages` frame;
 * undefined for any other frame. The chat hook draws queued messages last but does not mark them.
 */
export function queuedIdsFromFrame(data: unknown): string[] | undefined {
	if (typeof data !== 'string' || !data.includes('cf_agent_chat_messages')) return undefined
	try {
		const frame = JSON.parse(data) as { type?: string; queuedMessageIds?: unknown }
		if (frame.type !== 'cf_agent_chat_messages') return undefined
		return Array.isArray(frame.queuedMessageIds)
			? frame.queuedMessageIds.filter((id): id is string => typeof id === 'string')
			: []
	} catch {
		return undefined
	}
}

/** The text a copy action takes from a message. */
export function messageText(message: UIMessage) {
	let first: string | null = null
	let rest: string[] | null = null
	for (const part of message.parts) {
		if (part.type !== 'text') continue
		if (first === null) {
			first = part.text
		} else if (rest === null) {
			rest = [first, part.text]
		} else {
			rest.push(part.text)
		}
	}
	if (rest !== null) return rest.join('\n\n')
	return first ?? ''
}

/** What kind of failure a failed-turn error message describes. */
export type ChatErrorKind =
	'connection' | 'timeout' | 'rate-limit' | 'provider' | 'model-unavailable' | 'refusal' | 'unknown'

const MODEL_NO_PRICE_RE = /has no catalog price and cannot run turns/i
const CONNECTION_CLOSED_RE = /websocket closed|closed mid-(?:stream|reply)|connection closed/i
const TIMEOUT_ERROR_RE = /cf-aig-request-timeout|\b408\b|\b504\b|timed?\s*out|gateway timeout/i
const RATE_LIMIT_ERROR_RE = /\b429\b|rate.?limit|too many requests/i
const PROVIDER_ERROR_RE =
	/\b50[023]\b|bad gateway|service unavailable|ai gateway|upstream|provider.?error|model provider returned an error/i

/** Classifies a failed-turn error message so visibility and copy agree on its bucket. */
export function chatErrorKind(message: string | undefined): ChatErrorKind {
	if (!message) return 'unknown'
	if (refusalFromMessage(message)) return 'refusal'
	if (!message.trim()) return 'unknown'
	// First, because the model id in this message may contain anything the patterns below look for.
	if (MODEL_NO_PRICE_RE.test(message)) return 'model-unavailable'
	if (CONNECTION_CLOSED_RE.test(message)) return 'connection'
	if (TIMEOUT_ERROR_RE.test(message)) return 'timeout'
	if (RATE_LIMIT_ERROR_RE.test(message)) return 'rate-limit'
	if (PROVIDER_ERROR_RE.test(message)) return 'provider'
	return 'unknown'
}

function isChatTurnActive(input: ChatBusyInput): boolean {
	return (
		input.status === 'submitted' ||
		input.status === 'streaming' ||
		Boolean(input.isStreaming) ||
		Boolean(input.isServerStreaming) ||
		Boolean(input.isRecovering) ||
		Boolean(input.isToolContinuation)
	)
}

/** Inputs that decide whether the chat is still working on a turn. */
export interface ChatBusyInput {
	status: string
	isStreaming?: boolean
	isServerStreaming?: boolean
	isRecovering?: boolean
	isToolContinuation?: boolean
	/** Current failed-turn error text, when any. */
	message?: string
	connectionStatus?: ConnectionStatus
}

/**
 * Whether the chat is mid-turn. Server streams, tool continuations, and Think recovery keep the chat
 * busy even when `useChat` status is a stale socket error; so does a mid-reply connection error
 * while the socket is reconnecting, so Retry/Stop/cost/times don't flash during the gap.
 */
export function chatBusy(input: ChatBusyInput): boolean {
	if (isChatTurnActive(input)) return true
	return (
		input.connectionStatus !== undefined &&
		input.connectionStatus !== 'connected' &&
		chatErrorKind(input.message) === 'connection'
	)
}

/** Inputs that decide whether a failed-turn error is shown, hidden, or cleared. */
export interface ChatErrorInput extends ChatBusyInput {
	message: string | undefined
	connectionStatus: ConnectionStatus
	/** True once the agent socket was replaced/reconnected after this error was recorded. */
	socketReplaced?: boolean
}

/** What the chat should do with the current failed-turn error. */
export interface ChatErrorVisibility {
	kind: ChatErrorKind
	/** Render the destructive error alert. */
	showError: boolean
	/** A transient connection-closed mid-reply error is being suppressed. */
	hideTransientConnectionError: boolean
	/** Call `useAgentChat().clearError()` to discard a stale connection error. */
	clearError: boolean
}

/**
 * Decides error visibility: a transient connection-closed mid-reply error hides while reconnecting,
 * recovering, server-streaming, or once the socket was replaced, and clears once recovery or the
 * replacement socket is active. Genuine timeout/refusal/provider errors stay visible when connected
 * and idle.
 */
export function chatErrorVisibility(input: ChatErrorInput): ChatErrorVisibility {
	const kind = chatErrorKind(input.message)
	const active = isChatTurnActive(input)
	const connection = kind === 'connection'
	const awaitingReconnect = connection && input.connectionStatus !== 'connected'
	const busy = active || awaitingReconnect
	const replaced = Boolean(input.socketReplaced)
	const hidden = connection && (awaitingReconnect || active || replaced)
	return {
		kind,
		showError: input.message !== undefined && !busy && !hidden,
		hideTransientConnectionError: connection && hidden,
		clearError: connection && (active || replaced),
	}
}

/** Formats a failed-turn error message for display instead of collapsing timeouts and gateway faults. */
export function chatErrorText(message: string | undefined): string {
	switch (chatErrorKind(message)) {
		case 'refusal': {
			const refusal = refusalFromMessage(message)
			if (refusal) return REFUSALS[refusal]
			break
		}
		case 'connection':
			return 'The connection to the agent closed mid-reply. Click Retry to try again.'
		case 'timeout':
			return 'The model timed out before answering. Try again, or increase the request timeout in settings.'
		case 'rate-limit':
			return 'The model provider rate-limited this request. Try again in a moment.'
		case 'provider':
			return 'The upstream model provider returned an error. Try again in a moment.'
		case 'model-unavailable':
			return "This agent's model is not available. Choose another model in the agent's settings, or save a provider key (BYOK) for it on the Usage page."
		case 'unknown':
			break
	}
	return 'Something went wrong on our side. Try again in a moment.'
}

type CodeRunStatus = 'paused' | 'rejected' | 'error' | 'completed'

function isCodeRunStatus(value: unknown): value is CodeRunStatus {
	return value === 'paused' || value === 'rejected' || value === 'error' || value === 'completed'
}

/** The status in a code run's output (`tools.codeExecution`), or null when the part is not a finished code run. */
export function codeRun(part: UIMessage['parts'][number]) {
	if (!isToolUIPart(part) || part.state !== 'output-available') return null
	const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length)
	if (name !== CODE_EXECUTION_TOOL_NAME) return null
	const output = part.output as { status?: unknown; executionId?: unknown } | null | undefined
	const status = output?.status
	if (!isCodeRunStatus(status) || typeof output?.executionId !== 'string') return null
	return { status, executionId: output.executionId }
}

/** The badge a tool call shows: a code run's own status, since its part reads as finished even while paused. */
export function toolBadgeState(part: ToolUIPart | DynamicToolUIPart): ToolUIPart['state'] {
	switch (codeRun(part)?.status) {
		case 'paused':
			return 'approval-requested'
		case 'rejected':
			return 'output-denied'
		case 'error':
			return 'output-error'
		default:
			return part.state
	}
}

/** Why the agent refused an approval or denial, or null when it was applied. */
export function decisionError(outcome: unknown) {
	const result = outcome as { status?: unknown; error?: unknown } | null | undefined
	if (result?.status !== 'error') return null
	return typeof result.error === 'string' ? result.error : 'The decision was not applied.'
}

type PartCharsEntry = { input: unknown; output: unknown; errorText: unknown; chars: number }

/**
 * Per-part character counts. The estimate runs on every streamed chunk, and `JSON.stringify` of large
 * tool inputs/outputs dominated it; settled parts keep their identity between chunks, so their count is
 * reused. The entry is validated against the fields it was derived from, so in-place edits still recount.
 */
const partCharsCache = new WeakMap<object, PartCharsEntry>()

function partChars(part: UIMessage['parts'][number]): number {
	if (part.type === 'text' || part.type === 'reasoning') return part.text.length
	if (part.type === 'file') return 1_024
	if (!isToolUIPart(part)) return 0
	if (part.input === undefined && part.output === undefined && !part.errorText) return 0
	const cached = partCharsCache.get(part)
	if (
		cached &&
		cached.input === part.input &&
		cached.output === part.output &&
		cached.errorText === part.errorText
	) {
		return cached.chars
	}
	let chars = 0
	if (part.input !== undefined) chars += JSON.stringify(part.input)?.length ?? 0
	if (part.output !== undefined) chars += JSON.stringify(part.output)?.length ?? 0
	if (part.errorText) chars += part.errorText.length
	partCharsCache.set(part, {
		input: part.input,
		output: part.output,
		errorText: part.errorText,
		chars,
	})
	return chars
}

/** Rough token estimate (~4 chars/token) for the active verbatim context window. */
export function estimateContextTokens(messages: readonly UIMessage[]): number {
	let chars = 0
	for (const msg of messages) {
		for (const part of msg.parts) chars += partChars(part)
	}
	return Math.ceil(chars / 4)
}

export type AttachmentDisplayKind =
	'image' | 'audio' | 'pdf' | 'spreadsheet' | 'code' | 'document' | 'file'

const CODE_MEDIA_TYPES = new Set([
	'application/json',
	'application/ld+json',
	'application/x-ndjson',
	'application/javascript',
	'application/typescript',
	'application/xml',
	'application/yaml',
	'application/x-yaml',
	'application/toml',
	'application/sql',
	'text/javascript',
	'text/typescript',
	'text/xml',
	'text/css',
	'text/html',
	'text/yaml',
	'text/x-yaml',
	'text/sql',
	'text/x-sql',
	'text/x-python',
	'text/x-sh',
	'text/x-c',
	'text/x-c++',
	'text/x-java',
	'text/x-go',
	'text/x-rust',
	'text/x-swift',
])

const CODE_FILENAME_RE =
	/\.(?:json|jsonl|ndjson|ts|tsx|js|jsx|mjs|py|go|rs|swift|java|c|cpp|h|sql|yaml|yml|toml|xml|sh|css|html)$/

/** Classifies a `FileUIPart` for message rendering (image thumbnail, audio player, or file card). */
export function attachmentDisplayKind(
	mediaType: string | undefined,
	filename?: string,
): AttachmentDisplayKind {
	const rawType = mediaType ?? ''
	const semi = rawType.indexOf(';')
	const type = (semi === -1 ? rawType : rawType.slice(0, semi)).trim().toLowerCase()
	if (type.startsWith('image/')) return 'image'
	if (type.startsWith('audio/')) return 'audio'
	const lowerName = filename ? filename.toLowerCase() : ''
	if (type === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf'
	if (
		type === 'text/csv' ||
		type === 'text/tab-separated-values' ||
		lowerName.endsWith('.csv') ||
		lowerName.endsWith('.tsv')
	) {
		return 'spreadsheet'
	}
	if (CODE_MEDIA_TYPES.has(type) || (lowerName.length > 0 && CODE_FILENAME_RE.test(lowerName))) {
		return 'code'
	}
	if (type.startsWith('text/') || lowerName.endsWith('.md') || lowerName.endsWith('.txt')) {
		return 'document'
	}
	return 'file'
}

export type MessagePartEntry = {
	part: UIMessage['parts'][number]
	index: number
}

export type MessageDisplayBlock =
	| { kind: 'part'; entry: MessagePartEntry }
	| { kind: 'files'; id: string; entries: MessagePartEntry[] }
	| { kind: 'activity'; id: string; entries: MessagePartEntry[] }

/**
 * Groups consecutive reasoning, non-approval tool, and agent-progress parts into a single
 * collapsible ChainOfThought block, and consecutive file parts into one Attachments block.
 */
export function groupMessageParts(message: UIMessage): MessageDisplayBlock[] {
	const blocks: MessageDisplayBlock[] = []
	let activity: MessagePartEntry[] | null = null
	let files: MessagePartEntry[] | null = null

	const flushActivity = () => {
		if (!activity) return
		blocks.push({
			kind: 'activity',
			id: `${message.id}-activity-${activity[0]?.index ?? 0}`,
			entries: activity,
		})
		activity = null
	}

	const flushFiles = () => {
		if (!files) return
		blocks.push({
			kind: 'files',
			id: `${message.id}-files-${files[0]?.index ?? 0}`,
			entries: files,
		})
		files = null
	}

	const parts = message.parts
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index]
		if (
			!part ||
			part.type === 'step-start' ||
			part.type === 'source-url' ||
			part.type === 'source-document'
		) {
			continue
		}
		if (part.type === 'file') {
			flushActivity()
			if (files === null) files = [{ part, index }]
			else files.push({ part, index })
			continue
		}
		const isCollapsible =
			part.type === 'reasoning' ||
			part.type === 'data-agent-progress' ||
			(isToolUIPart(part) && !part.approval && codeRun(part)?.status !== 'paused')
		if (isCollapsible) {
			flushFiles()
			if (activity === null) activity = [{ part, index }]
			else activity.push({ part, index })
		} else {
			flushActivity()
			flushFiles()
			blocks.push({ kind: 'part', entry: { part, index } })
		}
	}
	flushActivity()
	flushFiles()
	return blocks
}

/** The POST /api/v1/reports body shared by the web chat report action and its tests. */
export function contentReportPayload(messageId: string, conversationId: string) {
	return { messageId, conversationId, reason: 'other' as const }
}
