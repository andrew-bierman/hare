import { readFileSync } from 'node:fs'
import path from 'node:path'
import { QueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import {
	clearOfflineCache,
	createMemoryOfflineStore,
	hydrateOfflineQueries,
	OFFLINE_CACHE_SCHEMA_VERSION,
	type OfflineKeyValueStore,
	saveCachedChatThread,
} from '../src/lib/db/offline-cache'

const srcDir = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
	return readFileSync(path.join(srcDir, relPath), 'utf8')
}

function makeMessage(id: string, text: string): UIMessage {
	return {
		id,
		role: 'assistant',
		parts: [{ type: 'text', text }],
	}
}

describe('root client bundle module isolation & offline cache startup fast paths', () => {
	it('keeps router.tsx and login-form.tsx off the @/lib/db barrel so TanStack DB collections stay lazy', () => {
		const routerSrc = readSrc('router.tsx')
		expect(routerSrc).toContain("from './lib/db/offline-cache'")
		expect(routerSrc).not.toMatch(/from\s+['"]\.\/lib\/db['"]/)

		const loginSrc = readSrc('components/login-form.tsx')
		expect(loginSrc).toContain("from '@/lib/db/offline-cache'")
		expect(loginSrc).not.toMatch(/from\s+['"]@\/lib\/db['"]/)
	})

	it('lazy-loads VaultedToolOutputDialog on demand', () => {
		const viewerSrc = readSrc('components/tool-output-viewer.tsx')
		expect(viewerSrc).toContain("import('./tool-output-viewer-dialog')")
		expect(viewerSrc).not.toContain("from '@/components/ui/dialog'")
	})

	it('scopes hydrateOfflineQueries to query:<userId>: prefix without cloning cached chat threads', async () => {
		const backing = createMemoryOfflineStore()
		const now = 1_700_000_000_000
		await backing.set('meta:owner', 'user-1')
		await backing.set('query:user-1:["orgs"]', {
			schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
			savedAt: now,
			value: { queryKey: ['orgs'], data: [{ id: 'org-1', name: 'Acme', slug: 'acme' }] },
		})
		await backing.set('chat:user-1:agent-1', {
			schemaVersion: OFFLINE_CACHE_SCHEMA_VERSION,
			savedAt: now,
			value: { messages: [makeMessage('m1', 'huge thread')], times: { m1: now } },
		})

		const entriesSpy = vi.fn((prefix?: string) => backing.entries(prefix))
		const store: OfflineKeyValueStore = {
			get: (k) => backing.get(k),
			set: (k, v) => backing.set(k, v),
			delete: (k) => backing.delete(k),
			clear: () => backing.clear(),
			entries: <T>(prefix?: string) => entriesSpy(prefix) as Promise<Array<[string, T]>>,
		}

		const qc = new QueryClient()
		const hydrated = await hydrateOfflineQueries(qc, { userId: 'user-1', store, now: () => now })
		expect(hydrated).toBe(1)
		expect(entriesSpy).toHaveBeenCalledWith('query:user-1:')

		const onlyQueries = await backing.entries('query:user-1:')
		expect(onlyQueries.map(([k]) => k)).toEqual(['query:user-1:["orgs"]'])
	})

	it('caches verified owner in memory across repeated saveCachedChatThread writes and resets on clearOfflineCache', async () => {
		const backing = createMemoryOfflineStore()
		let ownerReads = 0
		const store: OfflineKeyValueStore = {
			get: (k) => {
				if (k === 'meta:owner') ownerReads += 1
				return backing.get(k)
			},
			set: (k, v) => backing.set(k, v),
			delete: (k) => backing.delete(k),
			clear: () => backing.clear(),
			entries: (prefix) => backing.entries(prefix),
		}

		for (let i = 1; i <= 5; i++) {
			await saveCachedChatThread(
				'user-1',
				`agent-${i}`,
				{ messages: [makeMessage(`m${i}`, 'hello')], times: { [`m${i}`]: i } },
				{ store, now: () => 1_700_000_000_000 + i },
			)
		}
		expect(ownerReads).toBe(1)

		await clearOfflineCache(store)
		await saveCachedChatThread(
			'user-1',
			'agent-1',
			{ messages: [makeMessage('m6', 'after clear')], times: { m6: 6 } },
			{ store, now: () => 1_700_000_000_100 },
		)
		expect(ownerReads).toBe(2)
	})
})
