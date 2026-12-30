import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ArtifactPreview } from '../src/components/artifact-preview'
import {
	analyzeLogArtifact,
	classifyAgentFileCategory,
	classifyLogLine,
	collectMatchingLineIndices,
	extractDiffFiles,
	filterAndSortAgentFiles,
	filterLogLines,
	parseTabularArtifact,
	stepMatchIndex,
	summarizeAgentFileCategories,
} from '../src/lib/artifact-inspector'
import { parseUnifiedDiff } from '../src/lib/artifact-preview'

const MULTI_FILE_DIFF = [
	'diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts',
	'--- a/apps/web/src/a.ts',
	'+++ b/apps/web/src/a.ts',
	'@@ -1,2 +1,3 @@',
	' const a = 1',
	'+const b = 2',
	' export { a }',
	'diff --git a/packages/kit/src/b.ts b/packages/kit/src/b.ts',
	'--- a/packages/kit/src/b.ts',
	'+++ b/packages/kit/src/b.ts',
	'@@ -1,2 +1,1 @@',
	'-const stale = true',
	' export const ok = true',
].join('\n')

const SAMPLE_CSV = [
	'agent,runs,"cost, usd"',
	'Researcher,42,"1.25"',
	'Coder,19,"0.80"',
	'Ops,7,"0.15"',
].join('\n')

const SAMPLE_LOG = [
	'2026-12-29T10:00:00Z INFO Booting worker pool',
	'2026-12-29T10:00:01Z WARN Cache miss for org_42',
	'2026-12-29T10:00:02Z ERROR Connection timeout to upstream',
	'{"level":"error","msg":"Retry budget exhausted"}',
	'2026-12-29T10:00:03Z DEBUG Cleaned 4 handles',
].join('\n')

describe('parseTabularArtifact', () => {
	it('parses RFC-4180 CSV with quoted commas and escaped quotes', () => {
		const parsed = parseTabularArtifact({
			content: 'name,note\n"Alice, Jr.","Said ""hi"""\nBob,ok',
			filename: 'report.csv',
		})
		expect(parsed).toEqual({
			delimiter: ',',
			headers: ['name', 'note'],
			rows: [
				['Alice, Jr.', 'Said "hi"'],
				['Bob', 'ok'],
			],
			totalRows: 2,
			truncated: false,
		})
	})

	it('parses TSV content and rejects non-tabular source code files', () => {
		const tsv = parseTabularArtifact({
			content: 'id\tstatus\n1\tready\n2\tpaused',
			mediaType: 'text/tab-separated-values',
		})
		expect(tsv?.delimiter).toBe('\t')
		expect(tsv?.rows).toHaveLength(2)

		expect(
			parseTabularArtifact({
				content: 'const a = [1, 2]\nconst b = [3, 4]',
				filename: 'index.ts',
			}),
		).toBeNull()
	})
})

describe('log classification and analysis', () => {
	it('classifies severity levels accurately without false positives on lowercase prose', () => {
		expect(classifyLogLine('2026-12-29 ERROR Failed to connect')).toBe('error')
		expect(classifyLogLine('{"level":"warn","msg":"slow"}')).toBe('warn')
		expect(classifyLogLine('[info] ready')).toBe('info')
		expect(classifyLogLine('DEBUG: cache hit')).toBe('debug')
		expect(classifyLogLine('Handling an error gently in prose')).toBe('other')
	})

	it('summarizes log streams and filters by severity level', () => {
		const analyzed = analyzeLogArtifact({ content: SAMPLE_LOG, startLine: 10 })
		expect(analyzed).not.toBeNull()
		expect(analyzed?.summary).toEqual({
			errors: 2,
			warnings: 1,
			infos: 1,
			debugs: 1,
			classified: 5,
		})
		expect(analyzed?.lines[0]?.lineNumber).toBe(10)
		expect(filterLogLines(analyzed?.lines ?? [], 'error')).toHaveLength(2)
		expect(filterLogLines(analyzed?.lines ?? [], 'warn')).toHaveLength(1)
		expect(filterLogLines(analyzed?.lines ?? [], 'all')).toHaveLength(5)
	})

	it('skips log mode for non-log source code files', () => {
		expect(analyzeLogArtifact({ content: SAMPLE_LOG, filename: 'logger.ts' })).toBeNull()
	})
})

