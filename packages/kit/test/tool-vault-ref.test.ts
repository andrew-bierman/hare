import { describe, expect, it } from 'vitest'
import { extractToolOutputMeta, extractVaultedToolOutputRef } from '../src/tool-vault-ref'

describe('extractToolOutputMeta', () => {
	it('extracts _toolOutput metadata from a plain object or trailing array element', () => {
		const meta = {
			id: 'to_abc123',
			totalChars: 12_000,
			totalLines: 250,
			hint: 'Call read_tool_output with id to_abc123',
		}

		expect(extractToolOutputMeta({ preview: 'ok', _toolOutput: meta })).toEqual(meta)
		expect(extractToolOutputMeta([{ row: 1 }, { _toolOutput: meta }])).toEqual(meta)
	})

	it('returns null for missing, non-plain, or incomplete _toolOutput shapes', () => {
		expect(extractToolOutputMeta(null)).toBeNull()
		expect(extractToolOutputMeta('plain string')).toBeNull()
		expect(extractToolOutputMeta([])).toBeNull()
		expect(extractToolOutputMeta({ _toolOutput: { id: 'to_1', totalChars: '10' } })).toBeNull()
		expect(extractToolOutputMeta(new Date())).toBeNull()
	})
})

describe('extractVaultedToolOutputRef', () => {
	it('prefers structured _toolOutput metadata when present', () => {
		expect(
			extractVaultedToolOutputRef({
				_toolOutput: {
					id: 'to_struct_1',
					totalChars: 5000,
					totalLines: 80,
					hint: 'read_tool_output',
				},
			}),
		).toEqual({
			id: 'to_struct_1',
			totalChars: 5000,
			totalLines: 80,
		})
	})

	it('parses spilled string handles in both full-output and id-only formats', () => {
		expect(
			extractVaultedToolOutputRef(
				'preview... [truncated 42000 chars] (full output saved as to_str_1; call read_tool_output)',
			),
		).toEqual({
			id: 'to_str_1',
			totalChars: 42000,
		})

		expect(
			extractVaultedToolOutputRef('preview... [truncated 900 chars] (id: to_str-2_ok)'),
		).toEqual({
			id: 'to_str-2_ok',
			totalChars: 900,
		})
	})

	it('returns null for strings without a spilled tool output suffix', () => {
		expect(extractVaultedToolOutputRef('normal output')).toBeNull()
		expect(extractVaultedToolOutputRef('[truncated 10 chars] (id: invalid_prefix)')).toBeNull()
		expect(extractVaultedToolOutputRef('x'.repeat(200_000))).toBeNull()
		expect(
			extractVaultedToolOutputRef(
				`${'x'.repeat(200_000)} [truncated 200000 chars] (full output saved as to_big_payload_1; call read_tool_output)`,
			),
		).toEqual({
			id: 'to_big_payload_1',
			totalChars: 200_000,
		})
	})
})
