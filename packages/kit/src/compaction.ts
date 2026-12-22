/**
 * Think 0.26's native session compaction (`agents/sessions`): the agent registers a compaction function
 * with `session.onCompaction()` and arms it with `session.compactAfter()`, and Think decides when to run it —
 * after a stored message once its stamped token estimate crosses the threshold, and through its own overflow
 * layers, which reuse the same function. Nothing here reads usage or trims history; this only arms or
 * disarms the session for the definition as it stands.
 */
import type { CompactionFunction } from 'agents/sessions'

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
