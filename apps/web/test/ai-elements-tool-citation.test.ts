import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InlineCitationSource } from '../src/components/ai-elements/inline-citation'
import { ToolOutput } from '../src/components/ai-elements/tool'
import {
	citationHostLabel,
	classifyToolOutput,
	safeCitationHref,
	safeFormatToolJson,
} from '../src/lib/ai-elements-ux'

describe('ai-elements-ux pure helpers', () => {
	it('safely formats JSON payloads including circular references', () => {
		expect(safeFormatToolJson({ ok: true })).toContain('"ok": true')
		expect(safeFormatToolJson(undefined)).toBe('')
		const circular: Record<string, unknown> = {}
		circular.self = circular
		expect(typeof safeFormatToolJson(circular)).toBe('string')
	})

	it('classifies JSON, unified diffs, and plain text tool outputs accurately', () => {
		expect(classifyToolOutput({ count: 3 })).toEqual({
			mode: 'code',
			language: 'json',
			text: '{\n  "count": 3\n}',
		})
		expect(classifyToolOutput('{"status":"ok"}')).toEqual({
			mode: 'code',
			language: 'json',
			text: '{"status":"ok"}',
		})
		const diff = [
			'diff --git a/app.ts b/app.ts',
			'--- a/app.ts',
			'+++ b/app.ts',
			'@@ -1 +1 @@',
			'-old',
			'+new',
		].join('\n')
		expect(classifyToolOutput(diff)).toEqual({
			mode: 'code',
			language: 'diff',
			text: diff,
		})
		expect(classifyToolOutput('Found 3 matching documents')).toEqual({
			mode: 'plain',
			text: 'Found 3 matching documents',
		})
		expect(classifyToolOutput('{not valid json}')).toEqual({
			mode: 'plain',
			text: '{not valid json}',
		})
		expect(classifyToolOutput(null)).toBeNull()
	})

	it('blocks non-http/https citation URLs and extracts clean host labels', () => {
		expect(safeCitationHref('https://www.hare.dev/docs')).toBe('https://www.hare.dev/docs')
		expect(safeCitationHref('http://example.com/a')).toBe('http://example.com/a')
		expect(safeCitationHref('javascript:alert(1)')).toBeNull()
		expect(safeCitationHref('data:text/html,hi')).toBeNull()
		expect(safeCitationHref('')).toBeNull()

		expect(citationHostLabel('https://www.cloudflare.com/agents')).toBe('cloudflare.com')
		expect(citationHostLabel('https://docs.hare.dev/mcp')).toBe('docs.hare.dev')
		expect(citationHostLabel(undefined)).toBe('unknown')
	})
})

describe('ToolOutput and InlineCitationSource markup', () => {
	it('renders plain text tool outputs in a clean pre without forcing JSON CodeBlock', () => {
		const html = renderToStaticMarkup(
			createElement(ToolOutput, { output: 'Search complete: 4 hits', errorText: undefined }),
		)
		expect(html).toContain('data-tool-output-plain="true"')
		expect(html).toContain('Search complete: 4 hits')
	})

	it('renders safe external links and neutralizes unsafe schemes in InlineCitationSource', () => {
		const safeHtml = renderToStaticMarkup(
			createElement(InlineCitationSource, {
				title: 'Docs',
				url: 'https://hare.dev/docs',
				description: 'Reference guide',
			}),
		)
		expect(safeHtml).toContain('href="https://hare.dev/docs"')
		expect(safeHtml).toContain('rel="noopener noreferrer"')

		const unsafeHtml = renderToStaticMarkup(
			createElement(InlineCitationSource, {
				title: 'Bad link',
				url: 'javascript:alert(1)',
			}),
		)
		expect(unsafeHtml).not.toContain('<a ')
		expect(unsafeHtml).not.toContain('href=')
		expect(unsafeHtml).toContain('javascript:alert(1)')
	})
})
