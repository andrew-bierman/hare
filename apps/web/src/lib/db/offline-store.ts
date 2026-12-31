// Low-level async key-value store backed by IndexedDB in browsers, with an in-memory adapter
// for tests and graceful no-op fallback during SSR or private-browsing storage restrictions.

export const OFFLINE_CACHE_DB_NAME = 'hare-offline-cache'
export const OFFLINE_CACHE_STORE_NAME = 'entries'
export const OFFLINE_CACHE_SCHEMA_VERSION = 1

/** Batch of puts and deletes executed in a single IndexedDB readwrite transaction. */
export interface OfflineWriteBatch {
	puts?: ReadonlyArray<readonly [string, unknown]>
	deletes?: readonly string[]
}

/** Async key-value backend for offline persistence (IndexedDB in browsers, in-memory in tests). */
export interface OfflineKeyValueStore {
	get<T>(key: string): Promise<T | undefined>
	set<T>(key: string, value: T): Promise<void>
	delete(key: string): Promise<void>
	writeBatch?(batch: OfflineWriteBatch): Promise<void>
	entries<T>(prefix?: string): Promise<Array<[string, T]>>
	clear(): Promise<void>
}

/** Isolated in-memory store for unit tests and non-IndexedDB environments. */
export function createMemoryOfflineStore(): OfflineKeyValueStore {
	const map = new Map<string, unknown>()
	return {
		get<T>(key: string) {
			return Promise.resolve(map.get(key) as T | undefined)
		},
		set<T>(key: string, value: T) {
			map.set(key, structuredClone(value))
			return Promise.resolve()
		},
		delete(key: string) {
			map.delete(key)
			return Promise.resolve()
		},
		writeBatch(batch) {
			if (batch.puts) {
				for (const [k, v] of batch.puts) map.set(k, structuredClone(v))
			}
			if (batch.deletes) {
				for (const k of batch.deletes) map.delete(k)
			}
			return Promise.resolve()
		},
		entries<T>(prefix?: string) {
			const result: Array<[string, T]> = []
			for (const [k, v] of map.entries()) {
				if (prefix && !k.startsWith(prefix)) continue
				result.push([k, structuredClone(v) as T])
			}
			return Promise.resolve(result)
		},
		clear() {
			map.clear()
			return Promise.resolve()
		},
	}
}

/** No-op store used during SSR or when IndexedDB is blocked/unavailable. */
const noopOfflineStore: OfflineKeyValueStore = {
	get: () => Promise.resolve(undefined),
	set: () => Promise.resolve(),
	delete: () => Promise.resolve(),
	writeBatch: () => Promise.resolve(),
	entries: () => Promise.resolve([]),
	clear: () => Promise.resolve(),
}

export function createIndexedDbStore(dbName = OFFLINE_CACHE_DB_NAME): OfflineKeyValueStore {
	if (typeof indexedDB === 'undefined') return noopOfflineStore

	let dbPromise: Promise<IDBDatabase | null> | null = null

	const openDb = (): Promise<IDBDatabase | null> => {
		if (dbPromise) return dbPromise
		dbPromise = new Promise((resolve) => {
			try {
				const request = indexedDB.open(dbName, OFFLINE_CACHE_SCHEMA_VERSION)
				request.onupgradeneeded = () => {
					const db = request.result
					if (!db.objectStoreNames.contains(OFFLINE_CACHE_STORE_NAME)) {
						db.createObjectStore(OFFLINE_CACHE_STORE_NAME)
					}
				}
				request.onsuccess = () => {
					const db = request.result
					db.onversionchange = () => {
						db.close()
						dbPromise = null
					}
					resolve(db)
				}
				request.onerror = () => {
					dbPromise = null
					resolve(null)
				}
				request.onblocked = () => {
					dbPromise = null
					resolve(null)
				}
			} catch {
				dbPromise = null
				resolve(null)
			}
		})
		return dbPromise
	}

	const runRequest = async <R>(
		mode: IDBTransactionMode,
		fn: (store: IDBObjectStore) => IDBRequest<R>,
	): Promise<R | undefined> => {
		const db = await openDb()
		if (!db) return undefined
		return new Promise<R | undefined>((resolve) => {
			try {
				const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, mode)
				const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME)
				const req = fn(store)
				req.onsuccess = () => resolve(req.result)
				req.onerror = () => resolve(undefined)
				tx.onabort = () => resolve(undefined)
			} catch {
				resolve(undefined)
			}
		})
	}

	return {
		async get<T>(key: string) {
			const value = await runRequest('readonly', (store) => store.get(key) as IDBRequest<unknown>)
			return value as T | undefined
		},
		async set<T>(key: string, value: T) {
			await runRequest('readwrite', (store) => store.put(value, key))
		},
		async delete(key: string) {
			await runRequest('readwrite', (store) => store.delete(key))
		},
		async writeBatch(batch) {
			const puts = batch.puts ?? []
			const deletes = batch.deletes ?? []
			if (puts.length === 0 && deletes.length === 0) return
			const db = await openDb()
			if (!db) return
			// All-or-nothing: every put/delete commits in one transaction, or none do. A request
			// error aborts the transaction, so callers can tell success from failure.
			await new Promise<void>((resolve, reject) => {
				try {
					const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readwrite')
					const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME)
					let failure: unknown
					const onRequestError = (req: IDBRequest) => {
						failure ??= req.error ?? new Error('IndexedDB request failed')
						try {
							tx.abort()
						} catch {
							// Already aborted/committed; onabort or onerror settles the promise.
						}
					}
					tx.oncomplete = () => resolve()
					tx.onerror = () =>
						reject(
							failure instanceof Error
								? failure
								: tx.error instanceof Error
									? tx.error
									: new Error('IndexedDB transaction failed'),
						)
					tx.onabort = () =>
						reject(failure instanceof Error ? failure : new Error('IndexedDB transaction aborted'))
					for (const [key, value] of puts) {
						const req = store.put(value, key)
						req.onerror = () => onRequestError(req)
					}
					for (const key of deletes) {
						const req = store.delete(key)
						req.onerror = () => onRequestError(req)
					}
				} catch (error) {
					reject(error instanceof Error ? error : new Error('IndexedDB writeBatch failed'))
				}
			})
		},
		async entries<T>(prefix?: string) {
			const db = await openDb()
			if (!db) return []
			return new Promise<Array<[string, T]>>((resolve) => {
				try {
					const tx = db.transaction(OFFLINE_CACHE_STORE_NAME, 'readonly')
					const store = tx.objectStore(OFFLINE_CACHE_STORE_NAME)
					const result: Array<[string, T]> = []
					const range =
						prefix && typeof IDBKeyRange !== 'undefined'
							? IDBKeyRange.bound(prefix, `${prefix}\uffff`)
							: undefined
					const req = store.openCursor(range)
					req.onsuccess = () => {
						const cursor = req.result
						if (!cursor) {
							resolve(result)
							return
						}
						if (typeof cursor.key === 'string' && (!prefix || cursor.key.startsWith(prefix))) {
							result.push([cursor.key, cursor.value as T])
						}
						cursor.continue()
					}
					req.onerror = () => resolve([])
					tx.onabort = () => resolve([])
				} catch {
					resolve([])
				}
			})
		},
		async clear() {
			await runRequest('readwrite', (store) => store.clear())
		},
	}
}

let defaultStore: OfflineKeyValueStore | null = null

export function getDefaultOfflineStore(): OfflineKeyValueStore {
	defaultStore ??= createIndexedDbStore()
	return defaultStore
}
