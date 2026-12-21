import { usageOf } from './spend'

/**
 * Whether a model step's reported input crossed the compaction trigger (Tern `tern.ts` `onStepEnd`).
 * The session's own trigger counts characters / 4 over stored messages, which undercounts JSON tool output
 * and ignores tool schemas; the model-reported input is the real size. Under `estimate` the session's own
 * trigger applies and this never fires.
 */
export function compactionDue(
	usage: unknown,
	session: { trigger: 'reported' | 'estimate'; compactAfterTokens: number },
): boolean {
	return session.trigger === 'reported' && usageOf(usage).input >= session.compactAfterTokens
}
