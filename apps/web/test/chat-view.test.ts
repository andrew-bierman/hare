import type { UIMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import {
	attachmentDisplayKind,
	awaitingOutput,
	chatBusy,
	chatErrorKind,
	chatErrorText,
	chatErrorVisibility,
	codeRun,
	connectionStatus,
	decisionError,
	estimateContextTokens,
	groupMessageParts,
	queuedIdsFromFrame,
	recentWindow,
	shownMessages,
	toolBadgeState,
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
		expect(chatErrorKind('WebSocket closed mid-stream')).toBe('connection')
		expect(chatErrorKind('cf-aig-request-timeout: 408 Request Timeout')).toBe('timeout')
		expect(chatErrorKind('429 Too Many Requests')).toBe('rate-limit')
		expect(chatErrorKind('502 Bad Gateway from AI Gateway')).toBe('provider')
		expect(chatErrorKind('Out of credits: add credits to keep chatting.')).toBe('refusal')
		expect(chatErrorKind('unexpected internal bug')).toBe('unknown')
	})

	it('points to settings when the model can no longer run, whatever its id contains', () => {
		for (const id of ['@cf/meta/llama-4', 'openai/gpt-502', 'custom-upstream/model']) {
			const message = `Model ${id} has no catalog price and cannot run turns.`
			expect(chatErrorKind(message)).toBe('model-unavailable')
			expect(chatErrorText(message)).toContain('Choose another model')
			expect(chatErrorText(message)).not.toContain('Try again')
		}
	})

	it('keeps busy while server stream, tool continuation, or recovery is active even when status is a stale socket error', () => {
		expect(chatBusy({ status: 'error', isStreaming: true })).toBe(true)
		expect(chatBusy({ status: 'error', isServerStreaming: true })).toBe(true)
		expect(chatBusy({ status: 'error', isRecovering: true })).toBe(true)
		expect(chatBusy({ status: 'error', isToolContinuation: true })).toBe(true)
		expect(chatBusy({ status: 'submitted' })).toBe(true)
		expect(chatBusy({ status: 'streaming' })).toBe(true)
		expect(chatBusy({ status: 'error' })).toBe(false)
		expect(chatBusy({ status: 'ready' })).toBe(false)
	})

	it('keeps busy while a mid-reply connection error waits for the socket to reconnect', () => {
		for (const connectionStatus of ['connecting', 'reconnecting', 'offline'] as const) {
			expect(
				chatBusy({
					status: 'error',
					message: 'WebSocket closed mid-stream',
					connectionStatus,
				}),
			).toBe(true)
		}
		expect(
			chatBusy({
				status: 'error',
				message: 'WebSocket closed mid-stream',
				connectionStatus: 'connected',
			}),
		).toBe(false)
		expect(
			chatBusy({
				status: 'error',
				message: 'cf-aig-request-timeout: 408 Request Timeout',
				connectionStatus: 'reconnecting',
			}),
		).toBe(false)
		expect(chatBusy({ status: 'error', connectionStatus: 'reconnecting' })).toBe(false)
	})

	it('hides a mid-reply socket error while the socket is not connected', () => {
		const base = {
			message: 'WebSocket closed mid-stream',
			status: 'error',
			isStreaming: false,
			isServerStreaming: false,
			isRecovering: false,
		}
		for (const connectionStatus of ['connecting', 'reconnecting', 'offline'] as const) {
			const view = chatErrorVisibility({ ...base, connectionStatus })
			expect(view.kind).toBe('connection')
			expect(view.showError).toBe(false)
			expect(view.hideTransientConnectionError).toBe(true)
			expect(view.clearError).toBe(false)
		}
	})

	it('hides and clears a mid-reply socket error once recovery, server streaming, or a replacement socket is active', () => {
		const base = {
			message: 'WebSocket closed mid-stream',
			status: 'error',
			connectionStatus: 'reconnecting' as const,
		}
		const recovering = chatErrorVisibility({ ...base, isRecovering: true })
		expect(recovering.showError).toBe(false)
		expect(recovering.hideTransientConnectionError).toBe(true)
		expect(recovering.clearError).toBe(true)

		const resuming = chatErrorVisibility({ ...base, isServerStreaming: true })
		expect(resuming.showError).toBe(false)
		expect(resuming.hideTransientConnectionError).toBe(true)
		expect(resuming.clearError).toBe(true)

		const streaming = chatErrorVisibility({ ...base, isStreaming: true })
		expect(streaming.showError).toBe(false)
		expect(streaming.clearError).toBe(true)

		const replaced = chatErrorVisibility({
			message: 'The connection to the agent closed mid-reply',
			status: 'error',
			connectionStatus: 'connected',
			socketReplaced: true,
		})
		expect(replaced.showError).toBe(false)
		expect(replaced.hideTransientConnectionError).toBe(true)
		expect(replaced.clearError).toBe(true)
	})

	it('keeps genuine timeout, refusal, and provider errors visible when connected and idle', () => {
		const base = {
			status: 'error',
			connectionStatus: 'connected' as const,
			isStreaming: false,
			isServerStreaming: false,
			isRecovering: false,
		}
		const timeout = chatErrorVisibility({
			...base,
			message: 'cf-aig-request-timeout: 408 Request Timeout',
		})
		expect(timeout.kind).toBe('timeout')
		expect(timeout.showError).toBe(true)
		expect(timeout.hideTransientConnectionError).toBe(false)
		expect(timeout.clearError).toBe(false)

		const refusal = chatErrorVisibility({
			...base,
			message: 'Out of credits: add credits to keep chatting.',
		})
		expect(refusal.kind).toBe('refusal')
		expect(refusal.showError).toBe(true)
		expect(refusal.hideTransientConnectionError).toBe(false)
		expect(refusal.clearError).toBe(false)

		const provider = chatErrorVisibility({
			...base,
			message: '502 Bad Gateway from AI Gateway',
		})
		expect(provider.kind).toBe('provider')
		expect(provider.showError).toBe(true)
		expect(provider.hideTransientConnectionError).toBe(false)
		expect(provider.clearError).toBe(false)

		const rateLimit = chatErrorVisibility({ ...base, message: '429 Too Many Requests' })
		expect(rateLimit.kind).toBe('rate-limit')
		expect(rateLimit.showError).toBe(true)
	})
})