describe('diff file jump index and match navigation', () => {
	it('extracts per-file jump entries with line indices and +/- totals', () => {
		const parsed = parseUnifiedDiff(MULTI_FILE_DIFF)
		expect(extractDiffFiles(parsed.lines)).toEqual([
			{
				path: 'apps/web/src/a.ts',
				shortName: 'src/a.ts',
				lineIndex: 0,
				additions: 1,
				deletions: 0,
			},
			{
				path: 'packages/kit/src/b.ts',
				shortName: 'src/b.ts',
				lineIndex: 7,
				additions: 0,
				deletions: 1,
			},
		])
	})

	it('collects matching line indices and wraps circularly on next/prev', () => {
		const lines = ['first line', 'Error here', 'ok', 'second ERROR']
		expect(collectMatchingLineIndices(lines, 'error')).toEqual([1, 3])
		expect(collectMatchingLineIndices(lines, '   ')).toEqual([])
		expect(stepMatchIndex(0, 3, 'next')).toBe(1)
		expect(stepMatchIndex(2, 3, 'next')).toBe(0)
		expect(stepMatchIndex(0, 3, 'prev')).toBe(2)
		expect(stepMatchIndex(0, 0, 'next')).toBe(0)
	})
})

describe('agent file categorization, filtering, and sorting', () => {
	const files = [
		{
			id: '1',
			filename: 'shot.png',
			mediaType: 'image/png',
			workspacePath: '/workspace/uploads/1/shot.png',
			size: 500,
			createdAt: '2026-12-28T10:00:00.000Z',
		},
		{
			id: '2',
			filename: 'metrics.csv',
			mediaType: 'text/csv',
			workspacePath: '/workspace/uploads/2/metrics.csv',
			size: 4_000,
			createdAt: '2026-12-29T10:00:00.000Z',
		},
		{
			id: '3',
			filename: 'notes.md',
			mediaType: 'text/markdown',
			workspacePath: '/workspace/uploads/3/notes.md',
			size: 1_200,
			createdAt: '2026-12-27T10:00:00.000Z',
		},
	]

	it('classifies categories and summarizes counts in a single pass', () => {
		expect(classifyAgentFileCategory(files[0])).toBe('image')
		expect(classifyAgentFileCategory(files[1])).toBe('code')
		expect(classifyAgentFileCategory(files[2])).toBe('document')
		expect(summarizeAgentFileCategories(files)).toEqual({
			all: 3,
			image: 1,
			code: 1,
			document: 1,
		})
	})

	it('filters by category + query and sorts by newest, largest, or name', () => {
		expect(
			filterAndSortAgentFiles(files, { query: '', category: 'all', sort: 'largest' }).map(
				(f) => f.filename,
			),
		).toEqual(['metrics.csv', 'notes.md', 'shot.png'])

		expect(
			filterAndSortAgentFiles(files, { query: '', category: 'all', sort: 'name' }).map(
				(f) => f.filename,
			),
		).toEqual(['metrics.csv', 'notes.md', 'shot.png'])

		expect(
			filterAndSortAgentFiles(files, { query: 'csv', category: 'code', sort: 'newest' }).map(
				(f) => f.filename,
			),
		).toEqual(['metrics.csv'])
	})
})

describe('ArtifactPreview rich modes SSR markup', () => {
	it('renders CSV table mode with headers, row/col badge, and Copy button', () => {
		const html = renderToStaticMarkup(
			createElement(ArtifactPreview, {
				content: SAMPLE_CSV,
				filename: 'spend.csv',
				highlightQuery: 'Coder',
			}),
		)
		expect(html).toContain('data-artifact-mode="table"')
		expect(html).toContain('3 rows')
		expect(html).toContain('3 cols')
		expect(html).toContain('Table')
		expect(html).toContain('Copy artifact content')
		expect(html).toContain('<mark')
	})

	it('renders structured log mode with severity filter pills and match navigator', () => {
		const html = renderToStaticMarkup(
			createElement(ArtifactPreview, {
				content: SAMPLE_LOG,
				highlightQuery: 'timeout',
			}),
		)
		expect(html).toContain('data-artifact-mode="log"')
		expect(html).toContain('Errors (2)')
		expect(html).toContain('Warnings (1)')
		expect(html).toContain('1/1')
		expect(html).toContain('Next matching line')
		expect(html).toContain('data-active-match="true"')
	})

	it('renders multi-file unified diff with clickable file jump bar', () => {
		const html = renderToStaticMarkup(
			createElement(ArtifactPreview, {
				content: MULTI_FILE_DIFF,
			}),
		)
		expect(html).toContain('data-artifact-mode="diff"')
		expect(html).toContain('Jump to diff file')
		expect(html).toContain('src/a.ts')
		expect(html).toContain('src/b.ts')
	})
})
