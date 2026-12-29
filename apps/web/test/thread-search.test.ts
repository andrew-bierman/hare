import { describe, expect, it } from 'vitest'
import {
	findMessageElement,
	highlightSegments,
	MESSAGE_ID_ATTRIBUTE,
	nextActiveIndex,
} from '@/lib/thread-search'

describe('nextActiveIndex', () => {
	it('wraps and starts from the ends', () => {
		expect(nextActiveIndex(null, 3, 'ArrowDown')).toBe(0)
		expect(nextActiveIndex(null, 3, 'ArrowUp')).toBe(2)
		expect(nextActiveIndex(2, 3, 'ArrowDown')).toBe(0)
		expect(nextActiveIndex(0, 3, 'ArrowUp')).toBe(2)
		expect(nextActiveIndex(1, 3, 'Home')).toBe(0)
		expect(nextActiveIndex(0, 3, 'End')).toBe(2)
	})
	it('is null with no results', () => {
		expect(nextActiveIndex(null, 0, 'ArrowDown')).toBeNull()
	})
})

describe('highlightSegments', () => {
	it('marks every term case-insensitively', () => {
		expect(highlightSegments('Deploy the Worker now', 'worker deploy')).toEqual([
			{ text: 'Deploy', match: true },
			{ text: ' the ', match: false },
			{ text: 'Worker', match: true },
			{ text: ' now', match: false },
		])
	})
	it('escapes regex characters and tolerates empty input', () => {
		expect(highlightSegments('a (b) c', '(b)')).toEqual([
			{ text: 'a ', match: false },
			{ text: '(b)', match: true },
			{ text: ' c', match: false },
		])
		expect(highlightSegments('plain', '   ')).toEqual([{ text: 'plain', match: false }])
		expect(highlightSegments('', 'x')).toEqual([{ text: '', match: false }])
	})
	it('prefers the longer overlapping term', () => {
		expect(highlightSegments('database', 'data database')).toEqual([
			{ text: 'database', match: true },
		])
	})
})

describe('findMessageElement', () => {
	it('matches ids without selector escaping', () => {
		const el = { getAttribute: (n: string) => (n === MESSAGE_ID_ATTRIBUTE ? 'a"b' : null) }
		const root = { querySelectorAll: () => [el] } as unknown as ParentNode
		expect(findMessageElement(root, 'a"b')).toBe(el)
		expect(findMessageElement(root, 'other')).toBeNull()
	})
})
