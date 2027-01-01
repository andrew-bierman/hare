// One agent of the organization, listed or archived, and whether this member may manage it.
import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { agentsQuery, archivedAgentsQuery } from './agent-queries'
import { useAgentsLive } from './db'

export function useAgent(orgId: string, agentId: string) {
	const list = useQuery(agentsQuery(orgId))
	const live = useAgentsLive(orgId)
	const listed = (live.data ?? list.data?.agents)?.find(({ id }) => id === agentId)
	// The archived list is only read for an agent the main list does not have.
	const archive = useQuery({
		...archivedAgentsQuery(orgId),
		enabled: Boolean(orgId) && Boolean(list.data) && !listed,
	})
	const archivedAgent = listed ? undefined : archive.data?.agents.find(({ id }) => id === agentId)
	return {
		agent: listed ?? archivedAgent,
		archived: Boolean(archivedAgent),
		canManage: list.data ? AGENT_ADMIN_ROLES.includes(list.data.role) : false,
		/** The first answer is still on its way; false once any request has settled. */
		checking:
			(list.isLoading && list.failureCount === 0 && list.errorUpdateCount === 0) ||
			(!listed && archive.isLoading && archive.failureCount === 0),
	}
}
