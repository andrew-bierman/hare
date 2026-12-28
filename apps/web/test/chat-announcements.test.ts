import { describe, expect, it } from 'vitest'
import {
	deriveNextChatAnnouncement,
	formatCompletedReplyAnnouncement,
} from '../src/lib/chat-announcements'

describe('formatCompletedReplyAnnouncement', () => {
	it('announces the agent name and word count without duplicating message text', () => {
		expect(formatCompletedReplyAnnouncement('Planner', '  Hello\n\nworld  ')).toBe(
			'Planner replied (2 words).',
		)
		expect(formatCompletedReplyAnnouncement('Planner', 'Done')).toBe('Planner replied (1 word).')
	})

	it('falls back to a short status when a reply has no text', () => {
		expect(formatCompletedReplyAnnouncement('Planner', '   ')).toBe('Planner replied.')
		expect(formatCompletedReplyAnnouncement('  ', '')).toBe('Agent replied.')
	})
})

describe('deriveNextChatAnnouncement', () => {
	it('announces when a streaming assistant reply completes', () => {
		const initial = { streamingReplyId: null, shownError: undefined }
		const streaming = deriveNextChatAnnouncement(initial, {
			streamingReplyId: 'msg_1',
			lastAssistantMessage: { id: 'msg_1', text: 'Partial' },
			shownError: undefined,
			agentName: 'Planner',
		})
		expect(streaming.announcement).toBeNull()

		const completed = deriveNextChatAnnouncement(streaming.state, {
			streamingReplyId: null,
			lastAssistantMessage: { id: 'msg_1', text: 'Final answer' },
			shownError: undefined,
			agentName: 'Planner',
		})
		expect(completed.announcement).toBe('Planner replied (2 words).')
	})

	it('does not announce pre-existing history on initial load', () => {
		const res = deriveNextChatAnnouncement(
			{ streamingReplyId: null, shownError: undefined },
			{
				streamingReplyId: null,
				lastAssistantMessage: { id: 'msg_old', text: 'Loaded from history' },
				shownError: undefined,
				agentName: 'Planner',
			},
		)
		expect(res.announcement).toBeNull()
	})

	it('announces new visible errors once without duplicating the error text', () => {
		const first = deriveNextChatAnnouncement(
			{ streamingReplyId: null, shownError: undefined },
			{
				streamingReplyId: null,
				lastAssistantMessage: null,
				shownError: 'Rate limited',
				agentName: 'Planner',
			},
		)
		expect(first.announcement).toBe('Planner hit an error.')

		const same = deriveNextChatAnnouncement(first.state, {
			streamingReplyId: null,
			lastAssistantMessage: null,
			shownError: 'Rate limited',
			agentName: 'Planner',
		})
		expect(same.announcement).toBeNull()
	})
})
