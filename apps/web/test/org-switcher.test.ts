import { describe, expect, it } from 'vitest'
import {
	MAX_RECENT_ORGS,
	orderOrgsForSwitcher,
	readRecentOrgIds,
	recordRecentOrgId,
	resolveOrgHotkey,
} from '../src/lib/org-switcher'

function memoryStorage(initial?: string) {
	const data = new Map<string, string>()
	if (initial !== undefined) data.set('hare:recent-orgs:v1', initial)
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, value),
	}
}

const orgs = [
	{ id: 'c', name: 'Charlie' },
	{ id: 'a', name: 'alpha' },
	{ id: 'b', name: 'Bravo' },
	{ id: 'd', name: 'Delta' },
]

describe('org switcher ordering', () => {
	it('puts active first, then MRU, then alphabetical', () => {
		const ordered = orderOrgsForSwitcher(orgs, ['d', 'b'], 'c')
		expect(ordered.map((o) => o.id)).toEqual(['c', 'd', 'b', 'a'])
		expect(ordered.map((o) => o.hotkey)).toEqual([1, 2, 3, 4])
		expect(ordered[0]?.isActive).toBe(true)
	})

	it('falls back to alphabetical with no history or active org', () => {
		expect(orderOrgsForSwitcher(orgs, [], null).map((o) => o.id)).toEqual(['a', 'b', 'c', 'd'])
	})

	it('only assigns hotkeys to the first nine', () => {
		const many = Array.from({ length: 11 }, (_, i) => ({
			id: `o${i}`,
			name: `Org ${String(i).padStart(2, '0')}`,
		}))
		const ordered = orderOrgsForSwitcher(many, [], null)
		expect(ordered[8]?.hotkey).toBe(9)
		expect(ordered[9]?.hotkey).toBeNull()
	})

	it('resolves digit hotkeys', () => {
		const ordered = orderOrgsForSwitcher(orgs, [], 'b')
		expect(resolveOrgHotkey('1', ordered)?.id).toBe('b')
		expect(resolveOrgHotkey('2', ordered)?.id).toBe('a')
		expect(resolveOrgHotkey('9', ordered)).toBeNull()
		expect(resolveOrgHotkey('0', ordered)).toBeNull()
		expect(resolveOrgHotkey('a', ordered)).toBeNull()
		expect(resolveOrgHotkey('12', ordered)).toBeNull()
	})
})

describe('recent org storage', () => {
	it('records MRU, dedupes and bounds', () => {
		const storage = memoryStorage()
		recordRecentOrgId('a', storage)
		recordRecentOrgId('b', storage)
		expect(recordRecentOrgId('a', storage)).toEqual(['a', 'b'])
		for (let i = 0; i < MAX_RECENT_ORGS + 5; i++) recordRecentOrgId(`x${i}`, storage)
		expect(readRecentOrgIds(storage)).toHaveLength(MAX_RECENT_ORGS)
	})

	it('tolerates corrupt storage and missing storage', () => {
		expect(readRecentOrgIds(memoryStorage('{nope'))).toEqual([])
		expect(readRecentOrgIds(memoryStorage('{"a":1}'))).toEqual([])
		expect(readRecentOrgIds(memoryStorage('["a",1,""]'))).toEqual(['a'])
		expect(readRecentOrgIds(null)).toEqual([])
		expect(recordRecentOrgId('a', null)).toEqual(['a'])
	})
})
