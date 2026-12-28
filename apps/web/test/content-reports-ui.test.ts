import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReportMessageActionView } from '../src/components/chat'
import { contentReportPayload } from '../src/lib/chat-view'

const render = (pending: boolean, reported: boolean) =>
	renderToStaticMarkup(
		createElement(ReportMessageActionView, { pending, reported, onReport: () => {} }),
	)

describe('ReportMessageActionView', () => {
	it('sends the message and conversation ids to POST /api/v1/reports', () => {
		expect(contentReportPayload('msg_1', 'agent_1')).toEqual({
			messageId: 'msg_1',
			conversationId: 'agent_1',
			reason: 'other',
		})
	})

	it('labels the report action for assistive technology and disables it while saving', () => {
		const idle = render(false, false)
		expect(idle).toContain('aria-label="Report Message"')
		expect(idle).toContain('Report Message')
		expect(idle).not.toContain('disabled=""')

		const pending = render(true, false)
		expect(pending).toContain('aria-label="Reporting message"')
		expect(pending).toContain('aria-busy="true"')
		expect(pending).toContain('disabled=""')

		const reported = render(false, true)
		expect(reported).toContain('aria-label="Message reported"')
		expect(reported).toContain('disabled=""')
	})
})
