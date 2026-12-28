import { describe, expect, it } from 'vitest'
import { contextBlockKey, seededBlockProvider } from '../src/context-blocks'

/** A store with the default provider's contract: `null` until the first write. */
function memoryStore(initiallyStored: string | null = null) {
	let stored = initiallyStored
	const writes: string[] = []
	return {
		writes,
		get: async () => stored,
		set: async (content: string) => {
			writes.push(content)
			stored = content
		},
	}
}

describe('seededBlockProvider', () => {
	it('should read the initial text until something is stored, without storing it', async () => {
		const store = memoryStore()
		const provider = seededBlockProvider({ store, initial: 'Start here' })
		expect(await provider.get()).toBe('Start here')
		expect(await provider.get()).toBe('Start here')
		expect(store.writes).toEqual([])
	})

	it('should prefer stored content over the initial text', async () => {
		const provider = seededBlockProvider({ store: memoryStore('Edited'), initial: 'Start here' })
		expect(await provider.get()).toBe('Edited')
	})

	it('should write through to the store', async () => {
		const store = memoryStore()
		const provider = seededBlockProvider({ store, initial: 'Start here' })
		await provider.set('Edited')
		expect(store.writes).toEqual(['Edited'])
		expect(await provider.get()).toBe('Edited')
	})

	it('should keep a cleared block cleared', async () => {
		const provider = seededBlockProvider({ store: memoryStore(), initial: 'Start here' })
		await provider.set('')
		expect(await provider.get()).toBe('')
	})
})

describe('contextBlockKey', () => {
	it('should use the bare label for the unnamed root session and suffix a named one', () => {
		expect(contextBlockKey({ label: 'notes', sessionId: '' })).toBe('notes')
		expect(contextBlockKey({ label: 'notes', sessionId: 's1' })).toBe('notes_s1')
	})
})
