import { describe, expect, it } from 'vitest'
import {
	DEFAULT_MEMORY_MAX_TOKENS,
	estimateMemoryTokens,
	memoryBudgetState,
} from '../src/lib/memory-budget'

describe('estimateMemoryTokens', () => {
	it('returns 0 for empty text and rounds up by 4 chars per token', () => {
		expect(estimateMemoryTokens('')).toBe(0)
		expect(estimateMemoryTokens('a')).toBe(1)
		expect(estimateMemoryTokens('abcd')).toBe(1)
		expect(estimateMemoryTokens('abcde')).toBe(2)
	})
})

describe('memoryBudgetState', () => {
	it('reports ok below 80% of the budget', () => {
		const res = memoryBudgetState('a'.repeat(400), 1000)
		expect(res).toEqual({
			estimatedTokens: 100,
			maxTokens: 1000,
			ratio: 0.1,
			percent: 10,
			status: 'ok',
			overByTokens: 0,
		})
	})

	it('reports near at 80% through 100% of the budget', () => {
		const near = memoryBudgetState('a'.repeat(320), 100)
		expect(near.status).toBe('near')
		expect(near.percent).toBe(80)
		expect(near.overByTokens).toBe(0)

		const exact = memoryBudgetState('a'.repeat(400), 100)
		expect(exact.status).toBe('near')
		expect(exact.percent).toBe(100)
		expect(exact.overByTokens).toBe(0)
	})

	it('reports over when estimated tokens exceed maxTokens', () => {
		const over = memoryBudgetState('a'.repeat(401), 100)
		expect(over.status).toBe('over')
		expect(over.estimatedTokens).toBe(101)
		expect(over.overByTokens).toBe(1)
	})

	it('uses the default 4,000 token budget and guards non-positive budgets', () => {
		expect(memoryBudgetState('').maxTokens).toBe(DEFAULT_MEMORY_MAX_TOKENS)
		expect(memoryBudgetState('hello', 0).maxTokens).toBe(1)
	})
})
