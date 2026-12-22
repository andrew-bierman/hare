import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { BotIcon } from 'lucide-react'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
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

export function AgentsPage() {
	const { session } = useRouteContext({ from: '/_app/agents' })
	const orgId = session.session.activeOrganizationId ?? ''
	const { data, isPending, isError, error } = useQuery(agentsQuery(orgId))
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
				{isPending ? (
					<ItemGroup>
						{[0, 1, 2].map((i) => (
							<Skeleton key={i} className="h-16 w-full" />
						))}
					</ItemGroup>
				) : isError ? (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>Could not load agents</EmptyTitle>
							<EmptyDescription>{error.message}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : data.agents.length === 0 ? (
					<Empty className="border border-dashed">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<BotIcon />
							</EmptyMedia>
							<EmptyTitle>No agents yet</EmptyTitle>
							<EmptyDescription>
								{canCreate
									? 'Create an agent from a template to start chatting.'
									: 'An owner or admin of this organization can create one.'}
							</EmptyDescription>
						</EmptyHeader>
						{canCreate ? (
							<EmptyContent>
								<NewAgentDialog orgId={orgId} />
							</EmptyContent>
						) : null}
					</Empty>
				) : (
					<ItemGroup>
						{data.agents.map((agent) => (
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
									<ItemActions>
										<Badge variant={agent.status === 'active' ? 'secondary' : 'destructive'}>
											{agent.status === 'active' ? 'Active' : 'Suspended'}
										</Badge>
									</ItemActions>
								</Link>
							</Item>
						))}
					</ItemGroup>
				)}
			</div>
		</>
	)
}
