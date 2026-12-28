import { describe, expect, it, vi } from 'vitest'
import {
	clearOfflineCache,
	MAX_CACHED_CHAT_MESSAGES,
	MAX_CACHED_CHAT_THREADS,
	reconcileOfflineCacheOwner,
} from '../src/lib/db/offline-cache'
import {
	createMemoryOfflineStore,
	getDefaultOfflineStore,
	OFFLINE_CACHE_DB_NAME,
	OFFLINE_CACHE_SCHEMA_VERSION,
	OFFLINE_CACHE_STORE_NAME,
	type OfflineKeyValueStore,
} from '../src/lib/db/offline-store'

describe('offline cache store configuration', () => {
	it('keeps versioned database names and chat cache bounds stable', () => {
		expect(OFFLINE_CACHE_DB_NAME).toBe('hare-offline-cache')
		expect(OFFLINE_CACHE_STORE_NAME).toBe('entries')
		expect(OFFLINE_CACHE_SCHEMA_VERSION).toBe(1)
		expect(MAX_CACHED_CHAT_MESSAGES).toBe(50)
		expect(MAX_CACHED_CHAT_THREADS).toBe(20)
	})

	it('provides a working memory store that isolates stored values from callers', async () => {
		const store = createMemoryOfflineStore()
		const original = { list: ['a'] }
		await store.set('key', original)
		original.list.push('b')
		expect(await store.get<typeof original>('key')).toEqual({ list: ['a'] })

		const [, stored] = (await store.entries<typeof original>())[0] ?? []
		stored?.list.push('c')
		expect(await store.get<typeof original>('key')).toEqual({ list: ['a'] })

		await store.set('other', 2)
		expect((await store.entries()).map(([key]) => key).sort()).toEqual(['key', 'other'])
		await store.delete('key')
		expect(await store.get('key')).toBeUndefined()
		await store.clear()
		expect(await store.entries()).toEqual([])
	})

	it('degrades to a no-op store when IndexedDB is unavailable', async () => {
		const store = getDefaultOfflineStore()
		expect(getDefaultOfflineStore()).toBe(store)
		await store.set('key', { value: 1 })
		expect(await store.get('key')).toBeUndefined()
		expect(await store.entries()).toEqual([])
		await store.delete('key')
		await store.clear()
	})
})

describe('reconcileOfflineCacheOwner', () => {
	it('takes ownership on first use without clearing anything', async () => {
		const store = createMemoryOfflineStore()
		expect(await reconcileOfflineCacheOwner('user-a', store)).toBe(true)
		expect(await store.get('meta:owner')).toBe('user-a')
	})

	it('keeps cached data for the same owner and wipes it for a different one', async () => {
		const store = createMemoryOfflineStore()
		await reconcileOfflineCacheOwner('user-a', store)
		await store.set('query:user-a:["orgs"]', 'cached')

		expect(await reconcileOfflineCacheOwner('user-a', store)).toBe(true)
		expect(await store.get('query:user-a:["orgs"]')).toBe('cached')

		expect(await reconcileOfflineCacheOwner('user-b', store)).toBe(false)
		expect(await store.get('meta:owner')).toBe('user-b')
		expect(await store.get('query:user-a:["orgs"]')).toBeUndefined()
	})

	it('reports failure instead of throwing when the store is unavailable', async () => {
		const failing: OfflineKeyValueStore = {
			get: () => Promise.reject(new Error('Storage blocked')),
			set: () => Promise.reject(new Error('Storage blocked')),
			delete: () => Promise.resolve(),
			entries: () => Promise.resolve([]),
			clear: () => Promise.resolve(),
		}
		expect(await reconcileOfflineCacheOwner('user-a', failing)).toBe(false)
	})

	it('clearOfflineCache ignores storage failures so sign-out never blocks', async () => {
		const clear = vi.fn().mockRejectedValue(new Error('Storage blocked'))
		const store: OfflineKeyValueStore = {
			get: () => Promise.resolve(undefined),
			set: () => Promise.resolve(),
			delete: () => Promise.resolve(),
			entries: () => Promise.resolve([]),
			clear,
		}
		await expect(clearOfflineCache(store)).resolves.toBeUndefined()
		expect(clear).toHaveBeenCalledTimes(1)
	})
})
