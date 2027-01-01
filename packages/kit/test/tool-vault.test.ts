import { describe, expect, it } from 'vitest'
import { REDACTED } from '../src/redact'
import type { Sql } from '../src/sql'
import {
	attachToolOutputHandleToModelOutput,
	extractToolOutputMeta,
	persistAndCapToolResult,
	READ_TOOL_OUTPUT_TOOL_NAME,
	readToolOutputSlice,
	sqlToolOutputVault,
	type ToolOutputRecord,
	type ToolOutputSummary,
	type ToolOutputVault,
} from '../src/tool-vault'

/** Minimal in-memory vault implementing `ToolOutputVault` for pure unit tests. */
function memoryVault(options: { maxRows?: number; maxStoredChars?: number } = {}): ToolOutputVault {
	const rows: ToolOutputRecord[] = []
	const maxRows = options.maxRows ?? 200
	const maxStoredChars = options.maxStoredChars ?? 512_000
	let seq = 0
	return {
		save(input) {
			seq += 1
			const truncatedAtStore = input.body.length > maxStoredChars
			const body = truncatedAtStore ? input.body.slice(0, maxStoredChars) : input.body
			const record: ToolOutputRecord = {
				id: `to_${String(seq).padStart(12, '0')}`,
				toolCallId: input.toolCallId,
				toolName: input.toolName,
				turnId: input.turnId ?? null,
				contentType: input.contentType,
				body,
				totalChars: body.length,
				totalLines: body.length === 0 ? 0 : body.split('\n').length,
				truncatedAtStore,
				createdAt: input.now ?? seq,
			}
			rows.unshift(record)
			if (rows.length > maxRows) rows.length = maxRows
			const { body: _body, ...summary } = record
			return summary
		},
		get(ref) {
			return rows.find((r) => r.id === ref) ?? rows.find((r) => r.toolCallId === ref) ?? null
		},
		list(limit = 20): ToolOutputSummary[] {
			return rows.slice(0, limit).map(({ body: _body, ...summary }) => summary)
		},
	}
}

describe('persistAndCapToolResult', () => {
	it('leaves small outputs untouched without writing to the vault', () => {
		const vault = memoryVault()
		const small = persistAndCapToolResult({
			output: 'hello world',
			maxChars: 500,
			toolCallId: 'tc-1',
			toolName: 'web_fetch',
			vault,
		})
		expect(small.output).toBe('hello world')
		expect(small.persisted).toBeNull()
		expect(vault.list()).toHaveLength(0)
	})

	it('spills large strings to the vault, preserves [truncated N chars], and keeps preview <= maxChars', () => {
		const vault = memoryVault()
		const full = Array.from({ length: 50 }, (_, i) => `row-${i + 1}: ${'a'.repeat(40)}`).join('\n')
		const result = persistAndCapToolResult({
			output: full,
			maxChars: 500,
			toolCallId: 'tc-big-str',
			toolName: 'huge_tool',
			vault,
		})
		expect(result.persisted).not.toBeNull()
		const preview = result.output as string
		expect(typeof preview).toBe('string')
		expect(preview.length).toBeLessThanOrEqual(500)
		expect(preview).toContain(`[truncated ${full.length} chars]`)
		expect(preview).toContain(result.persisted!.id)
		expect(preview).toContain(READ_TOOL_OUTPUT_TOOL_NAME)

		// Both artifact handle and toolCallId resolve the full output.
		expect(vault.get(result.persisted!.id)?.body).toBe(full)
		expect(vault.get('tc-big-str')?.body).toBe(full)
	})

	it('redacts secrets before persisting full output to SQLite', () => {
		const vault = memoryVault()
		const token = 'sk-proj-1234567890abcdef1234567890'
		const literal = 'my-runtime-secret-xyz'
		const full = `${'x'.repeat(600)} token=${token} literal=${literal}`
		const result = persistAndCapToolResult({
			output: full,
			maxChars: 300,
			secrets: [literal],
			toolCallId: 'tc-secret',
			toolName: 'web_fetch',
			vault,
		})
		const stored = vault.get(result.persisted!.id)
		expect(stored?.body).not.toContain(token)
		expect(stored?.body).not.toContain(literal)
		expect(stored?.body).toContain(REDACTED)
	})

	it('preserves structured object shape and attaches _toolOutput handle metadata', () => {
		const vault = memoryVault()
		const raw = {
			status: 'completed',
			executionId: 'exec-1',
			body: 'line\n'.repeat(300),
		}
		const result = persistAndCapToolResult({
			output: raw,
			maxChars: 400,
			toolCallId: 'tc-obj',
			toolName: 'web_fetch',
			vault,
		})
		expect(result.persisted).not.toBeNull()
		const out = result.output as Record<string, unknown>
		expect(out.status).toBe('completed')
		expect(out.executionId).toBe('exec-1')
		const meta = extractToolOutputMeta(out)
		expect(meta?.id).toBe(result.persisted!.id)
		expect(meta?.totalChars).toBeGreaterThan(1000)
		const stored = vault.get(result.persisted!.id)
		expect(stored?.contentType).toBe('json')
		expect(stored?.body).toContain('"executionId": "exec-1"')

		// Custom text renderers that ignore `_toolOutput` still receive the handle note.
		const rendered = attachToolOutputHandleToModelOutput({
			output: out,
			rendered: { type: 'text', value: 'Status: completed' },
		})
		expect(rendered.value).toContain(meta!.id)
		expect(rendered.value).toContain(READ_TOOL_OUTPUT_TOOL_NAME)
	})

	it('serializes shared references cleanly and marks only true cycles as [Circular]', () => {
		const vault = memoryVault()
		const shared = { label: 'repeat-me', detail: 'x'.repeat(250) }
		const cyclic: Record<string, unknown> = { first: shared, second: shared }
		cyclic.self = cyclic
		const result = persistAndCapToolResult({
			output: cyclic,
			maxChars: 200,
			toolCallId: 'tc-cycle',
			toolName: 'cyclic_tool',
			vault,
		})
		expect(result.persisted).not.toBeNull()
		const body = vault.get(result.persisted!.id)?.body ?? ''
		expect(body).toContain('"self": "[Circular]"')
		expect(body.match(/"label": "repeat-me"/g)).toHaveLength(2)
	})
})

