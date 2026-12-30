import type { CodeHighlighterPlugin } from '@streamdown/code'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
	CodeBlock,
	CodeBlockActions,
	CodeBlockCopyButton,
	CodeBlockFilename,
	CodeBlockHeader,
	CodeBlockTitle,
	CodeBlockWrapButton,
} from '../src/components/ai-elements/code-block'
import {
	configureCodeBlockHighlightForTests,
	getCachedTokens,
	highlightCode,
	subscribeHighlight,
	type TokenizedCode,
} from '../src/components/ai-elements/code-block-highlight'
import { ToolInput, ToolOutput } from '../src/components/ai-elements/tool'
import {
	countWorkflowRunsByStatus,
	LiveRunDuration,
	WorkflowRunFilterBar,
} from '../src/components/workflow-run-observability'

afterEach(() => {
	configureCodeBlockHighlightForTests()
})

describe('CodeBlock highlighting deduplication and UX controls', () => {
	it('deduplicates concurrent in-flight highlight requests and delivers to all subscribers', async () => {
		let highlightCalls = 0
		let resolvePlugin!: (plugin: CodeHighlighterPlugin) => void
		const pluginPromise = new Promise<CodeHighlighterPlugin>((resolve) => {
			resolvePlugin = resolve
		})

		configureCodeBlockHighlightForTests(() => pluginPromise)

		const received: TokenizedCode[] = []
		expect(highlightCode('const x = 1', 'typescript', (r) => received.push(r))).toBeNull()
		expect(highlightCode('const x = 1', 'typescript', (r) => received.push(r))).toBeNull()

		resolvePlugin({
			highlight: () => {
				highlightCalls += 1
				return {
					bg: '#fff',
					fg: '#000',
					tokens: [[{ content: 'const x = 1', color: '#000' }]],
				} as never
			},
		} as unknown as CodeHighlighterPlugin)

		await pluginPromise
		await Promise.resolve()

		expect(highlightCalls).toBe(1)
		expect(received).toHaveLength(2)
		expect(getCachedTokens('const x = 1', 'typescript')?.bg).toBe('#fff')

		// A component effect that runs after the cache is filled must still receive tokens.
		const late: TokenizedCode[] = []
		const unsubscribe = subscribeHighlight('const x = 1', 'typescript', (r) => late.push(r))
		unsubscribe()
		expect(late).toHaveLength(1)
		expect(late[0]?.bg).toBe('#fff')
	})

	it('renders accessible CodeBlockCopyButton and word-wrap controls in SSR', () => {
		const html = renderToStaticMarkup(
			createElement(
				CodeBlock,
				{
					code: 'console.log("hello world")',
					language: 'typescript',
					wordWrap: true,
				},
				createElement(
					CodeBlockHeader,
					null,
					createElement(CodeBlockTitle, null, createElement(CodeBlockFilename, null, 'demo.ts')),
					createElement(
						CodeBlockActions,
						null,
						createElement(CodeBlockWrapButton),
						createElement(CodeBlockCopyButton),
					),
				),
			),
		)
		expect(html).toContain('aria-label="Copy code"')
		expect(html).toContain('aria-label="Disable word wrap"')
		expect(html).toContain('aria-pressed="true"')
		expect(html).toContain('data-word-wrap="true"')
		expect(html).toContain('whitespace-pre-wrap')
	})

	it('wires word-wrap and copy controls into production tool code blocks', () => {
		const inputHtml = renderToStaticMarkup(
			createElement(ToolInput, { input: { query: 'hello world' } }),
		)
		expect(inputHtml).toContain('aria-label="Enable word wrap"')
		expect(inputHtml).toContain('aria-label="Copy code"')

		const outputHtml = renderToStaticMarkup(
			createElement(ToolOutput, { output: { ok: true }, errorText: undefined }),
		)
		expect(outputHtml).toContain('aria-label="Enable word wrap"')
		expect(outputHtml).toContain('aria-label="Copy code"')
	})
})

describe('Workflow run observability status counts and live duration leaf', () => {
	it('buckets workflow run counts cleanly in a single pass', () => {
		expect(
			countWorkflowRunsByStatus([
				{ status: 'queued' },
				{ status: 'running' },
				{ status: 'waiting' },
				{ status: 'completed' },
				{ status: 'completed' },
				{ status: 'failed' },
				{ status: 'cancelled' },
			]),
		).toEqual({
			all: 7,
			active: 3,
			completed: 2,
			failed: 1,
		})
	})

	it('renders status counts in WorkflowRunFilterBar when provided', () => {
		const html = renderToStaticMarkup(
			createElement(WorkflowRunFilterBar, {
				statusFilter: 'active',
				searchQuery: '',
				showSearch: true,
				counts: { all: 7, active: 3, completed: 2, failed: 1 },
				onStatusFilterChange: () => undefined,
				onSearchQueryChange: () => undefined,
			}),
		)
		expect(html).toContain('All (7)')
		expect(html).toContain('Active (3)')
		expect(html).toContain('Completed (2)')
		expect(html).toContain('Failed (1)')
	})

	it('renders static completed duration and active live duration appropriately', () => {
		const completedHtml = renderToStaticMarkup(
			createElement(LiveRunDuration, {
				startedAt: 1_000,
				endedAt: 6_000,
				active: false,
				prefix: ' · ',
			}),
		)
		expect(completedHtml).toContain('data-live-duration="false"')
		expect(completedHtml).toContain('5.0s')

		const activeHtml = renderToStaticMarkup(
			createElement(LiveRunDuration, {
				startedAt: Date.now() - 4_000,
				endedAt: null,
				active: true,
			}),
		)
		// Renders nothing until hydration, like `Elapsed`, so SSR never shows a fake 0ms.
		expect(activeHtml).toBe('')

		const inactiveWithoutEnd = renderToStaticMarkup(
			createElement(LiveRunDuration, {
				startedAt: 1_000,
				endedAt: null,
				active: false,
			}),
		)
		expect(inactiveWithoutEnd).toBe('')
	})
})
