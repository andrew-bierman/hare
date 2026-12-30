import { describe, expect, it } from 'vitest'
import {
	INITIAL_PROMPT_HISTORY_CURSOR,
	isCaretOnFirstLine,
	isCaretOnLastLine,
	MAX_PROMPT_HISTORY_CHARS,
	MAX_PROMPT_HISTORY_ENTRIES,
	PROMPT_HISTORY_STORAGE_PREFIX,
	readPromptHistory,
	recordPromptHistory,
	stepPromptHistory,
} from '../src/lib/prompt-history'

function memoryStorage(initial: Record<string, string> = {}) {
	const data = new Map<string, string>(Object.entries(initial))
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value)
		},
	}
}

describe('prompt history persistence', () => {
	it('records prompts per agent, deduplicates consecutive repeats, and enforces max entries', () => {
		const storage = memoryStorage()
		expect(readPromptHistory('ag-1', storage)).toEqual([])

		recordPromptHistory('ag-1', 'first prompt', storage)
		recordPromptHistory('ag-1', 'first prompt', storage)
		recordPromptHistory('ag-1', '  second prompt  ', storage)
		recordPromptHistory('ag-1', 'first prompt', storage)
		recordPromptHistory('ag-2', 'other agent prompt', storage)

		expect(readPromptHistory('ag-1', storage)).toEqual([
			'first prompt',
			'second prompt',
			'first prompt',
		])
		expect(readPromptHistory('ag-2', storage)).toEqual(['other agent prompt'])

		for (let i = 0; i < MAX_PROMPT_HISTORY_ENTRIES + 10; i++) {
			recordPromptHistory('ag-1', `entry ${i}`, storage)
		}
		const bounded = readPromptHistory('ag-1', storage)
		expect(bounded).toHaveLength(MAX_PROMPT_HISTORY_ENTRIES)
		expect(bounded.at(-1)).toBe(`entry ${MAX_PROMPT_HISTORY_ENTRIES + 9}`)
	})

	it('skips blank or oversized prompts and survives corrupt or throwing storage', () => {
		const storage = memoryStorage()
		recordPromptHistory('ag-1', '   ', storage)
		recordPromptHistory('ag-1', 'x'.repeat(MAX_PROMPT_HISTORY_CHARS + 1), storage)
		expect(readPromptHistory('ag-1', storage)).toEqual([])

		const corrupt = memoryStorage({ [`${PROMPT_HISTORY_STORAGE_PREFIX}ag-1`]: '{broken' })
		expect(readPromptHistory('ag-1', corrupt)).toEqual([])

		const throwing = {
			getItem: () => {
				throw new Error('blocked')
			},
			setItem: () => {
				throw new Error('quota')
			},
		}
		expect(readPromptHistory('ag-1', throwing)).toEqual([])
		expect(recordPromptHistory('ag-1', 'hello', throwing)).toEqual(['hello'])
	})
})

describe('caret line boundary detection', () => {
	it('detects first and last lines accurately and ignores non-collapsed selections', () => {
		expect(isCaretOnFirstLine('single line', 0, 0)).toBe(true)
		expect(isCaretOnFirstLine('single line', 11, 11)).toBe(true)
		expect(isCaretOnLastLine('single line', 0, 0)).toBe(true)
		expect(isCaretOnFirstLine('single line', 0, 5)).toBe(false)
		expect(isCaretOnLastLine('single line', 0, 5)).toBe(false)

		const multiline = 'line 1\nline 2\nline 3'
		expect(isCaretOnFirstLine(multiline, 3, 3)).toBe(true)
		expect(isCaretOnFirstLine(multiline, 6, 6)).toBe(true)
		expect(isCaretOnFirstLine(multiline, 7, 7)).toBe(false)
		expect(isCaretOnLastLine(multiline, 13, 13)).toBe(false)
		expect(isCaretOnLastLine(multiline, 14, 14)).toBe(true)
		expect(isCaretOnLastLine(multiline, multiline.length, multiline.length)).toBe(true)
	})
})

describe('stepPromptHistory', () => {
	const entries = ['oldest', 'middle', 'newest']

	it('steps backward, stops at oldest, steps forward, and restores the unsent draft', () => {
		const step1 = stepPromptHistory(entries, INITIAL_PROMPT_HISTORY_CURSOR, 'unsent draft', 'older')
		expect(step1).toEqual({
			cursor: { index: 2, savedDraft: 'unsent draft' },
			nextValue: 'newest',
		})

		const step2 = stepPromptHistory(entries, step1!.cursor, step1!.nextValue, 'older')
		expect(step2).toEqual({
			cursor: { index: 1, savedDraft: 'unsent draft' },
			nextValue: 'middle',
		})

		const step3 = stepPromptHistory(entries, step2!.cursor, step2!.nextValue, 'older')
		expect(step3).toEqual({
			cursor: { index: 0, savedDraft: 'unsent draft' },
			nextValue: 'oldest',
		})

		// Already at oldest
		expect(stepPromptHistory(entries, step3!.cursor, step3!.nextValue, 'older')).toBeNull()

		const fwd1 = stepPromptHistory(entries, step3!.cursor, step3!.nextValue, 'newer')
		expect(fwd1?.nextValue).toBe('middle')

		const fwd2 = stepPromptHistory(entries, fwd1!.cursor, fwd1!.nextValue, 'newer')
		expect(fwd2?.nextValue).toBe('newest')

		const restored = stepPromptHistory(entries, fwd2!.cursor, fwd2!.nextValue, 'newer')
		expect(restored).toEqual({
			cursor: INITIAL_PROMPT_HISTORY_CURSOR,
			nextValue: 'unsent draft',
		})

		// Not browsing anymore -> ArrowDown is a no-op
		expect(stepPromptHistory(entries, restored!.cursor, restored!.nextValue, 'newer')).toBeNull()
	})
})