describe('code runs', () => {
	const part = (output: unknown, type = 'tool-execute') =>
		({
			type,
			toolCallId: 't1',
			state: 'output-available',
			input: { code: 'async () => 1' },
			output,
		}) as Parameters<typeof toolBadgeState>[0]

	it('shows a paused run as awaiting approval, and rejected and failed runs as such', () => {
		const run = (status: string) => part({ status, executionId: 'exec_1' })
		expect(codeRun(run('paused'))).toEqual({ status: 'paused', executionId: 'exec_1' })
		expect(toolBadgeState(run('paused'))).toBe('approval-requested')
		expect(toolBadgeState(run('rejected'))).toBe('output-denied')
		expect(toolBadgeState(run('error'))).toBe('output-error')
		expect(toolBadgeState(run('completed'))).toBe('output-available')
	})

	it("ignores another tool's output that looks like a paused run", () => {
		const other = part({ status: 'paused', executionId: 'exec_1' }, 'tool-web_fetch')
		expect(codeRun(other)).toBeNull()
		expect(toolBadgeState(other)).toBe('output-available')
		expect(codeRun(part('text'))).toBeNull()
		expect(codeRun(part({ status: 'paused' }))).toBeNull()
	})

	it('reads a refused decision, which resolves instead of throwing', () => {
		expect(decisionError({ status: 'error', error: 'Moved on.' })).toBe('Moved on.')
		expect(decisionError({ status: 'error' })).toBe('The decision was not applied.')
		expect(decisionError({ status: 'completed', result: 1 })).toBeNull()
		expect(decisionError(undefined)).toBeNull()
	})
})

