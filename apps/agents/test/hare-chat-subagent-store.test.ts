import { describe, expect, it } from 'vitest'
import { HareSubAgentStore, type SqlExec } from '../src/hare-chat-subagent-helpers'

function createFakeSubAgentStore() {
	let subAgent: {
		subAgentId: string
		parentAgentId: string
		userId: string
		orgId: string
	} | null = null
	let inlineConfig: string | null = null
	let scopeJson: string | null = null
	let identityReadQueries = 0

	const sql: SqlExec = ((strings: TemplateStringsArray, ...values: unknown[]) => {
		const query = strings.join('?')
		if (query.includes('CREATE TABLE')) return []
		if (query.includes('INSERT OR REPLACE INTO hare_sub_agent_inline')) {
			inlineConfig = values[0] as string
			return []
		}
		if (query.includes('INSERT OR REPLACE INTO hare_sub_agent_scope')) {
			scopeJson = values[0] as string
			return []
		}
		if (query.includes('INSERT OR REPLACE INTO hare_sub_agent')) {
			const [subAgentId, parentAgentId, userId, orgId] = values as [string, string, string, string]
			subAgent = { subAgentId, parentAgentId, userId, orgId }
			return []
		}
		if (query.includes('FROM hare_sub_agent')) {
			identityReadQueries += 1
			return subAgent ? [{ ...subAgent, configJson: inlineConfig, scopeJson }] : []
		}
		return []
	}) as SqlExec

	return { store: new HareSubAgentStore(sql), sql, identityReadQueries: () => identityReadQueries }
}

describe('HareSubAgentStore', () => {
	it('persists sub-agent identity with inline worker config', () => {
		const { store, sql, identityReadQueries } = createFakeSubAgentStore()
		expect(store.readIdentity(false)).toBeUndefined()
		expect(store.readIdentity(true)).toBeUndefined()

		store.saveIdentity({
			__hareSubAgent: true,
			task: 'inspect',
			subAgentId: 'sub-1',
			parentAgentId: 'parent-1',
			userId: 'u1',
			orgId: 'o1',
			scope: { depth: 1, maxDepth: 2, spawnAllowance: 3 },
			inlineWorker: { name: 'helper', instructions: 'Be concise', toolsAllowlist: ['webSearch'] },
		})

		expect(store.readIdentity(true)).toMatchObject({
			subAgentId: 'sub-1',
			parentAgentId: 'parent-1',
			inlineWorker: { name: 'helper' },
		})

		// Cold read loads identity + inline worker config in one LEFT JOIN query.
		const cold = new HareSubAgentStore(sql)
		const beforeCold = identityReadQueries()
		expect(cold.readIdentity(true)).toMatchObject({
			subAgentId: 'sub-1',
			parentAgentId: 'parent-1',
			inlineWorker: { name: 'helper' },
			scope: { depth: 1, maxDepth: 2, spawnAllowance: 3 },
		})
		expect(identityReadQueries() - beforeCold).toBe(1)
	})
})
