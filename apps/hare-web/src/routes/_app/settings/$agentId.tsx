import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { MessageSquareIcon } from 'lucide-react'
import { AgentSettingsForm } from '@/components/agent-settings'
import { ExportAgentButton, ImportAgentDialog } from '@/components/agent-export-import'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { agentSettingsQuery } from '@/lib/agent-settings'

// Not under /agents/: hare-web passes that prefix to hare-agents (src/server.ts).
export const Route = createFileRoute('/_app/settings/$agentId')({
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData(
			agentSettingsQuery(context.session.session.activeOrganizationId ?? '', params.agentId),
		),
	component: AgentSettingsPage,
})

function AgentSettingsPage() {
	const { agentId } = Route.useParams()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const { data } = useQuery(agentSettingsQuery(orgId, agentId))
	return (
		<>
			<SiteHeader title={data ? `${data.agent.name} settings` : 'Settings'}>
				{orgId ? <ExportAgentButton orgId={orgId} agentId={agentId} /> : null}
				{orgId ? <ImportAgentDialog orgId={orgId} /> : null}
				<Button variant="outline" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
			</SiteHeader>
			<div className="mx-auto w-full max-w-3xl p-4 lg:p-6">
				{data ? (
					<AgentSettingsForm
						key={data.agent.versionNumber}
						settings={data}
						userId={session.user.id}
					/>
				) : (
					<Skeleton className="h-96 w-full" />
				)}
			</div>
		</>
	)
}