describe('readToolOutputSlice', () => {
	const body = Array.from({ length: 30 }, (_, i) => `L${i + 1}: value-${i + 1}`).join('\n')
	const record: ToolOutputRecord = {
		id: 'to_000000000001',
		toolCallId: 'tc-slice',
		toolName: 'big_tool',
		turnId: 'turn-1',
		contentType: 'text',
		body,
		totalChars: body.length,
		totalLines: 30,
		truncatedAtStore: false,
		createdAt: 1,
	}

	it('paginates by character offset and limit', () => {
		const page1 = readToolOutputSlice({ record, offset: 0, limit: 80 })
		expect(page1.mode).toBe('chars')
		expect(page1.startOffset).toBe(0)
		expect(page1.content.length).toBe(80)
		expect(page1.hasMore).toBe(true)
		expect(page1.nextOffset).toBe(80)

		const page2 = readToolOutputSlice({ record, offset: page1.nextOffset, limit: 1000 })
		expect(page2.hasMore).toBe(false)
		expect(page1.content + page2.content).toBe(body)
	})

	it('slices 1-based line ranges and still enforces max char limit on huge single lines', () => {
		const lines = readToolOutputSlice({ record, startLine: 5, endLine: 8 })
		expect(lines.mode).toBe('lines')
		expect(lines.startLine).toBe(5)
		expect(lines.endLine).toBe(8)
		expect(lines.content).toBe('L5: value-5\nL6: value-6\nL7: value-7\nL8: value-8')
		expect(lines.hasMore).toBe(true)
		expect(lines.nextStartLine).toBe(9)

		const hugeLine: ToolOutputRecord = {
			...record,
			body: 'z'.repeat(10_000),
			totalChars: 10_000,
			totalLines: 1,
		}
		const bounded = readToolOutputSlice({ record: hugeLine, startLine: 1, endLine: 1, limit: 200 })
		expect(bounded.content.length).toBe(200)
		expect(bounded.hasMore).toBe(true)
	})

	it('filters lines with case-insensitive substring query', () => {
		const found = readToolOutputSlice({ record, query: 'VALUE-25' })
		expect(found.mode).toBe('search')
		expect(found.matchCount).toBe(1)
		expect(found.content).toBe('25: L25: value-25')
		expect(found.hasMore).toBe(false)
	})

	it('pages past a first match too long for the page instead of repeating it', () => {
		const longFirst: ToolOutputRecord = {
			...record,
			body: `${'a'.repeat(200)} match\nplain\nmatch her\ntail`,
			totalChars: 200 + 6 + 6 + 10 + 5,
			totalLines: 4,
		}
		const page1 = readToolOutputSlice({ record: longFirst, query: 'match', limit: 20 })
		expect(page1.mode).toBe('search')
		expect(page1.content).toBe(`1: ${'a'.repeat(17)}`)
		expect(page1.matchCount).toBe(1)
		expect(page1.hasMore).toBe(true)
		expect(page1.nextStartLine).toBe(2)

		const page2 = readToolOutputSlice({
			record: longFirst,
			query: 'match',
			startLine: page1.nextStartLine,
			limit: 20,
		})
		expect(page2.content).toBe('3: match her')
		expect(page2.hasMore).toBe(false)
		expect(page2.nextStartLine).toBeUndefined()
	})

	it('reports no further search page when the only match is cut short', () => {
		const longLast: ToolOutputRecord = {
			...record,
			body: `plain\n${'a'.repeat(100)} match`,
			totalChars: 112,
			totalLines: 2,
		}
		const found = readToolOutputSlice({ record: longLast, query: 'match', limit: 10 })
		expect(found.content).toBe(`2: ${'a'.repeat(7)}`)
		expect(found.matchCount).toBe(1)
		expect(found.hasMore).toBe(false)
		expect(found.nextStartLine).toBeUndefined()
	})

	it('resumes a search at the first match that did not fit the page', () => {
		const twoMatches: ToolOutputRecord = {
			...record,
			body: 'match one\nskip\nmatch two',
			totalChars: 26,
			totalLines: 3,
		}
		const page1 = readToolOutputSlice({ record: twoMatches, query: 'match', limit: 12 })
		expect(page1.content).toBe('1: match one')
		expect(page1.hasMore).toBe(true)
		expect(page1.nextStartLine).toBe(3)

		const page2 = readToolOutputSlice({
			record: twoMatches,
			query: 'match',
			startLine: page1.nextStartLine,
			limit: 12,
		})
		expect(page2.content).toBe('3: match two')
		expect(page2.hasMore).toBe(false)
	})

	it('handles empty bodies, trailing newlines, and out-of-range line slices without splitting', () => {
		const empty: ToolOutputRecord = { ...record, body: '', totalChars: 0, totalLines: 0 }
		expect(readToolOutputSlice({ record: empty, startLine: 1, endLine: 5 })).toMatchObject({
			mode: 'lines',
			startLine: 1,
			endLine: 0,
			hasMore: false,
			content: '',
		})
		expect(readToolOutputSlice({ record: empty, query: 'anything' })).toMatchObject({
			mode: 'search',
			matchCount: 0,
			hasMore: false,
			content: '',
		})

		const trailing: ToolOutputRecord = {
			...record,
			body: 'first\nsecond\n',
			totalChars: 13,
			totalLines: 3,
		}
		expect(readToolOutputSlice({ record: trailing, startLine: 2, endLine: 3 })).toMatchObject({
			mode: 'lines',
			startLine: 2,
			endLine: 3,
			hasMore: false,
			content: 'second\n',
		})
		expect(readToolOutputSlice({ record: trailing, startLine: 99 })).toMatchObject({
			mode: 'lines',
			startLine: 4,
			endLine: 3,
			hasMore: false,
			content: '',
		})
	})
})

