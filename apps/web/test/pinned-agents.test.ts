import { describe, expect, it } from 'vitest'
import { parsePinned, togglePinned } from '../src/lib/pinned-agents'

describe('pinned agents', () => {
	it('pins and unpins, keeping the order they were pinned in', () => {
		const two = togglePinned({ ids: ['a'], agentId: 'b' })
		expect(two).toEqual(['a', 'b'])
		expect(togglePinned({ ids: two, agentId: 'a' })).toEqual(['b'])
	})

	it('reads anything unexpected in storage as nothing pinned', () => {
		expect(parsePinned(null)).toEqual([])
		expect(parsePinned('nope')).toEqual([])
		expect(parsePinned('{"a":1}')).toEqual([])
		expect(parsePinned('["a",2]')).toEqual(['a'])
	})
})
