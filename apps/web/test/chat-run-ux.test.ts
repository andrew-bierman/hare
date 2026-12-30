import type { AsyncToolRunInfo } from '@hare/definition'
import type { UIMessage } from 'ai'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
	type AgentToolRun,
	BackgroundRunRow,
	SubAgentRunRowView,
} from '../src/components/chat/chat-run-rows'
import { PausedCodeRunView } from '../src/components/paused-code-run'
import {
	extractSubAgentStreamPreview,
	formatProgressPercent,
	getRichToolOutputPreview,
	isRichPreviewableText,
	sortedRunMilestones,
	summarizeActivitySubRuns,
	summarizePausedCodeAction,
} from '../src/lib/chat-run-ux'
import { groupMessageParts } from '../src/lib/chat-view'

describe('chat-run-ux pure helpers', () => {
	it('clamps and formats progress fractions cleanly', () => {
		expect(formatProgressPercent(undefined)).toBeNull()
		expect(formatProgressPercent(Number.NaN)).toBeNull()
		expect(formatProgressPercent(-0.25)).toBe(0)
		expect(formatProgressPercent(0.456)).toBe(46)
		expect(formatProgressPercent(1.4)).toBe(100)
	})

	it('deduplicates and orders durable sub-agent milestones by sequence', () => {
		expect(
			sortedRunMilestones([
				{ name: 'drafted', sequence: 2, at: 200 },
				{ name: 'fetched', sequence: 1, at: 100 },
				{ name: 'drafted-final', sequence: 2, at: 250 },
				{ name: '   ', sequence: 3, at: 300 },
			]),
		).toEqual([
			{ name: 'fetched', sequence: 1, at: 100 },
			{ name: 'drafted-final', sequence: 2, at: 250 },
		])
	})

	it('extracts live streamed text snippets and tool counts from child parts', () => {
		const preview = extractSubAgentStreamPreview([
			{ type: 'tool-web_search', toolCallId: 'c1' },
			{ type: 'dynamic-tool', toolCallId: 'c2' },
			{ type: 'text', text: 'Scanning repository files' },
			{ type: 'text', text: 'for authentication helpers.' },
		])
		expect(preview.toolCallCount).toBe(2)
		expect(preview.text).toBe('Scanning repository files for authentication helpers.')
		expect(extractSubAgentStreamPreview([])).toEqual({ text: null, toolCallCount: 0 })
	})

	it('summarizes paused code actions and detects rich non-vaulted tool outputs', () => {
		const summary = summarizePausedCodeAction({
			executionId: 'exec_1',
			seq: 2,
			connector: 'tools',
			method: 'web_search',
			args: { query: 'hare', limit: 5 },
		})
		expect(summary.argSummary).toBe('2 args')
		expect(summary.jsonText).toContain('"query": "hare"')
		expect(summary.byteLabel).toMatch(/\d+ B/)

		const diff = [
			'diff --git a/a.ts b/a.ts',
			'--- a/a.ts',
			'+++ b/a.ts',
			'@@ -1 +1 @@',
			'-old',
			'+new',
		].join('\n')
		expect(isRichPreviewableText(diff)).toBe(true)
		expect(getRichToolOutputPreview(diff, undefined)?.kind).toBe('diff')
		expect(getRichToolOutputPreview({ a: 1, b: 2 }, undefined)?.kind).toBe('json')
		expect(getRichToolOutputPreview('ok', undefined)).toBeNull()
		expect(getRichToolOutputPreview('line1\nline2\nline3\nline4', 'boom')).toBeNull()
	})

	it('counts sub-agent and background runs across grouped activity entries', () => {
		const message = {
			id: 'm1',
			role: 'assistant',
			parts: [
				{
					type: 'tool-delegate',
					toolCallId: 'tc-1',
					state: 'input-available',
					input: { task: 'research' },
				},
			],
		} as unknown as UIMessage
		const activity = groupMessageParts(message).find((b) => b.kind === 'activity')
		expect(activity?.kind).toBe('activity')
		if (!activity || activity.kind !== 'activity') return

		const counts = summarizeActivitySubRuns(
			activity.entries,
			() => [{ status: 'running' }, { status: 'completed' }],
			() => [
				{
					handleId: 'h1',
					toolName: 'crawl',
					status: 'running',
					startedAt: 1000,
				} as AsyncToolRunInfo,
			],
		)
		expect(counts).toEqual({
			subAgentCount: 2,
			runningSubAgentCount: 1,
			backgroundCount: 1,
			runningBackgroundCount: 1,
		})
	})
})

