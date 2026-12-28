import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { BotIcon } from 'lucide-react'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { LoadError } from '@/components/load-error'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { NoAgentsEmpty } from '@/components/no-agents-empty'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { useAgentsLive } from '@/lib/db'

interface AgentRow {
	id: string
	name: string
	templateId: string
	modelId: string | null
	status: string
}

function AgentsListBody({
	isPending,
	isError,
	list,
	agents,
	orgId,
	canCreate,
	templateTitle,
	modelLabel,
}: {
	isPending: boolean
	isError: boolean
	list: ReturnType<
		typeof useQuery<Awaited<ReturnType<NonNullable<ReturnType<typeof agentsQuery>['queryFn']>>>>
	>
	agents: readonly AgentRow[]
	orgId: string
	canCreate: boolean
	templateTitle: (id: string) => string
	modelLabel: (id: string | null) => string
}) {
	if (isPending) {
		return (
			<ItemGroup>
				<Skeleton className="h-16 w-full" />
				<Skeleton className="h-16 w-full" />
				<Skeleton className="h-16 w-full" />
			</ItemGroup>
		)
	}
	if (isError) {
		return <LoadError title="Could not load agents" query={list} />
	}
	if (agents.length === 0) {
		return <NoAgentsEmpty orgId={orgId} canCreate={canCreate} />
	}
	return (
		<ItemGroup>
			{agents.map((agent) => (
				<Item key={agent.id} variant="outline" asChild>
					<Link to="/chat/$agentId" params={{ agentId: agent.id }}>
						<ItemMedia variant="icon">
							<BotIcon />
						</ItemMedia>
						<ItemContent>
							<ItemTitle>{agent.name}</ItemTitle>
							<ItemDescription>
								{templateTitle(agent.templateId)} · {modelLabel(agent.modelId)}
							</ItemDescription>
						</ItemContent>
						{agent.status === 'active' ? null : (
							<ItemActions>
								<Badge variant="secondary">Paused</Badge>
							</ItemActions>
						)}
					</Link>
				</Item>
			))}
		</ItemGroup>
	)
}

export function AgentsPage() {
	const { session } = useRouteContext({ from: '/_app/agents' })
	const orgId = session.session.activeOrganizationId ?? ''
	const list = useQuery(agentsQuery(orgId))
	const { data, isPending, isError } = list
	const liveAgents = useAgentsLive(orgId)
	const agents = liveAgents.data ?? data?.agents ?? []
	const { data: options } = useQuery(newAgentOptionsQuery(orgId))
	const canCreate = data ? AGENT_ADMIN_ROLES.includes(data.role) : false
	const templateTitle = (id: string) => options?.templates.find((t) => t.id === id)?.title ?? id
	const modelLabel = (id: string | null) =>
		(id && options?.models.find((m) => m.id === id)?.label) ?? id ?? 'No model'

	return (
		<>
			<SiteHeader title="Agents">
				{canCreate ? (
					<>
						<ImportAgentDialog orgId={orgId} />
						<NewAgentDialog orgId={orgId} />
					</>
				) : null}
			</SiteHeader>
			<div className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
				<AgentsListBody
					isPending={isPending}
					isError={isError}
					list={list}
					agents={agents}
					orgId={orgId}
					canCreate={canCreate}
					templateTitle={templateTitle}
					modelLabel={modelLabel}
				/>
			</div>
		</>
	)
}
