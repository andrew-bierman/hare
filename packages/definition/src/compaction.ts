import type { AgentDefinition } from './schema'

/**
 * What Think's native session compaction runs with, once the kill switch is applied. `null` marks a layer
 * that does not run, so a settings screen can never show a threshold nothing enforces (L1).
 */
export type EffectiveCompaction =
	| {
			/** Off is the kill switch: no layer summarizes and nothing trims history. */
			enabled: false
			compactAfterTokens: null
			keepRecentTokens: null
			summaryRoundTokens: null
			summaryTimeoutMs: null
			overflowGuardTokens: null
	  }
	| {
			enabled: true
			/** Registered with `session.compactAfter()`; Think checks its stamped token estimate against it. */
			compactAfterTokens: number
			/** Tail budget `createCompactFunction()` keeps verbatim around the summary. */
			keepRecentTokens: number
			/** Older-message tokens one summary call covers at most. */
			summaryRoundTokens: number
			/** Abort for one summary call. */
			summaryTimeoutMs: number
			/** `contextOverflow.proactive.maxInputTokens`, keyed on the model's reported input tokens. */
			overflowGuardTokens: number | null
	  }

/** The layers Think arms for this definition's session; `HareChat` enforces exactly these. */
export function effectiveCompaction(session: AgentDefinition['session']): EffectiveCompaction {
	if (!session.compaction.enabled) {
		return {
			enabled: false,
			compactAfterTokens: null,
			keepRecentTokens: null,
			summaryRoundTokens: null,
			summaryTimeoutMs: null,
			overflowGuardTokens: null,
		}
	}
	return {
		enabled: true,
		compactAfterTokens: session.compactAfterTokens,
		keepRecentTokens: session.keepRecentTokens,
		summaryRoundTokens: session.summaryRoundTokens,
		summaryTimeoutMs: session.summaryTimeoutMs,
		overflowGuardTokens: session.overflowGuardTokens > 0 ? session.overflowGuardTokens : null,
	}
}

const US_INTEGER_FORMAT = new Intl.NumberFormat('en-US')
const tokens = (n: number) => `${US_INTEGER_FORMAT.format(n)} tokens`

/** The sentence the settings screens show for the compaction an agent actually runs (L1). */
export function compactionSummary(effective: EffectiveCompaction): string {
	if (!effective.enabled) {
		return 'Effective: Off. Nothing is summarized or trimmed, so a long thread can overflow the model.'
	}
	const guard =
		effective.overflowGuardTokens === null
			? 'The overflow guard is off.'
			: `A step whose input passes ${tokens(effective.overflowGuardTokens)} compacts first.`
	return `Effective: on. Summarizes after ${tokens(effective.compactAfterTokens)} by Think's estimate, keeps the newest ${tokens(effective.keepRecentTokens)} verbatim. Each summary covers up to ${tokens(effective.summaryRoundTokens)} and is abandoned after ${effective.summaryTimeoutMs / 1000} s. ${guard}`
}
