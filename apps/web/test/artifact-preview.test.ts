import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentFilePreviewView } from '../src/components/agent-files'
import { ArtifactPreview } from '../src/components/artifact-preview'
import {
	ARTIFACT_PREVIEW_MAX_IMAGE_BYTES,
	ARTIFACT_PREVIEW_MAX_TEXT_BYTES,
	countQueryMatches,
	detectArtifactKind,
	filterAgentFiles,
	formatArtifactJson,
	getFilePreviewCapability,
	inferArtifactLanguage,
	inferDownloadFilename,
	looksLikeUnifiedDiff,
	parseUnifiedDiff,
	splitHighlightSegments,
	tokenizeJsonLine,
} from '../src/lib/artifact-preview'

const SAMPLE_DIFF = [
	'diff --git a/src/app.ts b/src/app.ts',
	'index 1111111..2222222 100644',
	'--- a/src/app.ts',
	'+++ b/src/app.ts',
	'@@ -10,4 +10,5 @@ export function greet() {',
	' const greeting = "hello"',
	'-return greeting',
	'+const target = "world"',
	'+return `${greeting} ${target}`',
	' }',
].join('\n')

describe('artifact preview detection and parsing', () => {
	it('detects unified diffs, JSON, markdown, code, images, and plain text', () => {
		expect(looksLikeUnifiedDiff(SAMPLE_DIFF)).toBe(true)
		expect(detectArtifactKind({ content: SAMPLE_DIFF })).toBe('diff')
		expect(detectArtifactKind({ content: 'plain text', filename: 'changes.patch' })).toBe('diff')
		expect(detectArtifactKind({ content: '{"ok":true,"count":2}' })).toBe('json')
		expect(detectArtifactKind({ content: '# Heading', filename: 'README.md' })).toBe('markdown')
		expect(detectArtifactKind({ content: 'export const x = 1', filename: 'index.ts' })).toBe('code')
		expect(detectArtifactKind({ content: '#!/usr/bin/env python3\nprint(1)' })).toBe('code')
		expect(detectArtifactKind({ mediaType: 'image/png', filename: 'shot.png' })).toBe('image')
		expect(detectArtifactKind({ content: 'just notes' })).toBe('text')
	})

	it('infers display labels and safe download filenames', () => {
		expect(inferArtifactLanguage({ kind: 'diff' })).toBe('Unified diff')
		expect(inferArtifactLanguage({ kind: 'json' })).toBe('JSON')
		expect(inferArtifactLanguage({ kind: 'code', filename: 'ChatView.swift' })).toBe('Swift')
		expect(
			inferArtifactLanguage({ kind: 'code', content: '#!/usr/bin/env python3\nprint(1)' }),
		).toBe('Python')

		expect(inferDownloadFilename({ toolName: 'git_diff', id: 'to_123', kind: 'diff' })).toBe(
			'git_diff-to_123.diff',
		)
		expect(inferDownloadFilename({ toolName: 'mcp/fetch', id: 'to_456', kind: 'json' })).toBe(
			'mcp-fetch-to_456.json',
		)
		expect(inferDownloadFilename({ filename: 'report.md', kind: 'markdown' })).toBe('report.md')
	})

	it('parses unified diffs with dual line numbers and summary totals', () => {
		const parsed = parseUnifiedDiff(SAMPLE_DIFF)
		expect(parsed.summary).toEqual({
			files: 1,
			additions: 2,
			deletions: 1,
			hunks: 1,
		})
		const removed = parsed.lines.find((l) => l.kind === 'remove')
		const added = parsed.lines.filter((l) => l.kind === 'add')
		expect(removed).toMatchObject({ oldLine: 11, newLine: null, text: 'return greeting' })
		expect(added.map((l) => [l.oldLine, l.newLine, l.text])).toEqual([
			[null, 11, 'const target = "world"'],
			[null, 12, 'return `${greeting} ${target}`'],
		])
	})

	it('formats and tokenizes valid JSON without mutating invalid input', () => {
		const valid = formatArtifactJson('{"name":"hare","count":3,"active":true,"empty":null}')
		expect(valid.valid).toBe(true)
		expect(valid.topLevelType).toBe('object')
		expect(valid.entryCount).toBe(4)
		expect(valid.formatted).toContain('\n  "name": "hare",')

		const tokens = tokenizeJsonLine('  "count": 3,')
		expect(tokens.map((t) => [t.kind, t.text])).toEqual([
			['plain', '  '],
			['key', '"count"'],
			['punctuation', ':'],
			['plain', ' '],
			['number', '3'],
			['punctuation', ','],
		])

		const invalid = formatArtifactJson('{not json')
		expect(invalid).toEqual({
			formatted: '{not json',
			valid: false,
			topLevelType: null,
			entryCount: null,
		})
	})

	it('splits and counts case-insensitive query highlights accurately', () => {
		expect(splitHighlightSegments('Error in errorHandler', 'error')).toEqual([
			{ text: 'Error', match: true },
			{ text: ' in ', match: false },
			{ text: 'error', match: true },
			{ text: 'Handler', match: false },
		])
		expect(countQueryMatches('Error in errorHandler\nERROR', 'error')).toBe(3)
		expect(countQueryMatches('hello', '')).toBe(0)
	})

	it('gates file preview capability by type and size and filters uploaded files', () => {
		expect(
			getFilePreviewCapability({ mediaType: 'image/png', filename: 'a.png', size: 1024 }),
		).toEqual({ previewable: true, mode: 'image' })
		expect(
			getFilePreviewCapability({
				mediaType: 'image/png',
				filename: 'huge.png',
				size: ARTIFACT_PREVIEW_MAX_IMAGE_BYTES + 1,
			}).previewable,
		).toBe(false)
		expect(
			getFilePreviewCapability({ mediaType: 'application/json', filename: 'a.json', size: 256 }),
		).toEqual({ previewable: true, mode: 'text' })
		expect(
			getFilePreviewCapability({
				mediaType: 'text/plain',
				filename: 'huge.log',
				size: ARTIFACT_PREVIEW_MAX_TEXT_BYTES + 1,
			}).previewable,
		).toBe(false)
		expect(
			getFilePreviewCapability({ mediaType: 'application/pdf', filename: 'doc.pdf', size: 100 })
				.previewable,
		).toBe(false)

		const files = [
			{
				filename: 'schema.sql',
				mediaType: 'application/sql',
				workspacePath: '/workspace/uploads/1/schema.sql',
			},
			{
				filename: 'diagram.png',
				mediaType: 'image/png',
				workspacePath: '/workspace/uploads/2/diagram.png',
			},
		]
		expect(filterAgentFiles(files, 'sql').map((f) => f.filename)).toEqual(['schema.sql'])
		expect(filterAgentFiles(files, 'image/png').map((f) => f.filename)).toEqual(['diagram.png'])
		expect(filterAgentFiles(files, '').length).toBe(2)
	})
})