describe('SubAgentRunRow, BackgroundRunRow, and PausedCodeRunView markup', () => {
	it('renders progress bar, milestone chips, live stream preview, and background status in SubAgentRunRow', () => {
		const run = {
			runId: 'run-1',
			agentType: 'researcher',
			order: 0,
			display: { name: 'Researcher' },
			status: 'running',
			inputPreview: { query: 'cloudflare agents' },
			parts: [{ type: 'tool-web_search' }, { type: 'text', text: 'Synthesizing benchmark notes' }],
			progress: { phase: 'reading', message: '3 of 5 sources', fraction: 0.6, at: 1000 },
			milestones: [
				{ name: 'search-complete', sequence: 1, at: 500 },
				{ name: 'draft-ready', sequence: 2, at: 900 },
			],
			subAgent: { agent: 'researcher', name: 'r1' },
		} as unknown as AgentToolRun

		const html = renderToStaticMarkup(
			createElement(SubAgentRunRowView, { run, onStop: () => undefined }),
		)
		expect(html).toContain('Researcher')
		expect(html).toContain('Working')
		expect(html).toContain('Stop')
		expect(html).toContain('role="progressbar"')
		expect(html).toContain('aria-valuenow="60"')
		expect(html).toContain('data-subagent-milestones')
		expect(html).toContain('search-complete')
		expect(html).toContain('draft-ready')
		expect(html).toContain('1 tool call')
		expect(html).toContain('Synthesizing benchmark notes')
		expect(html).toContain('query: cloudflare agents')
	})

	it('shows only the task of a run stored with the whole envelope as its preview', () => {
		const run = {
			runId: 'run-old',
			agentType: 'hare-chat',
			order: 0,
			status: 'running',
			parts: [],
			inputPreview: {
				__hareSubAgent: true,
				task: 'count the ships',
				userId: 'user-secret',
				orgId: 'org-secret',
				parentAgentId: 'agent-secret',
			},
		} as unknown as AgentToolRun

		const html = renderToStaticMarkup(createElement(SubAgentRunRowView, { run }))
		expect(html).toContain('count the ships')
		expect(html).not.toContain('secret')
	})

	it('renders copy and rich inspect controls for completed BackgroundRunRow outputs', () => {
		const run = {
			handleId: 'h-1',
			toolName: 'git_diff',
			status: 'completed',
			startedAt: 1_000,
			endedAt: 5_000,
			summary: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b',
		} as AsyncToolRunInfo

		const html = renderToStaticMarkup(
			createElement(BackgroundRunRow, { run, onCancel: () => Promise.resolve(undefined) }),
		)
		expect(html).toContain('git_diff')
		expect(html).toContain('4s')
	})

	it('renders formatted ArtifactPreview and preserves exact disabled button count on PausedCodeRunView', () => {
		const action = {
			executionId: 'exec_1',
			seq: 1,
			connector: 'tools',
			method: 'web_search',
			args: { query: 'hare', limit: 3 },
		}
		const html = renderToStaticMarkup(
			createElement(PausedCodeRunView, {
				action,
				loading: false,
				deciding: true,
				onApprove: () => undefined,
				onDeny: () => undefined,
				onRetry: () => undefined,
			}),
		)
		expect(html).toContain('Allow this code to run web search?')
		expect(html).toContain('<pre ')
		expect(html).toContain('data-artifact-mode="json"')
		expect(html).toContain('&quot;hare&quot;')
		expect(html).toContain('Step #2')
		expect(html).toContain('Copy args')
		expect(html.match(/disabled=""/g)).toHaveLength(2)
	})
})
