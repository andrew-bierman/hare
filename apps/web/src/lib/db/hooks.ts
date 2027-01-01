// React hooks for Hare's TanStack DB collections and cross-collection live queries.
import { eq, useLiveQuery } from '@tanstack/react-db'
import { useQueryClient } from '@tanstack/react-query'
import type { ActivityRange } from '../activity'
import type { AgentRef } from '../workflow-runs'
import { getHareDb, type HareDb } from './collections'

/** Returns the TanStack DB collection registry for the active `QueryClient`. */
export function useHareDb(): HareDb {
	const queryClient = useQueryClient()
	return getHareDb(queryClient)
}

/** Reactive list of agents in `orgId`, backed by the `['agents', orgId]` query cache. */
export function useAgentsLive(orgId: string) {
	const db = useHareDb()
	const agents = db.agents(orgId)
	const live = useLiveQuery((q) => {
		if (!orgId) return undefined
		return q.from({ agent: agents }).orderBy(({ agent }) => agent.createdAt, 'desc')
	})
	// On the server (and during hydration) the collection has not synced yet; return no
	// snapshot data so callers fall back to the loader's newest-first query cache instead
	// of rendering `[]`.
	if (!live.isReady) return { ...live, data: undefined }
	return live
}

/** Reactive list of organizations for the current user. */
export function useOrgsLive() {
	const db = useHareDb()
	const orgs = db.orgs()
	return useLiveQuery((q) => q.from({ org: orgs }))
}

/** Reactive list of members in `orgId`. */
export function useMembersLive(orgId: string) {
	const db = useHareDb()
	const members = db.members(orgId)
	return useLiveQuery((q) => {
		if (!orgId) return undefined
		return q.from({ member: members })
	})
}

/**
 * Cross-collection live query joining `activityRuns(orgId, days)` with `agents(orgId)`
 * so each run carries its agent's current live status and model without extra requests.
 */
export function useActivityRunsWithAgents(orgId: string, days: ActivityRange) {
	const db = useHareDb()
	const runs = db.activityRuns(orgId, days)
	const agents = db.agents(orgId)
	return useLiveQuery((q) => {
		if (!orgId) return undefined
		return q
			.from({ run: runs })
			.leftJoin({ agent: agents }, ({ run, agent }) => eq(run.agentId, agent.id))
			.select(({ run, agent }) => ({
				id: run.id,
				agentId: run.agentId,
				agentName: agent?.name ?? run.agentName,
				agentStatus: agent?.status ?? null,
				trigger: run.trigger,
				status: run.status,
				model: run.model,
				startedAt: run.startedAt,
				endedAt: run.endedAt,
				durationMs: run.durationMs,
				tokens: run.tokens,
				toolCalls: run.toolCalls,
				toolFailures: run.toolFailures,
				bucket: run.bucket,
			}))
	})
}

/** Reactive list of workflow runs for `ref`. */
export function useWorkflowRunsLive(ref: AgentRef) {
	const db = useHareDb()
	const runs = db.workflowRuns(ref)
	return useLiveQuery((q) => {
		if (!ref.orgId || !ref.agentId) return undefined
		return q.from({ run: runs })
	})
}
