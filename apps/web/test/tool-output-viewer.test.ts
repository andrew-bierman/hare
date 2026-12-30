import { extractVaultedToolOutputRef, type ToolOutputSlice } from '@hare/kit/browser'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ToolOutputViewerView, VaultedToolOutputBanner } from '../src/components/tool-output-viewer'

const baseSlice: ToolOutputSlice = {
	id: 'to_abc123def456',
	toolCallId: 'call_1',
	toolName: 'workspace_read',
	contentType: 'text',
	totalChars: 24_500,
	totalLines: 420,
	truncatedAtStore: false,
	mode: 'chars',
	startOffset: 0,
	endOffset: 8_000,
	hasMore: true,
	nextOffset: 8_000,
	content: 'line 1\nline 2\nline 3',
}

const renderViewer = (props: Partial<Parameters<typeof ToolOutputViewerView>[0]> = {}) =>
	renderToStaticMarkup(
		createElement(ToolOutputViewerView, {
			outputRef: { id: 'to_abc123def456', totalChars: 24_500, totalLines: 420 },
			slice: baseSlice,
			loading: false,
			searchDraft: '',
			activeQuery: '',
			canGoBack: false,
			copied: false,
			onSearchDraftChange: () => undefined,
			onSearchSubmit: () => undefined,
			onClearSearch: () => undefined,
			onPrevPage: () => undefined,
			onNextPage: () => undefined,
			onCopy: () => undefined,
			onRetry: () => undefined,
			...props,
		}),
	)

describe('extractVaultedToolOutputRef', () => {
	it('extracts handle metadata from structured object and array tool outputs', () => {
		const meta = {
			id: 'to_112233445566',
			totalChars: 12_345,
			totalLines: 200,
			hint: 'Full output saved',
		}
		expect(extractVaultedToolOutputRef({ preview: 'x', _toolOutput: meta })).toEqual({
			id: 'to_112233445566',
			totalChars: 12_345,
			totalLines: 200,
		})
		expect(extractVaultedToolOutputRef([{ item: 1 }, { _toolOutput: meta }])).toEqual({
			id: 'to_112233445566',
			totalChars: 12_345,
			totalLines: 200,
		})
	})

	it('extracts handle metadata from spilled string previews', () => {
		expect(
			extractVaultedToolOutputRef(
				'abc... [truncated 18000 chars] (full output saved as to_deadbeef0123; call read_tool_output)',
			),
		).toEqual({ id: 'to_deadbeef0123', totalChars: 18_000 })

		expect(
			extractVaultedToolOutputRef('abc... [truncated 9000 chars] (id: to_cafebabe9876)'),
		).toEqual({ id: 'to_cafebabe9876', totalChars: 9_000 })
	})

	it('returns null for normal non-vaulted outputs', () => {
		expect(extractVaultedToolOutputRef('plain output')).toBeNull()
		expect(extractVaultedToolOutputRef({ ok: true })).toBeNull()
		expect(extractVaultedToolOutputRef(null)).toBeNull()
	})
})

describe('VaultedToolOutputBanner', () => {
	it('renders the vaulted handle, size stats, and inspect action', () => {
		const html = renderToStaticMarkup(
			createElement(VaultedToolOutputBanner, {
				outputRef: { id: 'to_abc123def456', totalChars: 24_500, totalLines: 420 },
				onInspect: () => undefined,
			}),
		)
		expect(html).toContain('Full output vaulted')
		expect(html).toContain('24,500 chars')
		expect(html).toContain('420 lines')
		expect(html).toContain('to_abc123def456')
		expect(html).toContain('Inspect full output')
	})
})

describe('ToolOutputViewerView', () => {
	it('renders slice content, range, and pagination states', () => {
		const html = renderViewer()
		expect(html).toContain('Chars 0–8,000 of 24,500')
		expect(html).toContain('line 1')
		expect(html).toContain('Copy slice')
	})

	it('shows search matches and Clear action when filtering', () => {
		const html = renderViewer({
			activeQuery: 'error',
			searchDraft: 'error',
			slice: {
				...baseSlice,
				mode: 'search',
				matchCount: 3,
				hasMore: false,
				truncatedAtStore: true,
			},
		})
		expect(html).toContain('3 matches')
		expect(html).toContain('Clear')
		expect(html).toContain('Vault capped at 512 KB')
	})

	it('renders loading, error, and evicted-vault states cleanly', () => {
		expect(renderViewer({ loading: true, slice: undefined })).toContain('Loading vaulted output')
		expect(renderViewer({ error: 'Socket closed', slice: undefined })).toMatch(
			/Socket closed.*Retry/,
		)
		expect(renderViewer({ slice: null })).toContain('no longer in the thread vault')
	})

	it('upgrades diff and JSON slices with rich artifact rendering and search highlights', () => {
		const diffHtml = renderViewer({
			activeQuery: 'world',
			searchDraft: 'world',
			slice: {
				...baseSlice,
				content: [
					'diff --git a/a.ts b/a.ts',
					'--- a/a.ts',
					'+++ b/a.ts',
					'@@ -1,2 +1,2 @@',
					'-const x = "old"',
					'+const x = "world"',
				].join('\n'),
			},
		})
		expect(diffHtml).toContain('data-artifact-mode="diff"')
		expect(diffHtml).toContain('+1')
		expect(diffHtml).toContain('-1')
		expect(diffHtml).toContain('<mark')

		const jsonHtml = renderViewer({
			slice: {
				...baseSlice,
				contentType: 'json',
				content: '{"ok":true,"items":[1,2,3]}',
			},
		})
		expect(jsonHtml).toContain('data-artifact-mode="json"')
		expect(jsonHtml).toContain('2 keys')
	})
})