describe('context tokens and activity grouping', () => {
	it('estimates context tokens across text, reasoning, and tool parts', () => {
		const messages = [
			msg('u1', 'user', [{ type: 'text', text: '12345678' }]),
			msg('a1', 'assistant', [
				{ type: 'reasoning', text: '1234' },
				{
					type: 'tool-search',
					toolCallId: 't1',
					state: 'output-available',
					input: { q: 'test' },
					output: { ok: true },
				} as UIMessage['parts'][number],
			]),
		]
		expect(estimateContextTokens(messages)).toBeGreaterThan(3)
		expect(estimateContextTokens([])).toBe(0)
	})

	it('reuses tool part counts across calls and recounts when the part changes', () => {
		const big = { rows: 'x'.repeat(4_000) }
		const part = {
			type: 'tool-search',
			toolCallId: 't1',
			state: 'output-available',
			input: {},
			output: big,
		} as UIMessage['parts'][number]
		const message = msg('a1', 'assistant', [part])
		const stringify = vi.spyOn(JSON, 'stringify')
		const first = estimateContextTokens([message])
		const calls = stringify.mock.calls.length
		expect(estimateContextTokens([message])).toBe(first)
		expect(estimateContextTokens([msg('a1', 'assistant', [part])])).toBe(first)
		expect(stringify.mock.calls.length).toBe(calls)
		stringify.mockRestore()
		;(part as { output: unknown }).output = { rows: 'x'.repeat(8_000) }
		expect(estimateContextTokens([message])).toBeGreaterThan(first)
	})

	it('groups consecutive reasoning and non-approval tools into activity blocks while keeping approvals standalone', () => {
		const message = msg('a1', 'assistant', [
			{ type: 'step-start' },
			{ type: 'reasoning', text: 'thinking' },
			{
				type: 'tool-search',
				toolCallId: 't1',
				state: 'output-available',
				input: {},
				output: {},
			} as UIMessage['parts'][number],
			{
				type: 'tool-write',
				toolCallId: 't2',
				state: 'approval-requested',
				input: {},
				approval: { id: 'appr_1' },
			} as UIMessage['parts'][number],
			{
				type: 'tool-write',
				toolCallId: 't3',
				state: 'output-denied',
				input: {},
				approval: { id: 'appr_2', approved: false },
			} as UIMessage['parts'][number],
			{ type: 'source-url', sourceId: 's1', url: 'https://example.com', title: 'Example' },
			{ type: 'text', text: 'Final answer' },
		])
		const blocks = groupMessageParts(message)
		expect(blocks).toHaveLength(4)
		expect(blocks[0]?.kind).toBe('activity')
		if (blocks[0]?.kind === 'activity') {
			expect(blocks[0].entries).toHaveLength(2)
		}
		expect(blocks[1]?.kind).toBe('part')
		expect(blocks[2]?.kind).toBe('part')
		expect(blocks[3]?.kind).toBe('part')
	})

	it('groups interleaved file and activity blocks and handles empty tool parts', () => {
		const emptyTool = {
			type: 'tool-ping',
			toolCallId: 't0',
			state: 'input-streaming',
		} as UIMessage['parts'][number]
		const message = msg('a2', 'assistant', [
			{ type: 'file', mediaType: 'image/png', url: 'https://example.com/a.png' },
			{ type: 'file', mediaType: 'application/pdf', url: 'https://example.com/b.pdf' },
			emptyTool,
			{ type: 'text', text: 'Done' },
		])
		expect(estimateContextTokens([msg('a3', 'assistant', [emptyTool])])).toBe(0)
		const blocks = groupMessageParts(message)
		expect(blocks.map((b) => b.kind)).toEqual(['files', 'activity', 'part'])
		if (blocks[0]?.kind === 'files') {
			expect(blocks[0].id).toBe('a2-files-0')
			expect(blocks[0].entries).toHaveLength(2)
		}
		if (blocks[1]?.kind === 'activity') {
			expect(blocks[1].id).toBe('a2-activity-2')
		}
	})

	it('classifies attachment display kinds across media types and filename extensions', () => {
		expect(attachmentDisplayKind('image/png; charset=utf-8')).toBe('image')
		expect(attachmentDisplayKind('audio/mpeg')).toBe('audio')
		expect(attachmentDisplayKind(undefined, 'REPORT.PDF')).toBe('pdf')
		expect(attachmentDisplayKind('text/csv')).toBe('spreadsheet')
		expect(attachmentDisplayKind('application/octet-stream', 'App.TSX')).toBe('code')
		expect(attachmentDisplayKind('text/plain')).toBe('document')
		expect(attachmentDisplayKind('application/octet-stream')).toBe('file')
	})
})
