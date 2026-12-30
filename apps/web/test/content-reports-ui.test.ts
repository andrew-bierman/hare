import { describe, expect, it } from 'vitest'
import { reportAction } from '../src/components/chat/chat-message'
import { contentReportPayload } from '../src/lib/chat-view'

describe('report message', () => {
	it('sends the message and conversation ids to POST /api/v1/reports', () => {
		expect(contentReportPayload('msg_1', 'agent_1')).toEqual({
			messageId: 'msg_1',
			conversationId: 'agent_1',
			reason: 'other',
		})
	})

	it('names each state and disables the item once sent', () => {
		expect(reportAction({ pending: false, reported: false })).toEqual({
			label: 'Report Message',
			busy: false,
			disabled: false,
		})
		expect(reportAction({ pending: true, reported: false })).toEqual({
			label: 'Reporting message',
			busy: true,
			disabled: true,
		})
		expect(reportAction({ pending: false, reported: true })).toEqual({
			label: 'Message reported',
			busy: false,
			disabled: true,
		})
	})
})
