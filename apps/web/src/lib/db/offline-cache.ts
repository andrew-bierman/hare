// Versioned, IndexedDB-backed offline cache for Hare's TanStack DB query collections and recent
// chat threads, mirroring HareKit's LocalCache.swift for instant stale-while-revalidate hydration.
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import {
	getDefaultOfflineStore,
	OFFLINE_CACHE_SCHEMA_VERSION,
	type OfflineKeyValueStore,
} from './offline-store'

export {
	createMemoryOfflineStore,
	OFFLINE_CACHE_DB_NAME,
	OFFLINE_CACHE_SCHEMA_VERSION,
	OFFLINE_CACHE_STORE_NAME,
	type OfflineKeyValueStore,
	type OfflineWriteBatch,
} from './offline-store'

export const OFFLINE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CACHED_CHAT_MESSAGES = 50
export const MAX_CACHED_CHAT_THREADS = 20

const OWNER_META_KEY = 'meta:owner'
const CHAT_INDEX_PREFIX = 'meta:chat-index:'
const QUERY_PREFIX = 'query:'
const CHAT_PREFIX = 'chat:'
const DEFAULT_DEBOUNCE_MS = 150

interface CacheEnvelope<T> {
	schemaVersion: number
	savedAt: number
	value: T
}

interface PersistedQueryEntry {
	queryKey: QueryKey
	data: unknown
}

/** Persisted snapshot of a chat thread's recent messages and message timestamps. */
export interface CachedChatThread {
	messages: UIMessage[]
	times: Record<string, number>
}

interface SessionLike {
	user?: { id?: unknown } | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidEnvelope<T>(raw: unknown, now: number, maxAgeMs: number): raw is CacheEnvelope<T> {
	if (!isRecord(raw)) return false
	if (raw.schemaVersion !== OFFLINE_CACHE_SCHEMA_VERSION) return false
	if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) return false
	if (now - raw.savedAt > maxAgeMs) return false
	return 'value' in raw
}

function extractUserId(session: unknown): string | null {
	if (!isRecord(session)) return null
	const user = (session as SessionLike).user
	return typeof user?.id === 'string' && user.id.length > 0 ? user.id : null
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0
}

/**
 * Explicit allowlist of non-sensitive TanStack Query keys backed by TanStack DB collections and
 * slash-skill autocomplete. Auth tokens, sessions, BYOK keys, MCP secrets, and webhooks are
 * intentionally excluded and never written to disk.
 */
export function isPersistableQueryKey(queryKey: readonly unknown[]): boolean {
	if (queryKey.length === 0) return false
	const first: unknown = queryKey[0]
	const second: unknown = queryKey[1]
	const third: unknown = queryKey[2]
	const fourth: unknown = queryKey[3]
	const fifth: unknown = queryKey[4]

	if (first === 'orgs' && queryKey.length === 1) return true
	if (first === 'agents' && queryKey.length === 2 && nonEmptyString(second)) return true
	if (
		first === 'activity' &&
		queryKey.length === 3 &&
		nonEmptyString(second) &&
		typeof third === 'number'
	) {
		return true
	}
	if (first === 'members' && queryKey.length === 2 && nonEmptyString(second)) return true
	if (
		first === 'agents' &&
		queryKey.length === 5 &&
		nonEmptyString(second) &&
		nonEmptyString(third) &&
		fourth === 'workflow-runs' &&
		fifth === 'list'
	) {
		return true
	}
	if (
		first === 'agents' &&
		queryKey.length === 5 &&
		nonEmptyString(second) &&
		nonEmptyString(third) &&
		fourth === 'skills' &&
		nonEmptyString(fifth)
	) {
		return true
	}
	return false
}

/** Whether a persisted payload has the fields its screen reads; one saved by an older build may not. */
function isCurrentQueryData(queryKey: readonly unknown[], data: unknown): boolean {
	return queryKey[0] !== 'activity' || (isRecord(data) && Array.isArray(data.failures))
}

