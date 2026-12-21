import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/components/agents-page'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'

export const Route = createFileRoute('/_app/agents')({
	loader: ({ context }) =>
		Promise.all([
			context.queryClient.ensureQueryData(agentsQuery),
			context.queryClient.ensureQueryData(newAgentOptionsQuery),
		]),
	component: AgentsPage,
})
