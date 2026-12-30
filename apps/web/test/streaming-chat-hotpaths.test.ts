import type { UIMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import {
	attachmentDisplayKind,
	chatErrorVisibility,
	messageText,
	recentWindow,
	shownMessages,
	toolTitle,
} from '@/lib/chat-view'
import { parseAsyncToolEventFrame } from '@/lib/hare-chat'
import { findMessageElement, highlightSegments, MESSAGE_ID_ATTRIBUTE } from '@/lib/thread-search'
import { summarizeToolOutput, utf8ByteLength } from '@/lib/tool-call-summary'

const makeMessage = (
	id: string,
	role: UIMessage['role'] = 'user',
	parts: UIMessage['parts'] = [],
): UIMessage => ({ id, role, parts })

describe('parseAsyncToolEventFrame', () => {
	it('skips JSON.parse for streaming delta frames and non-async broadcasts', () => {
		const parseSpy = vi.spyOn(JSON, 'parse')
		expect(
			parseAsyncToolEventFrame('{"type":"cf_agent_use_chat_response","body":"delta"}'),
		).toBeNull()
		expect(parseAsyncToolEventFrame('{"type":"cf_agent_chat_messages","messages":[]}')).toBeNull()
		expect(parseAsyncToolEventFrame(new Uint8Array([1, 2, 3]))).toBeNull()
		expect(parseSpy).not.toHaveBeenCalled()
		parseSpy.mockRestore()
	})

	it('parses valid hare_async_tool_event frames and rejects malformed ones safely', () => {
		const frame = JSON.stringify({
			type: 'hare_async_tool_event',
			event: {
				handleId: 'async_1',
				threadId: 'thread_1',
				toolCallId: 'tc_1',
				toolName: 'deep_research',
				status: 'running',
				startedAt: 1_000,
				deadlineAt: 61_000,
			},
		})
		expect(parseAsyncToolEventFrame(frame)).toEqual({
			handleId: 'async_1',
			threadId: 'thread_1',
			toolCallId: 'tc_1',
			toolName: 'deep_research',
			serverId: null,
			status: 'running',
			startedAt: 1_000,
			deadlineAt: 61_000,
			endedAt: null,
			summary: null,
			error: null,
		})
		expect(parseAsyncToolEventFrame('not-json hare_async_tool_event')).toBeNull()
		expect(parseAsyncToolEventFrame('{"type":"other","note":"hare_async_tool_event"}')).toBeNull()
	})
})

describe('chat-view streaming hot paths', () => {
	it('returns the original array reference in recentWindow when no compaction summary exists', () => {
		const messages = [makeMessage('m1'), makeMessage('m2', 'assistant')]
		expect(recentWindow(messages)).toBe(messages)

		const compacted = [
			makeMessage('m0'),
			makeMessage('compaction_old', 'assistant'),
			makeMessage('m1'),
			makeMessage('compaction_newest', 'assistant'),
			makeMessage('m2'),
			makeMessage('m3', 'assistant'),
		]
		expect(recentWindow(compacted).map((m) => m.id)).toEqual(['m2', 'm3'])
	})

	it('merges shownMessages without duplicates and preserves messageText across 0, 1, and N text parts', () => {
		const recent = [makeMessage('m2'), makeMessage('m3')]
		const older = [makeMessage('m1'), makeMessage('m2')]
		expect(shownMessages(recent, recent, []).map((m) => m.id)).toEqual(['m2', 'm3'])
		expect(shownMessages(recent, recent, older).map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])

		expect(messageText(makeMessage('empty', 'assistant', [{ type: 'step-start' }]))).toBe('')
		expect(
			messageText(makeMessage('one', 'assistant', [{ type: 'text', text: 'Single block' }])),
		).toBe('Single block')
		expect(
			messageText(
				makeMessage('multi', 'assistant', [
					{ type: 'reasoning', text: 'ignored' },
					{ type: 'text', text: 'First' },
					{ type: 'text', text: 'Second' },
				]),
			),
		).toBe('First\n\nSecond')
	})

	it('caches formatted tool titles and classifies attachments & errors identically', () => {
		expect(toolTitle('tool-run_query')).toBe('run query')
		expect(toolTitle('tool-run_query')).toBe('run query')
		expect(toolTitle('tool_srv99_list_issues')).toBe('list issues')

		expect(attachmentDisplayKind('text/typescript; charset=utf-8', 'index.ts')).toBe('code')
		expect(attachmentDisplayKind('application/octet-stream', 'schema.sql')).toBe('code')

		const idle = chatErrorVisibility({
			status: 'ready',
			message: undefined,
			connectionStatus: 'connected',
		})
		expect(idle.kind).toBe('unknown')
		expect(idle.showError).toBe(false)
	})
})

describe('utf8ByteLength and summarizeToolOutput', () => {
	it('matches TextEncoder byteLength across ASCII, multibyte UTF-8, emoji, and lone surrogates', () => {
		const encoder = new TextEncoder()
		const samples = [
			'',
			'plain ascii tool output\nline 2\nline 3',
			'Café résumé — naïve · 100 µs',
			'日本語テキストと絵文字 🚀⚡🦊👨‍👩‍👧‍👦',
			`lone-high-\ud800-and-low-\udc00-end-\ud83d`,
		]
		for (const sample of samples) {
			expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength)
		}
		const summary = summarizeToolOutput('alpha\nbeta\ngamma\ndelta', undefined)
		expect(summary).toEqual({
			kind: 'ok',
			label: '4 lines · 22 B',
			copyText: 'alpha\nbeta\ngamma\ndelta',
		})
	})
})

describe('thread-search selector fast path and cached highlight pattern', () => {
	it('uses direct querySelector with escaped CSS string when available', () => {
		const target = {} as HTMLElement
		const querySelector = vi.fn((selector: string) =>
			selector === `[${MESSAGE_ID_ATTRIBUTE}="msg_\\"quote\\\\slash"]` ? target : null,
		)
		const querySelectorAll = vi.fn(() => [])
		const root = { querySelector, querySelectorAll } as unknown as ParentNode

		expect(findMessageElement(root, 'msg_"quote\\slash')).toBe(target)
		expect(querySelector).toHaveBeenCalledTimes(1)
		expect(querySelectorAll).not.toHaveBeenCalled()
	})

	it('reuses cached query pattern across repeated snippet highlights for the same query', () => {
		const first = highlightSegments('Query the D1 database index', 'd1 index')
		const second = highlightSegments('Index scan on D1 table', 'd1 index')
		expect(first.filter((s) => s.match).map((s) => s.text)).toEqual(['D1', 'index'])
		expect(second.filter((s) => s.match).map((s) => s.text)).toEqual(['Index', 'D1'])
	})
})
