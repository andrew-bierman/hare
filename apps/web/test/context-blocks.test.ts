import { describe, expect, it } from 'vitest'
import {
	CONTEXT_BLOCK_LABEL_PATTERN,
	contextBlockLabelProblem,
	contextBlocksEffectiveLabel,
	MAX_CONTEXT_BLOCKS,
	nextContextBlock,
	RESERVED_CONTEXT_BLOCK_LABELS,
} from '../src/lib/context-blocks'

const block = (label: string) => ({
	label,
	description: '',
	maxTokens: 1_000,
	writable: true,
	initial: '',
})

describe('context-blocks', () => {
	it('generates a valid, unused, non-reserved block with schema defaults', () => {
		const next = nextContextBlock([block('context_1'), block('context_3')])
		expect(next.label).toBe('context_2')
		expect(CONTEXT_BLOCK_LABEL_PATTERN.test(next.label)).toBe(true)
		expect(RESERVED_CONTEXT_BLOCK_LABELS).not.toContain(next.label)
		expect(next).toEqual({
			label: 'context_2',
			description: '',
			maxTokens: 1_000,
			writable: true,
			initial: '',
		})
	})

	it('skips reserved labels when generating the next block', () => {
		expect(nextContextBlock([]).label).toBe('context_1')
		expect(nextContextBlock([block('context_1'), block('context_2')]).label).toBe('context_3')
		expect(MAX_CONTEXT_BLOCKS).toBe(4)
	})

	it('states the effective custom blocks the agent receives', () => {
		expect(contextBlocksEffectiveLabel([])).toBe('Effective: no custom context blocks.')
		expect(contextBlocksEffectiveLabel([block('notes')])).toBe(
			'Effective: 1 custom context block (1 writable, 0 read-only).',
		)
		expect(
			contextBlocksEffectiveLabel([
				block('notes'),
				{ ...block('reference'), writable: false },
				{ ...block('archive'), writable: false },
			]),
		).toBe('Effective: 3 custom context blocks (1 writable, 2 read-only).')
	})

	it('reports reserved, malformed, and duplicate labels', () => {
		const blocks = [block('customer_notes'), block('other')]
		expect(contextBlockLabelProblem(blocks, 'role', 0)).toContain('reserved')
		expect(contextBlockLabelProblem(blocks, 'memory', 1)).toContain('reserved')
		expect(contextBlockLabelProblem(blocks, 'CustomerNotes', 0)).toContain('lowercase')
		expect(contextBlockLabelProblem(blocks, 'notes-1', 0)).toContain('lowercase')
		expect(contextBlockLabelProblem(blocks, 'other', 0)).toContain('already uses')
		expect(contextBlockLabelProblem(blocks, 'customer_notes', 0)).toBeNull()
		expect(contextBlockLabelProblem(blocks, 'fresh_block_2', 1)).toBeNull()
	})
})
