/**
 * Think 0.26's native session compaction (`agents/sessions`): the agent registers a compaction function
 * with `session.onCompaction()` and arms it with `session.compactAfter()`, and Think decides when to run it —
 * after a stored message once its stamped token estimate crosses the threshold, and through its own overflow
 * layers, which reuse the same function. Nothing here reads usage or trims history; this only arms or
 * disarms the session for the definition as it stands.
 */
import { type CompactionFunction, isCompactionMessage } from 'agents/sessions'

/** The part of `ThinkSession` (or `Session`) that compaction uses. */
export interface CompactableSession {
	onCompaction(fn: CompactionFunction): unknown
	compactAfter(tokenThreshold: number): unknown
	onCompactionError(handler: (error: unknown) => void | Promise<void>): unknown
}

/** A threshold no stamped estimate reaches, so Think's automatic compaction never fires. */
export const COMPACTION_OFF = Number.POSITIVE_INFINITY

/** Summarizes nothing: `compact()` stores no overlay and returns null, whichever layer asked. */
const noCompaction: CompactionFunction = async () => null

type Message = Parameters<CompactionFunction>[0][number]

/** The messages `createCompactFunction()` never summarizes, at the start of a thread. */
const HEAD_MESSAGES = 3
/** The fewest newest messages it keeps verbatim. */
const MIN_TAIL_MESSAGES = 2

/** The SDK's per-message estimate (`estimateMessageTokens`, which `agents/sessions` does not export). */
function estimateTokens(message: Message): number {
	let total = 4
	for (const part of message.parts) {
		const { type, text, input, output } = part as {
			type: string
			text?: unknown
			input?: unknown
			output?: unknown
		}
		const tool = type.startsWith('tool-') || type === 'dynamic-tool'
		for (const value of tool ? [input, output] : [text]) {
			if (value === undefined || value === null) continue
			const string = typeof value === 'string' ? value : JSON.stringify(value)
			const words = string.split(/\s+/).filter(Boolean).length
			total += Math.ceil(Math.max(string.length / 4, words * 1.3))
		}
	}
	return total
}

/**
 * The oldest part of a thread that one summary call should see: about `summaryRoundTokens` of messages to
 * summarize, plus the recent tail `createCompactFunction()` will keep verbatim out of them. Without this
 * it summarizes everything older than the tail at once — `Session.compact()` hands it up to 4 MiB, with
 * no option to lower that — and asks for a summary a fifth that size, which no timeout outlasts on a long
 * thread. A later `compact()` extends the summary over the next part.
 */
export function boundSummaryRound(
	messages: Message[],
	options: { summaryRoundTokens: number; keepRecentTokens: number },
): Message[] {
	const budget = options.summaryRoundTokens + options.keepRecentTokens
	let total = 0
	for (let i = HEAD_MESSAGES; i < messages.length; i++) {
		const message = messages[i]!
		// An earlier summary is carried into the prompt, not summarized again.
		if (!isCompactionMessage(message)) total += estimateTokens(message)
		if (total >= budget) return messages.slice(0, i + 1 + MIN_TAIL_MESSAGES)
	}
	// The whole thread fits, so hand it over as it came: the SDK marks a partial read on the array.
	return messages
}

/** Summary output speed assumed until a summary of this session has been timed. */
export const ASSUMED_SUMMARY_TOKENS_PER_SECOND = 100
/** The share of its timeout one summary is sized to take, so a slow call still finishes inside it. */
const SUMMARY_TIME_SHARE = 0.5
const MIN_SUMMARY_OUTPUT_TOKENS = 512
const MIN_SUMMARY_TOKENS_PER_SECOND = 5
/** `createCompactFunction()` asks for a summary a fifth the size of what it covers. */
const ROUND_TOKENS_PER_OUTPUT_TOKEN = 5
/** Fewer output tokens than this time the wait for the first one, not the writing speed. */
const MIN_TIMED_OUTPUT_TOKENS = 256

/**
 * Sizes one summary call so it finishes in about half its timeout at the speed the summary model last
 * wrote at. The summary is rewritten whole each round and a model treats the size the prompt asks for
 * as a suggestion, so without a cap on its output it grows with the thread until no timeout outlasts
 * it. `summaryRoundTokens` stays the most a round covers; a slow model gets smaller rounds.
 */
export function planSummaryRound(options: {
	summaryRoundTokens: number
	timeoutMs: number
	tokensPerSecond?: number
}): { roundTokens: number; maxOutputTokens: number } {
	const rate = options.tokensPerSecond ?? ASSUMED_SUMMARY_TOKENS_PER_SECOND
	const affordable = Math.floor((rate * options.timeoutMs * SUMMARY_TIME_SHARE) / 1000)
	const maxOutputTokens = Math.max(
		MIN_SUMMARY_OUTPUT_TOKENS,
		Math.min(Math.floor(options.summaryRoundTokens / 4), affordable),
	)
	return {
		roundTokens: Math.min(
			options.summaryRoundTokens,
			maxOutputTokens * ROUND_TOKENS_PER_OUTPUT_TOKEN,
		),
		maxOutputTokens,
	}
}

/**
 * The summary model's speed after one more call: what a finished call measured, or half the previous
 * estimate after one that failed or timed out, so the next round is smaller.
 */
export function summarySpeedAfter(options: {
	previous?: number
	outcome: { outputTokens: number; durationMs: number } | 'failed'
}): number {
	const previous = options.previous ?? ASSUMED_SUMMARY_TOKENS_PER_SECOND
	if (options.outcome === 'failed') return Math.max(MIN_SUMMARY_TOKENS_PER_SECOND, previous / 2)
	const { outputTokens, durationMs } = options.outcome
	if (outputTokens < MIN_TIMED_OUTPUT_TOKENS || durationMs <= 0) return previous
	return Math.max(MIN_SUMMARY_TOKENS_PER_SECOND, (outputTokens * 1000) / durationMs)
}

/** Tells the summary model its output cap, which the SDK's prompt does not know about. */
export function capSummaryPrompt(prompt: string, maxOutputTokens: number): string {
	const limit = Math.floor(maxOutputTokens * 0.8)
	return `${prompt}\n\nHard limit: ${limit} tokens for the whole summary, including what you keep from a previous one. Condense older details to fit; output past the limit is cut off.`
}

/**
 * How long a summary may take in the middle of a turn. Nothing streams while it runs, so it has to end
 * well inside the stream's stall limit or the watchdog aborts the turn it was meant to save.
 */
export function midTurnSummaryTimeoutMs(options: {
	summaryTimeoutMs: number
	stallTimeoutMs: number
}): number {
	if (options.stallTimeoutMs <= 0) return options.summaryTimeoutMs
	return Math.min(options.summaryTimeoutMs, Math.floor(options.stallTimeoutMs / 2))
}

/**
 * Arms the session's native compaction, or disarms every layer when the agent's kill switch is off.
 * `compaction` is the definition's effective settings (`effectiveCompaction`), so what a settings screen
 * shows is what the session runs.
 */
export function applySessionCompaction(options: {
	session: CompactableSession
	compaction: { enabled: boolean; compactAfterTokens: number | null }
	compact: CompactionFunction
	/** Called instead of Think's `session:error` event when the compaction function throws. */
	onError?: (error: unknown) => void
}): void {
	const { session, compaction, compact, onError } = options
	const threshold = compaction.enabled ? compaction.compactAfterTokens : null
	session.onCompaction(threshold === null ? noCompaction : compact)
	if (onError) session.onCompactionError(onError)
	session.compactAfter(threshold ?? COMPACTION_OFF)
}
