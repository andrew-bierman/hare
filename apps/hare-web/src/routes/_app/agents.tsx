import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/components/agents-page'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'

export const Route = createFileRoute('/_app/agents')({
	loader: ({ context }) => {
		const orgId = context.session.session.activeOrganizationId
		if (!orgId) return null
		return Promise.all([
			context.queryClient.ensureQueryData(agentsQuery(orgId)),
			context.queryClient.ensureQueryData(newAgentOptionsQuery(orgId)),
		])
	},
	component: AgentsPage,
})