function queryStorageKey(userId: string, queryKey: readonly unknown[]): string {
	return `${QUERY_PREFIX}${userId}:${JSON.stringify(queryKey)}`
}

function chatStorageKey(userId: string, agentId: string): string {
	return `${CHAT_PREFIX}${userId}:${agentId}`
}

function chatIndexKey(userId: string): string {
	return `${CHAT_INDEX_PREFIX}${userId}`
}

function isChatIndex(value: unknown): value is Record<string, number> {
	if (!isRecord(value)) return false
	for (const ts of Object.values(value)) {
		if (typeof ts !== 'number' || !Number.isFinite(ts)) return false
	}
	return true
}

const verifiedOwners = new WeakMap<OfflineKeyValueStore, string>()

/** Wipes all persisted queries and cached chat threads (called on sign-out, delete, or user switch). */
export async function clearOfflineCache(
	store: OfflineKeyValueStore = getDefaultOfflineStore(),
): Promise<void> {
	verifiedOwners.delete(store)
	try {
		await store.clear()
	} catch {
		// Ignore storage failures so sign-out never blocks.
	}
}

/**
 * Ensures the offline cache belongs to `userId`. If a different user previously owned the store on
 * this browser, clears all persisted entries before returning.
 */
export async function reconcileOfflineCacheOwner(
	userId: string,
	store: OfflineKeyValueStore = getDefaultOfflineStore(),
): Promise<boolean> {
	if (verifiedOwners.get(store) === userId) return true
	try {
		const previousOwner = await store.get<string>(OWNER_META_KEY)
		if (previousOwner && previousOwner !== userId) {
			verifiedOwners.delete(store)
			await store.clear()
			await store.set(OWNER_META_KEY, userId)
			verifiedOwners.set(store, userId)
			return false
		}
		if (!previousOwner) {
			await store.set(OWNER_META_KEY, userId)
		}
		verifiedOwners.set(store, userId)
		return true
	} catch {
		return false
	}
}

/**
 * Hydrates persisted TanStack Query entries for `userId` into `queryClient` without overwriting
 * fresher SSR or network data. Uses the stored `savedAt` timestamp as `updatedAt` so queries
 * render immediately and still revalidate in the background when online.
 */
export async function hydrateOfflineQueries(
	queryClient: QueryClient,
	options: {
		userId: string
		store?: OfflineKeyValueStore
		now?: () => number
		maxAgeMs?: number
	},
): Promise<number> {
	const store = options.store ?? getDefaultOfflineStore()
	const now = (options.now ?? Date.now)()
	const maxAgeMs = options.maxAgeMs ?? OFFLINE_CACHE_MAX_AGE_MS
	const prefix = `${QUERY_PREFIX}${options.userId}:`

	const sameOwner = await reconcileOfflineCacheOwner(options.userId, store)
	if (!sameOwner) return 0

	const allEntries = await store.entries<unknown>(prefix)
	const staleKeys: string[] = []
	let hydrated = 0

	for (const [key, raw] of allEntries) {
		if (!key.startsWith(prefix)) continue
		if (!isValidEnvelope<PersistedQueryEntry>(raw, now, maxAgeMs)) {
			staleKeys.push(key)
			continue
		}
		const payload = raw.value
		if (
			!isRecord(payload) ||
			!Array.isArray(payload.queryKey) ||
			!isPersistableQueryKey(payload.queryKey) ||
			!isCurrentQueryData(payload.queryKey, payload.data)
		) {
			staleKeys.push(key)
			continue
		}
		const existing = queryClient.getQueryState(payload.queryKey)
		if (existing?.dataUpdatedAt && existing.dataUpdatedAt >= raw.savedAt) {
			continue
		}
		queryClient.setQueryData(payload.queryKey, payload.data, { updatedAt: raw.savedAt })
		hydrated += 1
	}

	if (staleKeys.length > 0) {
		// Best-effort prune: a storage failure must not fail hydration.
		try {
			if (store.writeBatch) {
				await store.writeBatch({ deletes: staleKeys })
			} else {
				await Promise.allSettled(staleKeys.map((key) => store.delete(key)))
			}
		} catch {
			// Ignore storage failures.
		}
	}

	return hydrated
}