describe('sqlToolOutputVault', () => {
	it('issues schema creation, insert, pruning, and lookup SQL through the Sql interface', () => {
		const calls: string[] = []
		const stored = new Map<string, Record<string, unknown>>()
		const fakeSql: Sql = <T>(
			strings: TemplateStringsArray,
			...values: (string | number | boolean | null)[]
		) => {
			const text = strings.join('?').replace(/\s+/g, ' ').trim()
			calls.push(text)
			if (text.startsWith('INSERT INTO hare_tool_outputs')) {
				const [
					id,
					toolCallId,
					toolName,
					turnId,
					contentType,
					body,
					totalChars,
					totalLines,
					truncatedAtStore,
					createdAt,
				] = values
				stored.set(String(id), {
					id,
					toolCallId,
					toolName,
					turnId,
					contentType,
					body,
					totalChars,
					totalLines,
					truncatedAtStore,
					createdAt,
				})
				return [] as T[]
			}
			if (text.includes('WHERE id = ?')) {
				const row = stored.get(String(values[0]))
				return (row ? [row] : []) as T[]
			}
			if (text.includes('WHERE tool_call_id = ?')) {
				const row = [...stored.values()].find((r) => r.toolCallId === values[0])
				return (row ? [row] : []) as T[]
			}
			return [] as T[]
		}

		const vault = sqlToolOutputVault(fakeSql)
		const saved = vault.save({
			toolCallId: 'tc-sql-1',
			toolName: 'web_fetch',
			contentType: 'text',
			body: 'line 1\nline 2',
			now: 1234,
		})
		expect(calls.some((c) => c.includes('CREATE TABLE IF NOT EXISTS hare_tool_outputs'))).toBe(true)
		expect(calls.some((c) => c.startsWith('DELETE FROM hare_tool_outputs'))).toBe(false)
		expect(vault.get(saved.id)?.body).toBe('line 1\nline 2')

		const beforeToolCallLookup = calls.length
		expect(vault.get('tc-sql-1')?.id).toBe(saved.id)
		// Non-`to_*` toolCallId lookup skips the `WHERE id = ?` PK probe and queries `tool_call_id` directly.
		expect(calls.slice(beforeToolCallLookup)).toHaveLength(1)
		expect(calls.at(-1)).toContain('WHERE tool_call_id = ?')
	})

	it('prunes only once stored rows exceed maxRows and handles Unicode length-changing search safely', () => {
		const calls: string[] = []
		const stored = new Map<string, Record<string, unknown>>()
		const fakeSql: Sql = <T>(
			strings: TemplateStringsArray,
			...values: (string | number | boolean | null)[]
		) => {
			const text = strings.join('?').replace(/\s+/g, ' ').trim()
			calls.push(text)
			if (text.startsWith('INSERT INTO hare_tool_outputs')) {
				const [
					id,
					toolCallId,
					toolName,
					turnId,
					contentType,
					body,
					totalChars,
					totalLines,
					truncatedAtStore,
					createdAt,
				] = values
				stored.set(String(id), {
					id,
					toolCallId,
					toolName,
					turnId,
					contentType,
					body,
					totalChars,
					totalLines,
					truncatedAtStore,
					createdAt,
				})
				return [] as T[]
			}
			if (text.includes('SELECT COUNT(*) AS count')) {
				return [{ count: stored.size }] as T[]
			}
			return [] as T[]
		}

		const vault = sqlToolOutputVault(fakeSql, { maxRows: 2 })
		vault.save({ toolCallId: 'c1', toolName: 't', contentType: 'text', body: 'one', now: 1 })
		vault.save({ toolCallId: 'c2', toolName: 't', contentType: 'text', body: 'two', now: 2 })
		expect(calls.some((c) => c.startsWith('DELETE FROM hare_tool_outputs'))).toBe(false)

		vault.save({ toolCallId: 'c3', toolName: 't', contentType: 'text', body: 'three', now: 3 })
		expect(calls.filter((c) => c.startsWith('DELETE FROM hare_tool_outputs'))).toHaveLength(1)

		// Turkish dotted capital İ expands on toLowerCase(), exercising the per-line fallback cleanly.
		const unicodeRecord: ToolOutputRecord = {
			id: 'to_unicode00001',
			toolCallId: 'tc-unicode',
			toolName: 'search',
			turnId: null,
			contentType: 'text',
			body: 'İstanbul header\nplain line\nTarget Needle here',
			totalChars: 45,
			totalLines: 3,
			truncatedAtStore: false,
			createdAt: 1,
		}
		const unicodeSearch = readToolOutputSlice({ record: unicodeRecord, query: 'target needle' })
		expect(unicodeSearch.matchCount).toBe(1)
		expect(unicodeSearch.content).toBe('3: Target Needle here')

		// Surrogate-pair boundary pagination in mode: 'chars' without splitting emoji.
		const emojiBody = `ab🚀cd`
		const emojiRecord: ToolOutputRecord = {
			...unicodeRecord,
			body: emojiBody,
			totalChars: emojiBody.length,
			totalLines: 1,
		}
		const cutBeforeHigh = readToolOutputSlice({ record: emojiRecord, offset: 1, limit: 2 })
		expect(cutBeforeHigh.content).toBe('b')
		expect(cutBeforeHigh.endOffset).toBe(2)
	})
})
