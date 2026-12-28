import type { WorkflowCondition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { conditionHolds } from '../src/workflows/condition'

const steps = new Map([
	[
		'a',
		{
			text: '  yes, 5 \n',
			output: { n: 5, s: 'urgent bug', ok: false, none: null, tags: ['x', 5], obj: {}, empty: '' },
		},
	],
	['yes', { text: ' yes\n', output: null }],
	['blank', { text: ' \n', output: null }],
])

function holds(condition: Omit<WorkflowCondition, 'step'> & { step?: string }) {
	return conditionHolds({ condition: { step: 'a', ...condition }, steps })
}

describe('conditionHolds on text', () => {
	it('should trim before comparing', () => {
		expect(holds({ step: 'yes', op: 'equals', value: 'yes' })).toBe(true)
		expect(holds({ step: 'yes', op: 'equals', value: ' yes ' })).toBe(true)
		expect(holds({ step: 'yes', op: 'equals', value: 'Yes' })).toBe(false)
		expect(holds({ step: 'yes', op: 'not_equals', value: 'yes' })).toBe(false)
		expect(holds({ step: 'yes', op: 'not_equals', value: 'no' })).toBe(true)
	})

	it('should look for a substring', () => {
		expect(holds({ op: 'contains', value: 'yes' })).toBe(true)
		expect(holds({ op: 'contains', value: 5 })).toBe(true)
		expect(holds({ op: 'contains', value: 'no' })).toBe(false)
	})

	it('should treat blank text as not existing', () => {
		expect(holds({ op: 'exists' })).toBe(true)
		expect(holds({ step: 'blank', op: 'exists' })).toBe(false)
	})
})

describe('conditionHolds on a path', () => {
	it('should compare scalars strictly', () => {
		expect(holds({ path: 'n', op: 'equals', value: 5 })).toBe(true)
		expect(holds({ path: 'n', op: 'equals', value: '5' })).toBe(false)
		expect(holds({ path: 'n', op: 'not_equals', value: '5' })).toBe(true)
		expect(holds({ path: 'ok', op: 'equals', value: false })).toBe(true)
		expect(holds({ path: 's', op: 'equals', value: ' urgent bug' })).toBe(false)
	})

	it('should look inside strings and arrays only', () => {
		expect(holds({ path: 's', op: 'contains', value: 'bug' })).toBe(true)
		expect(holds({ path: 'tags', op: 'contains', value: 5 })).toBe(true)
		expect(holds({ path: 'tags', op: 'contains', value: '5' })).toBe(false)
		expect(holds({ path: 'obj', op: 'contains', value: 'x' })).toBe(false)
		expect(holds({ path: 'n', op: 'contains', value: 5 })).toBe(false)
	})

	it('should treat null and missing alike', () => {
		for (const path of ['none', 'nope', 'nope.deeper', 'constructor', '__proto__', 'tags.length']) {
			expect(holds({ path, op: 'exists' })).toBe(false)
			expect(holds({ path, op: 'equals', value: null })).toBe(true)
			expect(holds({ path, op: 'not_equals', value: null })).toBe(false)
			expect(holds({ path, op: 'not_equals', value: 'x' })).toBe(true)
		}
		for (const path of ['ok', 'empty', 'obj', 'tags.0'])
			expect(holds({ path, op: 'exists' })).toBe(true)
	})
})

describe('conditionHolds without what it needs', () => {
	it.each(['equals', 'not_equals', 'contains', 'exists'] as const)(
		'should be false for %s when the step did not complete',
		(op) => {
			expect(holds({ step: 'gone', op, value: 'x' })).toBe(false)
			expect(holds({ step: 'gone', path: 'n', op, value: null })).toBe(false)
		},
	)

	it.each(['equals', 'not_equals', 'contains'] as const)(
		'should be false for %s with no value',
		(op) => {
			expect(holds({ op })).toBe(false)
			expect(holds({ path: 'nope', op })).toBe(false)
		},
	)
})
