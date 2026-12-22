import { usageOf } from './spend'

/**
 * Whether a model step's reported input crossed the compaction trigger (Tern `tern.ts` `onStepEnd`).
 * Kept because @cloudflare/think 0.26.0 `ThinkSession.compactAfter()` ignores `_options` (`tokenCounter`
 * is deprecated) and only checks stamped per-row char/4 estimates, which undercount JSON tool output
 * and ignore tool schemas. Under `estimate`, Think's own `compactAfter()` applies and this never fires.
 */
export function compactionDue(
	usage: unknown,
	session: { trigger: 'reported' | 'estimate'; compactAfterTokens: number },
): boolean {
	return session.trigger === 'reported' && usageOf(usage).input >= session.compactAfterTokens
}