/**
 * Attaches stale-while-revalidate IndexedDB persistence to a browser `QueryClient`.
 * Hydrates after session resolution (never synchronously during SSR hydration) and persists
 * allowlisted TanStack DB collection queries with per-key debouncing.
 */
export function attachOfflineQueryPersistence(
	queryClient: QueryClient,
	options: {
		store?: OfflineKeyValueStore
		debounceMs?: number
		now?: () => number
		maxAgeMs?: number
	} = {},
): () => void {
	const store = options.store ?? getDefaultOfflineStore()
	const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
	const now = options.now ?? Date.now
	const maxAgeMs = options.maxAgeMs ?? OFFLINE_CACHE_MAX_AGE_MS

	let activeUserId: string | null = null
	let hydratedUserId: string | null = null
	let disposed = false
	const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()

	const cancelTimers = () => {
		for (const timer of pendingTimers.values()) clearTimeout(timer)
		pendingTimers.clear()
	}

	const schedulePersist = (userId: string, queryKey: QueryKey, data: unknown) => {
		if (disposed) return
		const key = queryStorageKey(userId, queryKey)
		const existingTimer = pendingTimers.get(key)
		if (existingTimer) clearTimeout(existingTimer)
		const write = () => {
			pendingTimers.delete(key)
			if (disposed || activeUserId !== userId) return
			const envelope: CacheEnvelope<PersistedQueryEntry> = {
				schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
				savedAt: now(),
				value: { queryKey, data },
			}
			void store.set(key, envelope).catch(() => {})
		}
		if (debounceMs <= 0) {
			write()
		} else {
			pendingTimers.set(key, setTimeout(write, debounceMs))
		}
	}

	const syncSession = (sessionData: unknown, hasSessionData: boolean) => {
		if (!hasSessionData) return
		const userId = extractUserId(sessionData)
		if (!userId) {
			activeUserId = null
			hydratedUserId = null
			cancelTimers()
			void clearOfflineCache(store)
			return
		}
		activeUserId = userId
		if (hydratedUserId === userId) return
		hydratedUserId = userId
		// Hydrate on a microtask so initial SSR hydration markup matches before cached entries apply.
		void Promise.resolve().then(() => {
			if (disposed || activeUserId !== userId) return
			return hydrateOfflineQueries(queryClient, { userId, store, now, maxAgeMs })
		})
	}

	const initialSessionState = queryClient.getQueryState(['auth', 'session'])
	if (initialSessionState?.status === 'success') {
		syncSession(initialSessionState.data, true)
	}

	const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
		if (disposed) return
		const queryKey = event.query.queryKey as readonly unknown[]
		const state = event.query.state

		if (
			queryKey.length === 2 &&
			queryKey[0] === 'auth' &&
			queryKey[1] === 'session' &&
			event.type === 'updated' &&
			event.action.type === 'success'
		) {
			syncSession(state.data, true)
			return
		}

		if (
			event.type === 'updated' &&
			event.action.type === 'success' &&
			activeUserId &&
			state.data !== undefined &&
			isPersistableQueryKey(queryKey)
		) {
			schedulePersist(activeUserId, queryKey, state.data)
		}
	})

	return () => {
		disposed = true
		cancelTimers()
		unsubscribe()
	}
}