describe('ArtifactPreview and AgentFilePreviewView SSR markup', () => {
	it('renders unified diff mode with +/- summary badges, hunk headers, and view toggle', () => {
		const html = renderToStaticMarkup(
			createElement(ArtifactPreview, {
				content: SAMPLE_DIFF,
				toolName: 'git_diff',
				id: 'to_diff1',
			}),
		)
		expect(html).toContain('data-artifact-mode="diff"')
		expect(html).toContain('Unified diff')
		expect(html).toContain('1 file')
		expect(html).toContain('+2')
		expect(html).toContain('-1')
		expect(html).toContain('Diff')
		expect(html).toContain('Raw')
		expect(html).toContain('Download')
	})

	it('renders formatted JSON mode with key count, syntax tokens, and query highlights', () => {
		const html = renderToStaticMarkup(
			createElement(ArtifactPreview, {
				content: '{"status":"ready","tools":["search","fetch"]}',
				contentType: 'json',
				highlightQuery: 'ready',
			}),
		)
		expect(html).toContain('data-artifact-mode="json"')
		expect(html).toContain('2 keys')
		expect(html).toContain('1 highlight')
		expect(html).toContain('<mark')
		expect(html).toContain('Formatted')
	})

	it('renders AgentFilePreviewView for both image and text files', () => {
		const baseFile = {
			id: 'file_1',
			filename: 'patch.diff',
			mediaType: 'text/plain',
			size: 120,
			url: '/api/v1/orgs/o/agents/a/files/file_1',
			workspacePath: '/workspace/uploads/file_1/patch.diff',
			createdAt: '2026-12-29T00:00:00.000Z',
		}
		const textHtml = renderToStaticMarkup(
			createElement(AgentFilePreviewView, {
				file: baseFile,
				mode: 'text',
				content: SAMPLE_DIFF,
				loading: false,
				searchQuery: 'world',
				copied: false,
				onSearchQueryChange: () => undefined,
				onCopyContent: () => undefined,
				onRetry: () => undefined,
			}),
		)
		expect(textHtml).toContain('data-artifact-mode="diff"')
		expect(textHtml).toContain('<mark')
		expect(textHtml).toContain('Copy file')

		const imageHtml = renderToStaticMarkup(
			createElement(AgentFilePreviewView, {
				file: { ...baseFile, filename: 'shot.png', mediaType: 'image/png' },
				mode: 'image',
				loading: false,
				searchQuery: '',
				copied: false,
				onSearchQueryChange: () => undefined,
				onCopyContent: () => undefined,
				onRetry: () => undefined,
			}),
		)
		expect(imageHtml).toContain('<img')
		expect(imageHtml).toContain('alt="shot.png"')
	})
})
