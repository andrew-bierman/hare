import type { UIMessage } from 'ai'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChatQueuedMessages, ChatSlashMenu } from '../src/components/chat/chat-composer'
import { ConnectionBadgeView } from '../src/components/chat-header'
import {
	describeConnectionStatus,
	formatSlashMenuHeading,
	summarizeComposerDraft,
} from '../src/lib/chat-composer-ux'

describe('chat-composer-ux pure helpers', () => {
	it('summarizes draft metrics and hides indicator for short single-line input', () => {
		expect(summarizeComposerDraft('')).toEqual({
			chars: 0,
			lines: 0,
			estimatedTokens: 0,
			showIndicator: false,
		})
		expect(summarizeComposerDraft('hello world')).toEqual({
			chars: 11,
			lines: 1,
			estimatedTokens: 3,
			showIndicator: false,
		})
		expect(summarizeComposerDraft('line one\nline two')).toEqual({
			chars: 17,
			lines: 2,
			estimatedTokens: 5,
			showIndicator: true,
		})
		const longDraft = 'a'.repeat(240)
		expect(summarizeComposerDraft(longDraft)).toEqual({
			chars: 240,
			lines: 1,
			estimatedTokens: 60,
			showIndicator: true,
		})
	})

	it('formats slash-menu headings and describes connection states', () => {
		expect(formatSlashMenuHeading(1)).toContain('1 match')
		expect(formatSlashMenuHeading(4)).toContain('4 matches')
		expect(describeConnectionStatus('connected')).toMatchObject({
			label: 'Connected',
			showSpinner: false,
		})
		expect(describeConnectionStatus('reconnecting')).toMatchObject({
			label: 'Reconnecting',
			showSpinner: true,
		})
		expect(describeConnectionStatus('offline')).toMatchObject({
			label: 'Offline',
			showSpinner: false,
		})
	})
})

describe('ChatSlashMenu, ChatQueuedMessages, and ConnectionBadgeView SSR markup', () => {
	it('renders slash menu match count and keyboard hints', () => {
		const html = renderToStaticMarkup(
			createElement(ChatSlashMenu, {
				matches: [
					{
						slug: 'review',
						command: '/review',
						title: 'Code Review',
						description: 'Audit staged diff',
					},
					{
						slug: 'summarize',
						command: '/summarize',
						title: 'Summarize',
						description: 'Condense notes',
					},
				],
				activeIndex: 0,
				onActiveIndexChange: () => undefined,
				onSelect: () => undefined,
			}),
		)
		expect(html).toContain('Skills (2 matches)')
		expect(html).toContain('data-slash-menu-hints')
		expect(html).toContain('/review')
		expect(html).toContain('Code Review')
	})

	it('renders queued messages count and accessible cancel action', () => {
		const queuedMessages = [
			{ id: 'q1', role: 'user', parts: [{ type: 'text', text: 'Follow up question' }] },
		] as unknown as UIMessage[]
		const html = renderToStaticMarkup(
			createElement(ChatQueuedMessages, {
				queuedMessages,
				cancelling: false,
				onCancel: () => undefined,
			}),
		)
		expect(html).toContain('queued message')
		expect(html).toContain('Follow up question')
		expect(html).toContain('aria-label="Cancel queued message"')
	})

	it('renders ConnectionBadgeView screen-reader status when connected and visible badge when offline', () => {
		const connectedHtml = renderToStaticMarkup(
			createElement(ConnectionBadgeView, { status: 'connected' }),
		)
		expect(connectedHtml).toContain('role="status"')
		expect(connectedHtml).toContain('sr-only')
		expect(connectedHtml).toContain('Connected')

		const offlineHtml = renderToStaticMarkup(
			createElement(ConnectionBadgeView, { status: 'offline' }),
		)
		expect(offlineHtml).toContain('role="status"')
		expect(offlineHtml).toContain('Offline')
		expect(offlineHtml).not.toContain('sr-only')
	})
})
