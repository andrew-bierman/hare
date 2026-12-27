// Per-QueryClient TanStack DB collection registry for SSR-safe reactive state and optimistic mutations.
import type { CreateAgentInput } from '@hare/core/schemas'
import { isRunActive } from '@hare/definition'
import type { Activity } from '@hare/definition'
import { createCollection } from '@tanstack/react-db'
import { queryCollectionOptions } from '@tanstack/query-db-collection'
import type {
	QueryClient,
	QueryFunction,
	QueryFunctionContext,
	QueryKey,
	skipToken,
} from '@tanstack/react-query'
import { type ActivityRange, activityQuery } from '../activity'
import { agentsQuery, createAgentRequest } from '../agent-queries'
import { apiClient, unwrap } from '../api-client'
import { authClient } from '../auth-client'
import { membersQuery, removeMemberRequest, setMemberRoleRequest } from '../member-queries'
import { type AgentRef, cancelWorkflowRun, workflowRunsQuery } from '../workflow-runs'
import type { ActivityRunRow, AgentRow, MemberRow, OrgRow, WorkflowRunRow } from './types'

/** Projects `{ live, recent }` from `/activity` into one deduplicated row array (live wins on overlap). */
export function selectActivityRuns(data: Activity): ActivityRunRow[] {
	const seen = new Set<string>()
	const rows: ActivityRunRow[] = []
	for (const run of data.live) {
		if (seen.has(run.id)) continue
		seen.add(run.id)
		rows.push({ ...run, bucket: 'live' })
	}
	for (const run of data.recent) {
		if (seen.has(run.id)) continue
		seen.add(run.id)
		rows.push({ ...run, bucket: 'recent' })
	}
	return rows
}

/** Pending input carried on an optimistic agent insert before the server assigns its real ID. */
export type OptimisticAgentRow = AgentRow & {
	_createInput?: CreateAgentInput
}

function requireQueryFn<TData, TKey extends QueryKey>(
	fn: QueryFunction<TData, TKey> | typeof skipToken | undefined,
): (context: QueryFunctionContext<TKey>) => Promise<TData> {
	if (typeof fn !== 'function') throw new Error('Expected queryFn function')
	return (context) => Promise.resolve(fn(context))
}

function createAgentsCollection(queryClient: QueryClient, orgId: string) {
	const base = agentsQuery(orgId)
	return createCollection(
		queryCollectionOptions({
			id: `agents:${orgId}`,
			queryKey: base.queryKey,
			queryFn: requireQueryFn(base.queryFn),
			queryClient,
			enabled: Boolean(orgId),
			select: (data): OptimisticAgentRow[] => data.agents,
			getKey: (item) => item.id,
			onInsert: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				const row = mutation.modified
				const input: CreateAgentInput = row._createInput ?? {
					name: row.name,
					templateId: row.templateId,
					modelId: row.modelId ?? '',
					timezone: row.timezone,
				}
				await createAgentRequest(orgId, input)
				await collection.utils.refetch({ throwOnError: true })
			},
			onUpdate: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				const next = mutation.modified
				const prev = mutation.original
				if (next.status !== prev.status) {
					const paused = next.status === 'suspended'
					unwrap(
						await (
							await apiClient()
						).v1
							.orgs({ orgId })
							.agents({ agentId: next.id })
							.paused.put({ paused }),
					)
				}
				await collection.utils.refetch({ throwOnError: true })
			},
		}),
	)
}

function createOrgsCollection(queryClient: QueryClient) {
	return createCollection(
		queryCollectionOptions({
			id: 'orgs',
			queryKey: ['orgs'] as const,
			queryFn: async (): Promise<OrgRow[]> => {
				const res = await authClient.organization.list()
				if (res.error) throw new Error(res.error.message || 'Could not load organizations.')
				return (res.data ?? []).map((org) => ({
					id: org.id,
					name: org.name,
					slug: org.slug,
				}))
			},
			queryClient,
			getKey: (item) => item.id,
			onInsert: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				const { name, slug } = mutation.modified
				const res = await authClient.organization.create({ name, slug })
				if (res.error) throw new Error(res.error.message || 'Could not create the organization.')
				await collection.utils.refetch({ throwOnError: true })
			},
		}),
	)
}

function createActivityRunsCollection(
	queryClient: QueryClient,
	orgId: string,
	days: ActivityRange,
) {
	const base = activityQuery(orgId, days)
	return createCollection(
		queryCollectionOptions({
			id: `activity:${orgId}:${days}`,
			queryKey: base.queryKey,
			queryFn: requireQueryFn(base.queryFn),
			queryClient,
			enabled: Boolean(orgId),
			refetchInterval: (query) => (query.state.data?.live.length ? 5_000 : 30_000),
			select: selectActivityRuns,
			getKey: (item) => item.id,
		}),
	)
}

