import { describe, expect, it } from 'vitest'
import {
	deriveNextChatAnnouncement,
	formatCompletedReplyAnnouncement,
} from '../src/lib/chat-announcements'

describe('formatCompletedReplyAnnouncement', () => {
	it('normalizes whitespace and prefixes the agent name', () => {
		expect(formatCompletedReplyAnnouncement('Planner', '  Hello\n\nworld  ')).toBe(
			'Planner: Hello world',
		)
	})

	it('falls back to a short status when a reply has no text', () => {
		expect(formatCompletedReplyAnnouncement('Planner', '   ')).toBe('Planner replied.')
	})

	it('truncates long replies to a concise excerpt', () => {
		const long = 'a'.repeat(300)
		const formatted = formatCompletedReplyAnnouncement('Hare', long)
		expect(formatted.startsWith('Hare: ')).toBe(true)
		expect(formatted.endsWith('…')).toBe(true)
		expect(formatted.length).toBeLessThanOrEqual('Hare: '.length + 240)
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
		expect(completed.announcement).toBe('Planner: Final answer')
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

	it('announces new visible errors once without repeating', () => {
		const first = deriveNextChatAnnouncement(
			{ streamingReplyId: null, shownError: undefined },
			{
				streamingReplyId: null,
				lastAssistantMessage: null,
				shownError: 'Rate limited',
				agentName: 'Planner',
			},
		)
		expect(first.announcement).toBe('Error: Rate limited')

		const same = deriveNextChatAnnouncement(first.state, {
			streamingReplyId: null,
			lastAssistantMessage: null,
			shownError: 'Rate limited',
			agentName: 'Planner',
		})
		expect(same.announcement).toBeNull()
	})
})
