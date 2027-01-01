import { QueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import {
	attachOfflineQueryPersistence,
	clearOfflineCache,
	createMemoryOfflineStore,
	getHareDb,
	hydrateOfflineQueries,
	isPersistableQueryKey,
	loadCachedChatThread,
	OFFLINE_CACHE_MAX_AGE_MS,
	OFFLINE_CACHE_SCHEMA_VERSION,
	saveCachedChatThread,
} from '../src/lib/db'
import type { OfflineKeyValueStore } from '../src/lib/db/offline-cache'

function makeQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				retry: false,
				staleTime: 30_000,
			},
		},
	})
}

function makeMessage(id: string, text: string): UIMessage {
	return {
		id,
		role: 'assistant',
		parts: [{ type: 'text', text }],
	}
}

async function flushMicrotasks() {
	await Promise.resolve()
	await Promise.resolve()
	await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('Web offline cache (IndexedDB / TanStack DB persistence)', () => {
	it('allowlists TanStack DB collection keys and rejects sensitive query keys', () => {
		expect(isPersistableQueryKey(['orgs'])).toBe(true)
		expect(isPersistableQueryKey(['agents', 'org-1'])).toBe(true)
		expect(isPersistableQueryKey(['activity', 'org-1', 7])).toBe(true)
		expect(isPersistableQueryKey(['members', 'org-1'])).toBe(true)
		expect(isPersistableQueryKey(['agents', 'org-1', 'agent-1', 'workflow-runs', 'list'])).toBe(
			true,
		)
		expect(isPersistableQueryKey(['agents', 'org-1', 'agent-1', 'skills', 'active'])).toBe(true)

		// Sensitive or non-collection keys must never be persisted to disk.
		expect(isPersistableQueryKey(['auth', 'session'])).toBe(false)
		expect(isPersistableQueryKey(['connect-token', 'agent-1'])).toBe(false)
		expect(isPersistableQueryKey(['provider-keys', 'org-1'])).toBe(false)
		expect(isPersistableQueryKey(['agents', 'org-1', 'agent-1', 'settings'])).toBe(false)
		expect(isPersistableQueryKey(['agents', 'org-1', 'agent-1', 'webhook'])).toBe(false)
		expect(isPersistableQueryKey(['agents', 'org-1', 'agent-1', 'mcp-secrets', 'github'])).toBe(
			false,
		)
		expect(isPersistableQueryKey(['agents', ''])).toBe(false)
	})

	it('persists allowlisted queries and hydrates a cold QueryClient + TanStack DB collection', async () => {
		const store = createMemoryOfflineStore()
		let clock = 1_700_000_000_000

		const warmQc = makeQueryClient()
		const detachWarm = attachOfflineQueryPersistence(warmQc, {
			store,
			debounceMs: 0,
			now: () => clock,
		})

		warmQc.setQueryData(['auth', 'session'], { user: { id: 'user-1' } })
		warmQc.setQueryData(['orgs'], [{ id: 'org-1', name: 'Acme', slug: 'acme' }])
		warmQc.setQueryData(['agents', 'org-1'], {
			role: 'owner',
			agents: [
				{
					id: 'agent-1',
					name: 'Helper',
					templateId: 'assistant',
					status: 'active',
					createdAt: '2026-01-01T00:00:00.000Z',
					modelId: 'gpt-4o',
					timezone: 'UTC',
				},
			],
		})
		// Sensitive query must NOT be written to the store.
		warmQc.setQueryData(['connect-token', 'agent-1'], 'secret-token-value')
		await flushMicrotasks()
		detachWarm()

		const storedEntries = await store.entries<unknown>()
		const keys = storedEntries.map(([k]) => k)
		expect(keys.some((k) => k.includes('connect-token'))).toBe(false)
		expect(keys.some((k) => k.includes('["orgs"]'))).toBe(true)
		expect(keys.some((k) => k.includes('["agents","org-1"]'))).toBe(true)

		// Cold browser boot hydrates cached collections with the original savedAt timestamp.
		clock += 60_000
		const coldQc = makeQueryClient()
		coldQc.setQueryData(['auth', 'session'], { user: { id: 'user-1' } })
		const detachCold = attachOfflineQueryPersistence(coldQc, {
			store,
			debounceMs: 0,
			now: () => clock,
		})
		await flushMicrotasks()

		expect(coldQc.getQueryData(['orgs'])).toEqual([{ id: 'org-1', name: 'Acme', slug: 'acme' }])
		expect(coldQc.getQueryState(['orgs'])?.dataUpdatedAt).toBe(1_700_000_000_000)

		const db = getHareDb(coldQc)
		const agents = db.agents('org-1')
		await agents.preload()
		expect(agents.get('agent-1')?.name).toBe('Helper')

		detachCold()
		await agents.cleanup()
		coldQc.clear()
		warmQc.clear()
		await new Promise((resolve) => setTimeout(resolve, 50))
	})

	it('does not overwrite fresher SSR data already present in QueryClient', async () => {
		const store = createMemoryOfflineStore()
		const staleTime = 1_700_000_000_000
		const freshTime = staleTime + 10_000

		await store.set('meta:owner', 'user-1')
		await store.set('query:user-1:["orgs"]', {
			schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
			savedAt: staleTime,
			value: {
				queryKey: ['orgs'],
				data: [{ id: 'org-stale', name: 'Stale Org', slug: 'stale' }],
			},
		})

		const qc = makeQueryClient()
		qc.setQueryData(['orgs'], [{ id: 'org-fresh', name: 'Fresh SSR Org', slug: 'fresh' }], {
			updatedAt: freshTime,
		})

		const count = await hydrateOfflineQueries(qc, {
			userId: 'user-1',
			store,
			now: () => freshTime + 1_000,
		})
		expect(count).toBe(0)
		expect(qc.getQueryData(['orgs'])).toEqual([
			{ id: 'org-fresh', name: 'Fresh SSR Org', slug: 'fresh' },
		])
	})

	it('evicts corrupt, mismatched-version, and expired entries on hydration', async () => {
		const store = createMemoryOfflineStore()
		const now = 1_700_000_000_000

		await store.set('meta:owner', 'user-1')
		await store.set('query:user-1:["orgs"]', {
			schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION + 99,
			savedAt: now,
			value: { queryKey: ['orgs'], data: [] },
		})
		await store.set('query:user-1:["agents","org-expired"]', {
			schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
			savedAt: now - OFFLINE_CACHE_MAX_AGE_MS - 1,
			value: { queryKey: ['agents', 'org-expired'], data: { role: 'owner', agents: [] } },
		})
		await store.set('query:user-1:["members","org-corrupt"]', 'not-an-envelope')

		const qc = makeQueryClient()
		const count = await hydrateOfflineQueries(qc, { userId: 'user-1', store, now: () => now })
		await flushMicrotasks()

		expect(count).toBe(0)
		expect(qc.getQueryData(['orgs'])).toBeUndefined()
		expect(await store.get('query:user-1:["orgs"]')).toBeUndefined()
		expect(await store.get('query:user-1:["agents","org-expired"]')).toBeUndefined()
		expect(await store.get('query:user-1:["members","org-corrupt"]')).toBeUndefined()
	})

	it('drops activity saved by a build that did not know about failures', async () => {
		const store = createMemoryOfflineStore()
		const now = 1_700_000_000_000
		const save = (days: number, data: unknown) =>
			store.set(`query:user-1:["activity","org-1",${days}]`, {
				schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
				savedAt: now,
				value: { queryKey: ['activity', 'org-1', days], data },
			})
		await store.set('meta:owner', 'user-1')
		await save(7, { live: [], recent: [] })
		await save(30, { live: [], recent: [], failures: [] })

		const qc = makeQueryClient()
		expect(await hydrateOfflineQueries(qc, { userId: 'user-1', store, now: () => now })).toBe(1)
		expect(qc.getQueryData(['activity', 'org-1', 7])).toBeUndefined()
		expect(await store.get('query:user-1:["activity","org-1",7]')).toBeUndefined()
		expect(qc.getQueryData(['activity', 'org-1', 30])).toBeDefined()
	})

	it('clears persisted data when signing out or switching users on a shared browser', async () => {
		const store = createMemoryOfflineStore()
		const qc = makeQueryClient()
		const detach = attachOfflineQueryPersistence(qc, { store, debounceMs: 0 })

		qc.setQueryData(['auth', 'session'], { user: { id: 'user-a' } })
		qc.setQueryData(['orgs'], [{ id: 'org-a', name: 'User A Org', slug: 'user-a' }])
		await flushMicrotasks()
		await saveCachedChatThread(
			'user-a',
			'agent-1',
			{ messages: [makeMessage('m1', 'Private to A')], times: { m1: 1_000 } },
			{ store },
		)

		// User B signs in without User A explicitly clicking sign-out.
		const qcB = makeQueryClient()
		const hydratedForB = await hydrateOfflineQueries(qcB, { userId: 'user-b', store })
		expect(hydratedForB).toBe(0)
		expect(qcB.getQueryData(['orgs'])).toBeUndefined()
		expect(await loadCachedChatThread('user-a', 'agent-1', { store })).toBeNull()

		// Explicit sign-out (session -> null) also wipes cache.
		await saveCachedChatThread(
			'user-b',
			'agent-2',
			{ messages: [makeMessage('m2', 'Private to B')], times: { m2: 2_000 } },
			{ store },
		)
		qc.setQueryData(['auth', 'session'], null)
		await flushMicrotasks()
		expect(await loadCachedChatThread('user-b', 'agent-2', { store })).toBeNull()

		detach()
	})

	it('persists recent chat threads with message trimming, LRU eviction, and clearOfflineCache', async () => {
		const store = createMemoryOfflineStore()
		let clock = 1_700_000_000_000

		const manyMessages = [
			makeMessage('m1', 'first'),
			makeMessage('m2', 'second'),
			makeMessage('m3', 'third'),
			makeMessage('m4', 'fourth'),
		]
		await saveCachedChatThread(
			'user-1',
			'agent-1',
			{
				messages: manyMessages,
				times: { m1: 1, m2: 2, m3: 3, m4: 4 },
			},
			{ store, now: () => clock, maxMessages: 2, maxThreads: 2 },
		)

		const loaded = await loadCachedChatThread('user-1', 'agent-1', { store, now: () => clock })
		expect(loaded?.messages.map((m) => m.id)).toEqual(['m3', 'm4'])
		expect(loaded?.times).toEqual({ m3: 3, m4: 4 })

		// Saving a 3rd thread with maxThreads=2 evicts the oldest (agent-1).
		clock += 1_000
		await saveCachedChatThread(
			'user-1',
			'agent-2',
			{ messages: [makeMessage('a2', 'two')], times: { a2: 10 } },
			{ store, now: () => clock, maxThreads: 2 },
		)
		clock += 1_000
		await saveCachedChatThread(
			'user-1',
			'agent-3',
			{ messages: [makeMessage('a3', 'three')], times: { a3: 20 } },
			{ store, now: () => clock, maxThreads: 2 },
		)

		expect(await loadCachedChatThread('user-1', 'agent-1', { store, now: () => clock })).toBeNull()
		expect(
			(await loadCachedChatThread('user-1', 'agent-2', { store, now: () => clock }))?.messages[0]
				?.id,
		).toBe('a2')
		expect(
			(await loadCachedChatThread('user-1', 'agent-3', { store, now: () => clock }))?.messages[0]
				?.id,
		).toBe('a3')

		await clearOfflineCache(store)
		expect(await loadCachedChatThread('user-1', 'agent-2', { store, now: () => clock })).toBeNull()
		expect(await loadCachedChatThread('user-1', 'agent-3', { store, now: () => clock })).toBeNull()
	})

	it('avoids full-store entries() scans after chat LRU index is initialized', async () => {
		const backing = createMemoryOfflineStore()
		let entriesCalls = 0
		const store: OfflineKeyValueStore = {
			get: (k) => backing.get(k),
			set: (k, v) => backing.set(k, v),
			delete: (k) => backing.delete(k),
			clear: () => backing.clear(),
			entries: () => {
				entriesCalls += 1
				return backing.entries()
			},
		}
		let clock = 1_700_000_000_000

		await saveCachedChatThread(
			'user-1',
			'agent-1',
			{ messages: [makeMessage('m1', 'one')], times: { m1: 1 } },
			{ store, now: () => clock, maxThreads: 2 },
		)
		expect(entriesCalls).toBe(1)

		clock += 1_000
		await saveCachedChatThread(
			'user-1',
			'agent-2',
			{ messages: [makeMessage('m2', 'two')], times: { m2: 2 } },
			{ store, now: () => clock, maxThreads: 2 },
		)
		clock += 1_000
		await saveCachedChatThread(
			'user-1',
			'agent-3',
			{ messages: [makeMessage('m3', 'three')], times: { m3: 3 } },
			{ store, now: () => clock, maxThreads: 2 },
		)

		// Subsequent saves use the metadata index without re-scanning all cached entries.
		expect(entriesCalls).toBe(1)
		expect(await loadCachedChatThread('user-1', 'agent-1', { store, now: () => clock })).toBeNull()
		expect(
			(await loadCachedChatThread('user-1', 'agent-3', { store, now: () => clock }))?.messages[0]
				?.id,
		).toBe('m3')
	})

	it('batches multi-key chat saves/evictions and stale query prunes via writeBatch', async () => {
		const backing = createMemoryOfflineStore()
		let batchCalls = 0
		let setCalls = 0
		let deleteCalls = 0
		const store: OfflineKeyValueStore = {
			get: (k) => backing.get(k),
			set: (k, v) => {
				setCalls += 1
				return backing.set(k, v)
			},
			delete: (k) => {
				deleteCalls += 1
				return backing.delete(k)
			},
			writeBatch: (batch) => {
				batchCalls += 1
				return backing.writeBatch!(batch)
			},
			clear: () => backing.clear(),
			entries: (p) => backing.entries(p),
		}

		let clock = 1_700_000_000_000
		await saveCachedChatThread(
			'user-1',
			'agent-1',
			{ messages: [makeMessage('m1', 'one')], times: { m1: 1 } },
			{ store, now: () => clock, maxThreads: 1 },
		)
		clock += 1_000
		await saveCachedChatThread(
			'user-1',
			'agent-2',
			{ messages: [makeMessage('m2', 'two')], times: { m2: 2 } },
			{ store, now: () => clock, maxThreads: 1 },
		)
		// Only meta:owner used store.set; thread + index + evicted thread used 2 writeBatch commits.
		expect(setCalls).toBe(1)
		expect(deleteCalls).toBe(0)
		expect(batchCalls).toBe(2)
		expect(await loadCachedChatThread('user-1', 'agent-1', { store, now: () => clock })).toBeNull()
		expect(
			(await loadCachedChatThread('user-1', 'agent-2', { store, now: () => clock }))?.messages[0]
				?.id,
		).toBe('m2')

		// Corrupt entries prune in a single writeBatch call during hydrateOfflineQueries.
		await backing.set('query:user-1:["orgs"]', 'corrupt-1')
		await backing.set('query:user-1:["members","org-1"]', 'corrupt-2')
		const qc = makeQueryClient()
		await hydrateOfflineQueries(qc, { userId: 'user-1', store, now: () => clock })
		expect(batchCalls).toBe(3)
		expect(deleteCalls).toBe(0)
	})
})