function createMembersCollection(queryClient: QueryClient, orgId: string) {
	const base = membersQuery(orgId)
	return createCollection(
		queryCollectionOptions({
			id: `members:${orgId}`,
			queryKey: base.queryKey,
			queryFn: requireQueryFn(base.queryFn),
			queryClient,
			enabled: Boolean(orgId),
			select: (data): MemberRow[] =>
				data.members.map((m: MemberRow) => ({
					id: m.id,
					userId: m.userId,
					role: m.role,
					name: m.name,
					email: m.email,
					image: m.image,
				})),
			getKey: (item) => item.id,
			onUpdate: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				const next = mutation.modified
				await setMemberRoleRequest({
					organizationId: orgId,
					memberId: next.id,
					role: next.role,
				})
				await collection.utils.refetch({ throwOnError: true })
			},
			onDelete: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				await removeMemberRequest({
					organizationId: orgId,
					memberId: String(mutation.key),
				})
				await collection.utils.refetch({ throwOnError: true })
			},
		}),
	)
}

function createWorkflowRunsCollection(queryClient: QueryClient, ref: AgentRef) {
	const base = workflowRunsQuery(ref)
	return createCollection(
		queryCollectionOptions({
			id: `workflow-runs:${ref.orgId}:${ref.agentId}`,
			queryKey: base.queryKey,
			queryFn: requireQueryFn(base.queryFn),
			queryClient,
			enabled: Boolean(ref.orgId && ref.agentId),
			refetchInterval: (query) =>
				query.state.data?.runs.some((run: WorkflowRunRow) => isRunActive(run.status))
					? 2_000
					: false,
			select: (data): WorkflowRunRow[] => data.runs,
			getKey: (item) => item.runId,
			onUpdate: async ({ transaction, collection }) => {
				const mutation = transaction.mutations[0]
				if (!mutation) return
				const next = mutation.modified
				if (next.status === 'cancelled') {
					await cancelWorkflowRun({ ...ref, runId: next.runId })
				}
				await collection.utils.refetch({ throwOnError: true })
			},
		}),
	)
}

export type AgentsCollection = ReturnType<typeof createAgentsCollection>
export type OrgsCollection = ReturnType<typeof createOrgsCollection>
export type ActivityRunsCollection = ReturnType<typeof createActivityRunsCollection>
export type MembersCollection = ReturnType<typeof createMembersCollection>
export type WorkflowRunsCollection = ReturnType<typeof createWorkflowRunsCollection>

export interface HareDb {
	agents: (orgId: string) => AgentsCollection
	orgs: () => OrgsCollection
	activityRuns: (orgId: string, days: ActivityRange) => ActivityRunsCollection
	members: (orgId: string) => MembersCollection
	workflowRuns: (ref: AgentRef) => WorkflowRunCollectionEntry
}

type WorkflowRunCollectionEntry = WorkflowRunsCollection

const registryByQueryClient = new WeakMap<QueryClient, HareDb>()

function getOrCreate<K extends string, V>(map: Map<K, V>, key: K, create: () => V): V {
	const existing = map.get(key)
	if (existing) return existing
	const created = create()
	map.set(key, created)
	return created
}

/**
 * Returns the TanStack DB collection registry bound to `queryClient`.
 * Keyed per `QueryClient` so SSR requests stay isolated and browser navigations share one reactive store.
 */
export function getHareDb(queryClient: QueryClient): HareDb {
	const existing = registryByQueryClient.get(queryClient)
	if (existing) return existing

	const agentsMap = new Map<string, AgentsCollection>()
	const activityMap = new Map<string, ActivityRunsCollection>()
	const membersMap = new Map<string, MembersCollection>()
	const workflowRunsMap = new Map<string, WorkflowRunsCollection>()
	let orgsCollection: OrgsCollection | null = null

	const db: HareDb = {
		agents: (orgId) =>
			getOrCreate(agentsMap, orgId, () => createAgentsCollection(queryClient, orgId)),
		orgs: () => {
			orgsCollection ??= createOrgsCollection(queryClient)
			return orgsCollection
		},
		activityRuns: (orgId, days) =>
			getOrCreate(activityMap, `${orgId}:${days}`, () =>
				createActivityRunsCollection(queryClient, orgId, days),
			),
		members: (orgId) =>
			getOrCreate(membersMap, orgId, () => createMembersCollection(queryClient, orgId)),
		workflowRuns: (ref) =>
			getOrCreate(workflowRunsMap, `${ref.orgId}:${ref.agentId}`, () =>
				createWorkflowRunsCollection(queryClient, ref),
			),
	}

	registryByQueryClient.set(queryClient, db)
	return db
}
