import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { activityLabel } from '../src/lib/activity-label'
import { summarizeActivityEntries } from '../src/lib/tool-call-summary'

function label(parts: UIMessage['parts']) {
	const entries = parts.map((part, index) => ({ part, index }))
	const summary = summarizeActivityEntries(entries, {
		streaming: false,
		totalParts: parts.length,
		hasRunningToolRun: () => false,
	})
	return activityLabel(entries, summary)
}

const delegate = { type: 'tool-delegate', toolCallId: 'a', input: {} } as const

describe('activityLabel', () => {
	it('says what a step is doing without its technical name', () => {
		expect(label([{ ...delegate, state: 'input-available' }])).toBe('Asking a helper')
	})

	it('never sums up a failed step as done', () => {
		expect(label([{ ...delegate, state: 'output-error', errorText: 'AI_NoSuchToolError' }])).toBe(
			'1 step did not work',
		)
	})

	it('names what was done and what was refused', () => {
		expect(
			label([
				{ ...delegate, state: 'output-available', output: 'ok' },
				{
					type: 'tool-web_search',
					toolCallId: 'b',
					input: {},
					state: 'output-denied',
					approval: { id: 'x', approved: false },
				},
			]),
		).toBe('Asked a helper · Did not search the web')
	})
})
