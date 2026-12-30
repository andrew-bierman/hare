import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { groupMessageParts } from '../src/lib/chat-view'
import {
	formatCompactBytes,
	formatElapsedDuration,
	formatToolCopyText,
	getActiveSecondTickerListenerCount,
	subscribeSecondTicker,
	summarizeActivityEntries,
	summarizeToolInput,
	summarizeToolOutput,
} from '../src/lib/tool-call-summary'

describe('summarizeToolInput', () => {
	it('prioritizes semantic keys and collapses whitespace cleanly', () => {
		expect(summarizeToolInput({ limit: 10, query: 'tanstack   router\nssr' })).toBe(
			'query: tanstack router ssr',
		)
		expect(summarizeToolInput({ url: 'https://hare.dev/docs' })).toBe('url: https://hare.dev/docs')
		expect(summarizeToolInput({ path: 'apps/web/src/chat.tsx' })).toBe(
			'path: apps/web/src/chat.tsx',
		)
	})

	it('never previews sensitive credential keys', () => {
		expect(
			summarizeToolInput({
				apiKey: 'sk-super-secret-123',
				authorization: 'Bearer abc',
				token: 'tok_live_999',
			}),
		).toBe('3 args')
		expect(
			summarizeToolInput({
				password: 'hunter2',
				region: 'us-west',
			}),
		).toBe('region: us-west')
	})

	it('truncates long strings and handles primitives and empty inputs', () => {
		const longText = 'a'.repeat(120)
		const preview = summarizeToolInput({ query: longText })
		expect(preview).toMatch(/^query: a+…$/)
		expect(preview!.length).toBeLessThanOrEqual(80)
		expect(summarizeToolInput({})).toBeNull()
		expect(summarizeToolInput(null)).toBeNull()
		expect(summarizeToolInput(['x', 'y'])).toBe('2 items')
	})
})

describe('summarizeToolOutput and formatCompactBytes', () => {
	it('formats compact byte sizes cleanly', () => {
		expect(formatCompactBytes(0)).toBe('0 B')
		expect(formatCompactBytes(512)).toBe('512 B')
		expect(formatCompactBytes(1536)).toBe('1.5 KB')
		expect(formatCompactBytes(24 * 1024)).toBe('24 KB')
		expect(formatCompactBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
	})

	it('summarizes multiline strings, arrays, objects, and errors', () => {
		const multiline = summarizeToolOutput('line 1\nline 2\nline 3', undefined)
		expect(multiline?.kind).toBe('ok')
		expect(multiline?.label).toMatch(/^3 lines · \d+ B$/)
		expect(multiline?.copyText).toBe('line 1\nline 2\nline 3')

		const list = summarizeToolOutput([{ id: 1 }, { id: 2 }], undefined)
		expect(list?.label).toMatch(/^2 items · \d+ B$/)
		expect(list?.copyText).toContain('"id": 1')

		const obj = summarizeToolOutput({ ok: true, count: 5 }, undefined)
		expect(obj?.label).toMatch(/^2 fields · \d+ B$/)

		const err = summarizeToolOutput(undefined, 'Permission denied')
		expect(err).toEqual({ kind: 'error', label: 'Error', copyText: 'Permission denied' })

		expect(summarizeToolOutput(null, undefined)).toBeNull()
		expect(formatToolCopyText({ a: 1 })).toContain('"a": 1')
	})
})

describe('summarizeActivityEntries', () => {
	it('counts reasoning, tool states, and unique tool preview names in one pass', () => {
		const message = {
			id: 'msg-1',
			role: 'assistant',
			parts: [
				{ type: 'reasoning', text: 'Planning steps' },
				{
					type: 'tool-web_search',
					toolCallId: 'tc-1',
					state: 'output-available',
					input: { query: 'hare' },
					output: 'ok',
				},
				{
					type: 'tool-read_file',
					toolCallId: 'tc-2',
					state: 'output-error',
					input: { path: 'a.ts' },
					errorText: 'not found',
				},
				{
					type: 'tool-web_search',
					toolCallId: 'tc-3',
					state: 'input-available',
					input: { query: 'cf' },
				},
				{
					type: 'tool-run_sql',
					toolCallId: 'tc-4',
					state: 'output-available',
					input: { sql: 'SELECT 1' },
					output: [],
				},
				{
					type: 'tool-send_email',
					toolCallId: 'tc-5',
					state: 'output-available',
					input: { subject: 'hi' },
					output: { sent: true },
				},
			],
		} as unknown as UIMessage

		const blocks = groupMessageParts(message)
		const activity = blocks.find((b) => b.kind === 'activity')
		expect(activity?.kind).toBe('activity')
		if (!activity || activity.kind !== 'activity') return

		const summary = summarizeActivityEntries(activity.entries, {
			streaming: true,
			totalParts: message.parts.length,
			hasRunningToolRun: () => false,
		})

		expect(summary.reasoningCount).toBe(1)
		expect(summary.toolCount).toBe(5)
		expect(summary.completedCount).toBe(3)
		expect(summary.errorCount).toBe(1)
		expect(summary.runningCount).toBe(1)
		expect(summary.hasRunning).toBe(true)
		expect(summary.headerLabel).toBe('Thinking · 5 tools')
		expect(summary.toolPreview).toBe('web search, read file, run sql +1')
	})
})

describe('shared second ticker and elapsed formatting', () => {
	it('formats elapsed durations cleanly', () => {
		expect(formatElapsedDuration(-100)).toBe('0s')
		expect(formatElapsedDuration(45_000)).toBe('45s')
		expect(formatElapsedDuration(125_000)).toBe('2m 5s')
	})

	it('shares a single listener set and cleans up on unsubscribe', () => {
		const before = getActiveSecondTickerListenerCount()
		const unsub1 = subscribeSecondTicker(() => undefined)
		const unsub2 = subscribeSecondTicker(() => undefined)
		expect(getActiveSecondTickerListenerCount()).toBe(before + 2)
		unsub1()
		expect(getActiveSecondTickerListenerCount()).toBe(before + 1)
		unsub2()
		expect(getActiveSecondTickerListenerCount()).toBe(before)
	})
})
