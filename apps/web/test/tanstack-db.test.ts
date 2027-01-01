import type { Activity } from '@hare/definition'
import { createCollection, createLiveQueryCollection, eq } from '@tanstack/react-db'
import { queryCollectionOptions } from '@tanstack/query-db-collection'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { type ActivityRunRow, type AgentRow, getHareDb, selectActivityRuns } from '../src/lib/db'

function makeQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				retry: false,
				staleTime: 60_000,
			},
		},
	})
}

const sampleAgent = (overrides: Partial<AgentRow> = {}): AgentRow => ({
	id: 'agent-1',
	name: 'Helper',
	templateId: 'assistant',
	status: 'active',
	createdAt: '2026-01-01T00:00:00.000Z',
	modelId: 'gpt-4o',
	timezone: 'UTC',
	...overrides,
})

const sampleActivity = (): Activity => ({
	timeZone: 'UTC',
	days: 7,
	live: [
		{
			id: 'run-live-1',
			agentId: 'agent-1',
			agentName: 'Helper',
			trigger: 'chat',
			status: 'running',
			model: 'gpt-4o',
			startedAt: 2_000,
			endedAt: null,
			durationMs: null,
			tokens: 120,
			toolCalls: 1,
			toolFailures: 0,
		},
	],
	recent: [
		// Intentional duplicate id with live to verify live-wins deduplication.
		{
			id: 'run-live-1',
			agentId: 'agent-1',
			agentName: 'Helper',
			trigger: 'chat',
			status: 'completed',
			model: 'gpt-4o',
			startedAt: 2_000,
			endedAt: 2_500,
			durationMs: 500,
			tokens: 120,
			toolCalls: 1,
			toolFailures: 0,
		},
		{
			id: 'run-recent-1',
			agentId: 'agent-2',
			agentName: 'Reviewer',
			trigger: 'webhook',
			status: 'completed',
			model: 'claude-sonnet',
			startedAt: 1_000,
			endedAt: 1_500,
			durationMs: 500,
			tokens: 250,
			toolCalls: 2,
			toolFailures: 0,
		},
	],
	totals: {
		runs: 1,
		completed: 1,
		failed: 0,
		stopped: 0,
		medianDurationMs: 500,
		inputTokens: 200,
		outputTokens: 170,
		toolCalls: 3,
		toolFailures: 0,
	},
	failures: [],
	topAgents: [],
	tools: [],
	triggers: [],
	daily: [],
})

