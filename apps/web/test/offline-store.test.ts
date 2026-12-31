import { describe, expect, it, vi } from 'vitest'
import {
	clearOfflineCache,
	MAX_CACHED_CHAT_MESSAGES,
	MAX_CACHED_CHAT_THREADS,
	reconcileOfflineCacheOwner,
} from '../src/lib/db/offline-cache'
import {
	createIndexedDbStore,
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

/** Minimal in-memory IndexedDB covering only the surface `createIndexedDbStore` uses. */
const POISON = { __poison: true }

interface FakeEvent {
	target: unknown
}
type FakeHandler = ((event: FakeEvent) => void) | null

interface FakeRequest {
	result: unknown
	error: unknown
	onsuccess: FakeHandler
	onerror: FakeHandler
}

interface FakeTransaction {
	error: unknown
	oncomplete: FakeHandler
	onerror: FakeHandler
	onabort: FakeHandler
	aborted: boolean
	failed: boolean
	pending: number
	finished: boolean
	objectStore: () => FakeObjectStore
	abort: () => void
}

interface FakeObjectStore {
	put: (value: unknown, key: string) => FakeRequest
	get: (key: string) => FakeRequest
	delete: (key: string) => FakeRequest
	clear: () => FakeRequest
	openCursor: (range?: { lower?: string; upper?: string }) => FakeRequest
}

function createFakeIndexedDb() {
	const data = new Map<string, unknown>()
	let transactionCount = 0

	const makeTransaction = (): FakeTransaction => {
		// Real IndexedDB rolls back every write when a transaction aborts.
		const snapshot = new Map(data)
		const tx: FakeTransaction = {
			error: undefined,
			oncomplete: null,
			onerror: null,
			onabort: null,
			aborted: false,
			failed: false,
			pending: 0,
			finished: false,
			objectStore: () => store,
			abort() {
				tx.aborted = true
			},
		}
		const drain = () => {
			queueMicrotask(() => {
				if (tx.finished) return
				if (tx.pending > 0) {
					drain()
					return
				}
				tx.finished = true
				if (tx.aborted || tx.failed) {
					data.clear()
					for (const [k, v] of snapshot) data.set(k, v)
					tx.onabort?.({ target: tx })
				} else tx.oncomplete?.({ target: tx })
			})
		}
		const request = <T>(run: () => T): FakeRequest => {
			tx.pending += 1
			const req: FakeRequest = {
				result: undefined,
				error: undefined,
				onsuccess: null,
				onerror: null,
			}
			queueMicrotask(() => {
				try {
					req.result = run()
					req.onsuccess?.({ target: req })
				} catch (error) {
					req.error = error
					tx.failed = true
					req.onerror?.({ target: req })
				} finally {
					tx.pending -= 1
					drain()
				}
			})
			return req
		}
		const store: FakeObjectStore = {
			put(value, key) {
				return request(() => {
					if (value === POISON) throw new Error('QuotaExceededError')
					data.set(key, value)
					return undefined
				})
			},
			get(key) {
				return request(() => data.get(key))
			},
			delete(key) {
				return request(() => {
					data.delete(key)
					return undefined
				})
			},
			clear() {
				return request(() => {
					data.clear()
					return undefined
				})
			},
			openCursor(range) {
				const keys = [...data.keys()].sort()
				let index = 0
				const req: FakeRequest = { result: null, error: undefined, onsuccess: null, onerror: null }
				const deliver = () => {
					while (index < keys.length) {
						const key = keys[index]
						index += 1
						if (range?.lower !== undefined && key < range.lower) continue
						if (range?.upper !== undefined && key > range.upper) continue
						req.result = {
							key,
							value: data.get(key),
							continue: () => queueMicrotask(deliver),
						}
						req.onsuccess?.({ target: req })
						return
					}
					req.result = null
					req.onsuccess?.({ target: req })
				}
				queueMicrotask(deliver)
				return req
			},
		}
		drain()
		return tx
	}

	const indexedDB = {
		open(_name: string, _version?: number) {
			const req: FakeRequest = {
				result: undefined,
				error: undefined,
				onsuccess: null,
				onerror: null,
			}
			queueMicrotask(() => {
				const db = {
					objectStoreNames: { contains: () => true },
					onversionchange: null as FakeHandler,
					transaction: (_storeName: string, _mode?: string) => {
						transactionCount += 1
						return makeTransaction()
					},
					close() {},
				}
				req.result = db
				// The store's upgrade handler is a no-op here (the store already exists).
				req.onsuccess?.({ target: req })
			})
			return req
		},
	}
	const IDBKeyRange = {
		bound(lower: string, upper: string) {
			return { lower, upper }
		},
	}
	return { indexedDB, IDBKeyRange, data, getTransactionCount: () => transactionCount }
}

describe('createIndexedDbStore', () => {
	it('commits a writeBatch in a single transaction and rejects atomically on failure', async () => {
		const fake = createFakeIndexedDb()
		vi.stubGlobal('indexedDB', fake.indexedDB)
		vi.stubGlobal('IDBKeyRange', fake.IDBKeyRange)
		const store = createIndexedDbStore('test-db')

		await store.set('existing', 'old')
		const before = fake.getTransactionCount()
		await store.writeBatch!({
			puts: [
				['a', 1],
				['b', 2],
			],
			deletes: ['existing'],
		})
		// One readwrite transaction for the whole batch, not one per key.
		expect(fake.getTransactionCount()).toBe(before + 1)
		expect(await store.get('a')).toBe(1)
		expect(await store.get('b')).toBe(2)
		expect(await store.get('existing')).toBeUndefined()

		// A failing put aborts the transaction: no partial writes survive.
		await expect(
			store.writeBatch!({
				puts: [
					['c', 3],
					['poison', POISON],
				],
			}),
		).rejects.toThrow()
		expect(await store.get('c')).toBeUndefined()
		expect(await store.get('poison')).toBeUndefined()
		vi.unstubAllGlobals()
	})
})
