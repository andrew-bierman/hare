import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import {
	awaitingOutput,
	chatErrorText,
	connectionStatus,
	queuedIdsFromFrame,
	recentWindow,
	shownMessages,
	toolTitle,
} from '../src/lib/chat-view'

const msg = (id: string, role: UIMessage['role'] = 'user', parts: UIMessage['parts'] = []) =>
	({ id, role, parts }) as UIMessage

describe('chat view', () => {
	it('reports the socket as connecting, then reconnecting after it was up, and offline first', () => {
		expect(connectionStatus({ online: true, identified: false, connectedBefore: false })).toBe(
			'connecting',
		)
		expect(connectionStatus({ online: true, identified: false, connectedBefore: true })).toBe(
			'reconnecting',
		)
		expect(connectionStatus({ online: false, identified: true, connectedBefore: true })).toBe(
			'offline',
		)
	})

	it('pages older messages in ahead of the window after the newest summary, without duplicates', () => {
		const messages = [msg('compaction_1', 'assistant'), msg('b'), msg('c', 'assistant')]
		const recent = recentWindow(messages)
		expect(recent.map((m) => m.id)).toEqual(['b', 'c'])
		expect(shownMessages(messages, recent, []).map((m) => m.id)).toEqual(['compaction_1', 'b', 'c'])
		expect(shownMessages(messages, recent, [msg('a'), msg('b')]).map((m) => m.id)).toEqual([
			'a',
			'b',
			'c',
		])
	})

	it('shows the working indicator until the reply has output, and again after a tool returns', () => {
		expect(awaitingOutput(msg('u'))).toBe(true)
		expect(awaitingOutput(msg('a', 'assistant', [{ type: 'step-start' }]))).toBe(true)
		expect(awaitingOutput(msg('a', 'assistant', [{ type: 'text', text: 'hi' }]))).toBe(false)
		const tool = {
			type: 'tool-search',
			toolCallId: 't',
			state: 'output-available',
			input: {},
			output: {},
		} as UIMessage['parts'][number]
		expect(awaitingOutput(msg('a', 'assistant', [tool]))).toBe(true)
	})

	it('reads queued ids from message frames only', () => {
		const frame = JSON.stringify({ type: 'cf_agent_chat_messages', queuedMessageIds: ['q1', 2] })
		expect(queuedIdsFromFrame(frame)).toEqual(['q1'])
		expect(queuedIdsFromFrame(JSON.stringify({ type: 'cf_agent_chat_messages' }))).toEqual([])
		expect(queuedIdsFromFrame(JSON.stringify({ type: 'other' }))).toBeUndefined()
		expect(queuedIdsFromFrame('not json cf_agent_chat_messages')).toBeUndefined()
	})

	it('titles tools without part or MCP prefixes', () => {
		expect(toolTitle('tool-web_search')).toBe('web search')
		expect(toolTitle('tool_abc123_get_page')).toBe('get page')
	})

	it('surfaces timeout, rate-limit, and gateway errors clearly instead of collapsing them', () => {
		expect(chatErrorText('WebSocket closed mid-stream')).toContain('closed mid-reply')
		expect(chatErrorText('cf-aig-request-timeout: 408 Request Timeout')).toContain('timed out')
		expect(chatErrorText('The model timed out before answering (504 Gateway Timeout)')).toContain(
			'timed out',
		)
		expect(chatErrorText('429 Too Many Requests')).toContain('rate-limited')
		expect(chatErrorText('502 Bad Gateway from AI Gateway')).toContain('upstream model provider')
		expect(chatErrorText('unexpected internal bug')).toBe(
			'Something went wrong on our side. Try again in a moment.',
		)
		expect(chatErrorText(undefined)).toBe(
			'Something went wrong on our side. Try again in a moment.',
		)
	})
})