describe('TanStack DB integration', () => {
	it('isolates collection registries per QueryClient for SSR safety', () => {
		const qcA = makeQueryClient()
		const qcB = makeQueryClient()

		const dbA1 = getHareDb(qcA)
		const dbA2 = getHareDb(qcA)
		const dbB = getHareDb(qcB)

		expect(dbA1).toBe(dbA2)
		expect(dbA1).not.toBe(dbB)
		expect(dbA1.agents('org-1')).toBe(dbA1.agents('org-1'))
		expect(dbA1.agents('org-1')).not.toBe(dbA1.agents('org-2'))
		expect(dbA1.agents('org-1')).not.toBe(dbB.agents('org-1'))
	})

	it('deduplicates activity runs with live taking precedence over recent', () => {
		const rows = selectActivityRuns(sampleActivity())
		expect(rows).toHaveLength(2)
		expect(rows[0]).toMatchObject({ id: 'run-live-1', bucket: 'live', status: 'running' })
		expect(rows[1]).toMatchObject({ id: 'run-recent-1', bucket: 'recent', status: 'completed' })
	})

	it('syncs collections from QueryClient cache and supports cross-collection live joins', async () => {
		const queryClient = makeQueryClient()
		let serverAgents: AgentRow[] = [
			sampleAgent({ id: 'agent-1', name: 'Helper Alpha', status: 'active' }),
			sampleAgent({ id: 'agent-2', name: 'Reviewer Beta', status: 'suspended' }),
		]

		const agentsCollection = createCollection(
			queryCollectionOptions({
				id: 'test-agents',
				queryKey: ['test', 'agents'] as const,
				queryFn: async () => ({ role: 'owner' as const, agents: serverAgents }),
				select: (data) => data.agents,
				queryClient,
				getKey: (item) => item.id,
			}),
		)

		const activityCollection = createCollection(
			queryCollectionOptions({
				id: 'test-activity',
				queryKey: ['test', 'activity'] as const,
				queryFn: async () => sampleActivity(),
				select: selectActivityRuns,
				queryClient,
				getKey: (item) => item.id,
			}),
		)

		const joinedLiveQuery = createLiveQueryCollection({
			query: (q) =>
				q
					.from({ run: activityCollection })
					.leftJoin({ agent: agentsCollection }, ({ run, agent }) => eq(run.agentId, agent.id))
					.select(({ run, agent }) => ({
						id: run.id,
						agentId: run.agentId,
						agentName: agent?.name ?? run.agentName,
						agentStatus: agent?.status ?? null,
						bucket: run.bucket,
					})),
		})

		await joinedLiveQuery.preload()

		const rows = joinedLiveQuery.toArray as Array<{
			id: string
			agentId: string
			agentName: string
			agentStatus: string | null
			bucket: ActivityRunRow['bucket']
		}>
		expect(rows).toHaveLength(2)
		const liveRow = rows.find((r) => r.id === 'run-live-1')
		const recentRow = rows.find((r) => r.id === 'run-recent-1')
		expect(liveRow).toMatchObject({
			agentName: 'Helper Alpha',
			agentStatus: 'active',
			bucket: 'live',
		})
		expect(recentRow).toMatchObject({
			agentName: 'Reviewer Beta',
			agentStatus: 'suspended',
			bucket: 'recent',
		})

		// Verify live reactivity when server data refreshes
		serverAgents = [
			sampleAgent({ id: 'agent-1', name: 'Helper Renamed', status: 'suspended' }),
			sampleAgent({ id: 'agent-2', name: 'Reviewer Beta', status: 'suspended' }),
		]
		await agentsCollection.utils.refetch({ throwOnError: true })

		const updatedRows = joinedLiveQuery.toArray as Array<{
			id: string
			agentName: string
			agentStatus: string | null
		}>
		const updatedLiveRow = updatedRows.find((r) => r.id === 'run-live-1')
		expect(updatedLiveRow).toMatchObject({
			agentName: 'Helper Renamed',
			agentStatus: 'suspended',
		})
	})

	it('applies optimistic insert/update/delete and rolls back automatically on error', async () => {
		const queryClient = makeQueryClient()
		let serverAgents: AgentRow[] = [sampleAgent({ id: 'agent-1', status: 'active' })]
		let shouldFailUpdate = false
		let shouldFailDelete = false

		const onUpdateSpy = vi.fn(async (id: string, status: AgentRow['status']) => {
			if (shouldFailUpdate) throw new Error('Server rejected pause')
			serverAgents = serverAgents.map((a) => (a.id === id ? { ...a, status } : a))
		})

		const onDeleteSpy = vi.fn(async (id: string) => {
			if (shouldFailDelete) throw new Error('Cannot remove owner')
			serverAgents = serverAgents.filter((a) => a.id !== id)
		})

		const agentsCollection = createCollection(
			queryCollectionOptions({
				id: 'test-optimistic-agents',
				queryKey: ['test', 'optimistic-agents'] as const,
				queryFn: async () => serverAgents,
				queryClient,
				getKey: (item) => item.id,
				onInsert: async ({ transaction, collection }) => {
					const created = transaction.mutations[0]?.modified
					if (created) serverAgents = [...serverAgents, created]
					await collection.utils.refetch({ throwOnError: true })
				},
				onUpdate: async ({ transaction, collection }) => {
					const next = transaction.mutations[0]?.modified
					if (next) await onUpdateSpy(next.id, next.status)
					await collection.utils.refetch({ throwOnError: true })
				},
				onDelete: async ({ transaction, collection }) => {
					const key = transaction.mutations[0]?.key
					if (key !== undefined) await onDeleteSpy(String(key))
					await collection.utils.refetch({ throwOnError: true })
				},
			}),
		)

		await agentsCollection.preload()
		expect(agentsCollection.get('agent-1')?.status).toBe('active')

		// 1. Optimistic insert
		const insertTx = agentsCollection.insert(sampleAgent({ id: 'agent-2', name: 'Second' }))
		expect(agentsCollection.get('agent-2')?.name).toBe('Second')
		await insertTx.when('settled')
		expect(agentsCollection.get('agent-2')?.name).toBe('Second')

		// 2. Optimistic update (succeeds)
		const updateTx = agentsCollection.update('agent-1', (draft) => {
			draft.status = 'suspended'
		})
		expect(agentsCollection.get('agent-1')?.status).toBe('suspended')
		await updateTx.when('settled')
		expect(agentsCollection.get('agent-1')?.status).toBe('suspended')

		// 3. Optimistic update (fails -> rolls back)
		shouldFailUpdate = true
		const failedUpdateTx = agentsCollection.update('agent-1', (draft) => {
			draft.status = 'active'
		})
		expect(agentsCollection.get('agent-1')?.status).toBe('active')
		await expect(failedUpdateTx.when('settled')).rejects.toThrow('Server rejected pause')
		expect(agentsCollection.get('agent-1')?.status).toBe('suspended')

		// 4. Optimistic delete (fails -> rolls back)
		shouldFailDelete = true
		const failedDeleteTx = agentsCollection.delete('agent-2')
		expect(agentsCollection.has('agent-2')).toBe(false)
		await expect(failedDeleteTx.when('settled')).rejects.toThrow('Cannot remove owner')
		expect(agentsCollection.has('agent-2')).toBe(true)

		// 5. Optimistic delete (succeeds)
		shouldFailDelete = false
		const deleteTx = agentsCollection.delete('agent-2')
		expect(agentsCollection.has('agent-2')).toBe(false)
		await deleteTx.when('settled')
		expect(agentsCollection.has('agent-2')).toBe(false)
	})

	it('updates agents collection status for pause/resume and syncs the agents query cache', async () => {
		const queryClient = makeQueryClient()
		const orgId = 'org-pause'
		let serverStatus: AgentRow['status'] = 'active'

		queryClient.setQueryData(['agents', orgId], {
			role: 'owner' as const,
			agents: [sampleAgent({ id: 'agent-sleeper', name: 'Sleeper', status: 'active' })],
		})

		const agentsCollection = createCollection(
			queryCollectionOptions({
				id: `test-pause:${orgId}`,
				queryKey: ['agents', orgId] as const,
				queryFn: async () => ({
					role: 'owner' as const,
					agents: [sampleAgent({ id: 'agent-sleeper', name: 'Sleeper', status: serverStatus })],
				}),
				select: (data) => data.agents,
				queryClient,
				getKey: (item) => item.id,
				onUpdate: async ({ transaction, collection }) => {
					const next = transaction.mutations[0]?.modified
					if (next) serverStatus = next.status
					await collection.utils.refetch({ throwOnError: true })
				},
			}),
		)

		const liveAgents = createLiveQueryCollection({
			query: (q) => q.from({ agent: agentsCollection }),
		})
		await liveAgents.preload()

		expect(agentsCollection.has('agent-sleeper')).toBe(true)
		expect(liveAgents.get('agent-sleeper')?.status).toBe('active')

		const pauseTx = agentsCollection.update('agent-sleeper', { optimistic: true }, (draft) => {
			draft.status = 'suspended'
		})
		expect(liveAgents.get('agent-sleeper')?.status).toBe('suspended')
		await pauseTx.when('settled')
		expect(liveAgents.get('agent-sleeper')?.status).toBe('suspended')
		expect(
			queryClient.getQueryData<{ agents: AgentRow[] }>(['agents', orgId])?.agents[0]?.status,
		).toBe('suspended')

		// Resuming with optimistic: false waits for server persistence before flipping to active
		const resumeTx = agentsCollection.update('agent-sleeper', { optimistic: false }, (draft) => {
			draft.status = 'active'
		})
		expect(liveAgents.get('agent-sleeper')?.status).toBe('suspended')
		await resumeTx.when('settled')
		expect(liveAgents.get('agent-sleeper')?.status).toBe('active')
	})
})