/** Loads the cached recent messages and timestamps for `(userId, agentId)`, or null on miss. */
export async function loadCachedChatThread(
	userId: string,
	agentId: string,
	options: {
		store?: OfflineKeyValueStore
		now?: () => number
		maxAgeMs?: number
	} = {},
): Promise<CachedChatThread | null> {
	if (!userId || !agentId) return null
	const store = options.store ?? getDefaultOfflineStore()
	const now = (options.now ?? Date.now)()
	const maxAgeMs = options.maxAgeMs ?? OFFLINE_CACHE_MAX_AGE_MS
	const key = chatStorageKey(userId, agentId)

	try {
		const raw = await store.get<unknown>(key)
		if (!raw) return null
		if (!isValidEnvelope<CachedChatThread>(raw, now, maxAgeMs)) {
			void store.delete(key)
			return null
		}
		const payload = raw.value
		if (!isRecord(payload) || !Array.isArray(payload.messages) || !isRecord(payload.times)) {
			void store.delete(key)
			return null
		}
		return payload
	} catch {
		return null
	}
}

/**
 * Persists up to `MAX_CACHED_CHAT_MESSAGES` recent messages and their timestamps for `(userId, agentId)`,
 * evicting the oldest cached threads beyond `MAX_CACHED_CHAT_THREADS`.
 */
export async function saveCachedChatThread(
	userId: string,
	agentId: string,
	thread: CachedChatThread,
	options: {
		store?: OfflineKeyValueStore
		now?: () => number
		maxMessages?: number
		maxThreads?: number
	} = {},
): Promise<void> {
	if (!userId || !agentId || thread.messages.length === 0) return
	const store = options.store ?? getDefaultOfflineStore()
	const now = (options.now ?? Date.now)()
	const maxMessages = options.maxMessages ?? MAX_CACHED_CHAT_MESSAGES
	const maxThreads = options.maxThreads ?? MAX_CACHED_CHAT_THREADS

	const trimmedMessages = thread.messages.slice(-maxMessages)
	const keptIds = new Set(trimmedMessages.map((m) => m.id))
	const trimmedTimes: Record<string, number> = {}
	for (const [id, ts] of Object.entries(thread.times)) {
		if (keptIds.has(id) && typeof ts === 'number') {
			trimmedTimes[id] = ts
		}
	}

	const key = chatStorageKey(userId, agentId)
	const envelope: CacheEnvelope<CachedChatThread> = {
		schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
		savedAt: now,
		value: {
			messages: trimmedMessages,
			times: trimmedTimes,
		},
	}

	try {
		await reconcileOfflineCacheOwner(userId, store)
		const indexKey = chatIndexKey(userId)
		const existingIndex = await store.get<unknown>(indexKey)
		let index: Record<string, number>
		if (isChatIndex(existingIndex)) {
			index = { ...existingIndex }
		} else {
			// Seed index once from any legacy pre-index cached threads.
			const prefix = `${CHAT_PREFIX}${userId}:`
			const entries = await store.entries<unknown>(prefix)
			index = {}
			for (const [entryKey, raw] of entries) {
				if (!entryKey.startsWith(prefix)) continue
				index[entryKey] = isRecord(raw) && typeof raw.savedAt === 'number' ? raw.savedAt : 0
			}
		}

		index[key] = now
		const evictedKeys: string[] = []
		const chatEntries = Object.entries(index)
		if (chatEntries.length > maxThreads) {
			chatEntries.sort((a, b) => b[1] - a[1])
			for (const [staleKey] of chatEntries.slice(maxThreads)) {
				delete index[staleKey]
				evictedKeys.push(staleKey)
			}
		}

		if (store.writeBatch) {
			// One transaction: the thread, its index entry and any evictions commit together or
			// not at all, so a quota error cannot leave the index pointing at a missing thread.
			await store.writeBatch({
				puts: [
					[key, envelope],
					[indexKey, index],
				],
				deletes: evictedKeys,
			})
		} else {
			await Promise.all([
				store.set(key, envelope),
				store.set(indexKey, index),
				...evictedKeys.map((staleKey) => store.delete(staleKey)),
			])
		}
	} catch {
		// Ignore storage quota or private-browsing failures.
	}
}
