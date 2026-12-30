import type { UIMessage } from 'ai'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
	areMessageBlockPropsEqual,
	type ChatMessageBlockProps,
} from '../src/components/chat/chat-message'
import { MessageFileAttachments, partitionFileEntries } from '../src/components/chat-attachments'
import type { MessagePartEntry } from '../src/lib/chat-view'

const noopApproval = () => undefined
const noopRuns = () => []
const noopAsyncRuns = () => []
const noopCancel = async () => undefined

const baseProps = (overrides: Partial<ChatMessageBlockProps>): ChatMessageBlockProps => ({
	block: { kind: 'part', entry: { part: { type: 'text', text: 'hello' }, index: 0 } },
	messageId: 'msg_1',
	role: 'assistant',
	totalParts: 2,
	streaming: true,
	onApprovalResponse: noopApproval,
	getRunsForToolCall: noopRuns,
	getAsyncRunsForToolCall: noopAsyncRuns,
	onCancelAsyncTool: noopCancel,
	...overrides,
})

describe('areMessageBlockPropsEqual', () => {
	it('treats freshly wrapped activity blocks with identical part refs and totalParts as equal', () => {
		const reasoningPart: UIMessage['parts'][number] = { type: 'reasoning', text: 'thinking' }
		const prev = baseProps({
			block: {
				kind: 'activity',
				id: 'msg_1-activity-0',
				entries: [{ part: reasoningPart, index: 0 }],
			},
		})
		const next = baseProps({
			block: {
				kind: 'activity',
				id: 'msg_1-activity-0',
				entries: [{ part: reasoningPart, index: 0 }],
			},
		})
		expect(areMessageBlockPropsEqual(prev, next)).toBe(true)
	})

	it('returns false when the active text part updates or totalParts changes for an activity block', () => {
		const reasoningPart: UIMessage['parts'][number] = { type: 'reasoning', text: 'thinking' }
		const prevActivity = baseProps({
			totalParts: 2,
			block: {
				kind: 'activity',
				id: 'msg_1-activity-0',
				entries: [{ part: reasoningPart, index: 0 }],
			},
		})
		const nextActivity = baseProps({
			totalParts: 3,
			block: {
				kind: 'activity',
				id: 'msg_1-activity-0',
				entries: [{ part: reasoningPart, index: 0 }],
			},
		})
		expect(areMessageBlockPropsEqual(prevActivity, nextActivity)).toBe(false)

		const prevText = baseProps({
			block: { kind: 'part', entry: { part: { type: 'text', text: 'hi' }, index: 1 } },
		})
		const nextText = baseProps({
			block: { kind: 'part', entry: { part: { type: 'text', text: 'hi there' }, index: 1 } },
		})
		expect(areMessageBlockPropsEqual(prevText, nextText)).toBe(false)
	})
})

describe('partitionFileEntries and MessageFileAttachments SSR', () => {
	it('partitions images, audio, and downloadable files in a single pass and omits closed dialogs', () => {
		const imageEntry: MessagePartEntry = {
			index: 0,
			part: {
				type: 'file',
				mediaType: 'image/png',
				filename: 'diagram.png',
				url: '/api/v1/orgs/o/agents/a/files/img_1',
			},
		}
		const audioEntry: MessagePartEntry = {
			index: 1,
			part: {
				type: 'file',
				mediaType: 'audio/mpeg',
				filename: 'clip.mp3',
				url: '/api/v1/orgs/o/agents/a/files/aud_1',
			},
		}
		const pdfEntry: MessagePartEntry = {
			index: 2,
			part: {
				type: 'file',
				mediaType: 'application/pdf',
				filename: 'report.pdf',
				url: '/api/v1/orgs/o/agents/a/files/doc_1',
			},
		}

		const partitioned = partitionFileEntries([imageEntry, audioEntry, pdfEntry])
		expect(partitioned.images.map((item) => item.part.filename)).toEqual(['diagram.png'])
		expect(partitioned.audio.map((item) => item.part.filename)).toEqual(['clip.mp3'])
		expect(partitioned.files.map((item) => [item.part.filename, item.kind])).toEqual([
			['report.pdf', 'pdf'],
		])

		const html = renderToStaticMarkup(
			createElement(MessageFileAttachments, {
				messageId: 'msg_files',
				entries: [imageEntry, pdfEntry],
				alignEnd: false,
			}),
		)
		expect(html).toContain('Preview diagram.png')
		expect(html).toContain('report.pdf')
		expect(html).not.toContain('Full-size image attachment')
	})
})
