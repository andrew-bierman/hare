import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/components/agents-page'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'

export const Route = createFileRoute('/_app/agents')({
	head: () => ({ meta: [{ title: 'Agents · Hare' }] }),
	loader: ({ context }) => {
		const orgId = context.session.session.activeOrganizationId
		if (!orgId) return null
		// A failed prefetch does not throw: the page itself says so and offers Try again.
		return Promise.all([
			context.queryClient.prefetchQuery(agentsQuery(orgId)),
			context.queryClient.prefetchQuery(newAgentOptionsQuery(orgId)),
		])
	},
	component: AgentsPage,
})
