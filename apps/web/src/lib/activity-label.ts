// The one line over a reply's steps, in the same plain words as the steps themselves.
import { isToolUIPart } from 'ai'
import { codeRun, type groupMessageParts, toolBadgeState } from '@/lib/chat-view'
import { doneLine, plainActivity } from '@/lib/plain-activity'
import {
	type ActivityEntriesSummary,
	toolName,
	toolPartDisplayTitle,
} from '@/lib/tool-call-summary'

type ActivityEntries = Extract<
	ReturnType<typeof groupMessageParts>[number],
	{ kind: 'activity' }
>['entries']

/** A step as a sentence: what it is doing, did, or could not do. */
export function stepSentence(
	state: ReturnType<typeof toolBadgeState>,
	{ ask, doing, done }: ReturnType<typeof plainActivity>,
): string {
	if (state === 'output-error') return `Could not ${ask}`
	if (state === 'output-denied') return `Did not ${ask}`
	if (state === 'output-available') return done
	return doing
}

export function activityLabel(entries: ActivityEntries, summary: ActivityEntriesSummary): string {
	const steps = entries.flatMap(({ part }) => {
		if (!isToolUIPart(part)) return []
		const words = plainActivity({ name: toolName(part), title: toolPartDisplayTitle(part) })
		// A code run waiting for approval reads as finished on its part.
		const state = codeRun(part) ? toolBadgeState(part) : part.state
		return [{ state, words }]
	})
	if (summary.approvalCount > 0 || steps.some((s) => s.state === 'approval-requested'))
		return 'Waiting for your OK'
	const running = steps.find((s) => s.state.startsWith('input-'))
	if (running) return running.words.doing
	if (summary.hasRunning) return 'Working…'

	const done = steps.filter((s) => s.state === 'output-available').map((s) => s.words.done)
	const failed = steps.filter((s) => s.state === 'output-error').length
	const denied = steps
		.filter((s) => s.state === 'output-denied')
		.map((s) => stepSentence(s.state, s.words))
	// With tools, only what really ran is summed up as done.
	return [
		done.length > 0 || steps.length === 0 ? doneLine(done) : null,
		...new Set(denied),
		failed > 0 ? `${failed} ${failed === 1 ? 'step' : 'steps'} did not work` : null,
	]
		.filter(Boolean)
		.join(' · ')
}
