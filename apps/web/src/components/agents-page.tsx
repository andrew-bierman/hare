import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { BotIcon, FileUpIcon, MoreHorizontalIcon, SearchIcon } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { LoadError } from '@/components/load-error'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { NoAgentsEmpty } from '@/components/no-agents-empty'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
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
import { agentDefinitionQuery } from '@/lib/agent-settings'
import { useAgentsLive } from '@/lib/db'

interface AgentRow {
	id: string
	name: string
	templateId: string
	modelId: string | null
	status: string
}

type AgentStatusFilter = 'all' | 'active' | 'paused'

function AgentsListBody({
	isPending,
	isError,
	list,
	agents,
	orgId,
	canCreate,
	templateTitle,
	modelLabel,
	onPrefetchAgent,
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
	onPrefetchAgent: (agentId: string) => void
}) {
	const [search, setSearch] = useState('')
	const [statusFilter, setStatusFilter] = useState<AgentStatusFilter>('all')

	const filteredAgents = useMemo(() => {
		const q = search.trim().toLowerCase()
		return agents.filter((agent) => {
			if (statusFilter === 'active' && agent.status !== 'active') return false
			if (statusFilter === 'paused' && agent.status === 'active') return false
			if (!q) return true
			return (
				agent.name.toLowerCase().includes(q) ||
				templateTitle(agent.templateId).toLowerCase().includes(q) ||
				modelLabel(agent.modelId).toLowerCase().includes(q)
			)
		})
	}, [agents, search, statusFilter, templateTitle, modelLabel])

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
		<div className="flex flex-col gap-3">
			{agents.length > 1 && (
				<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
					<div className="relative max-w-xs flex-1">
						<SearchIcon
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							placeholder="Filter agents by name, template, or model…"
							aria-label="Filter agents"
							className="pl-8"
						/>
					</div>
					<div className="flex items-center gap-1.5" role="group" aria-label="Filter by status">
						{(['all', 'active', 'paused'] as const).map((status) => (
							<Button
								key={status}
								type="button"
								size="sm"
								variant={statusFilter === status ? 'default' : 'outline'}
								aria-pressed={statusFilter === status}
								onClick={() => setStatusFilter(status)}
							>
								{status === 'all' ? 'All' : status === 'active' ? 'Active' : 'Paused'}
							</Button>
						))}
					</div>
				</div>
			)}
			{filteredAgents.length === 0 ? (
				<p className="text-muted-foreground text-sm">No agents match this filter.</p>
			) : (
				<ItemGroup>
					{filteredAgents.map((agent) => (
						<Item key={agent.id} variant="outline" asChild>
							<Link
								to="/chat/$agentId"
								params={{ agentId: agent.id }}
								onMouseEnter={() => onPrefetchAgent(agent.id)}
								onFocus={() => onPrefetchAgent(agent.id)}
							>
								<ItemMedia variant="icon">
									<BotIcon />
								</ItemMedia>
								<ItemContent>
									<ItemTitle title={agent.name}>{agent.name}</ItemTitle>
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
			)}
		</div>
	)
}

/** The page's less common actions; New agent is the one in view. */
function AgentsMenu({ orgId }: { orgId: string }) {
	const [importing, setImporting] = useState(false)
	return (
		<>
			<DropdownMenu modal={false}>
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon-sm" aria-label="More actions">
						<MoreHorizontalIcon />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onSelect={() => setImporting(true)}>
						<FileUpIcon />
						Import agent
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<ImportAgentDialog orgId={orgId} open={importing} onOpenChange={setImporting} hideTrigger />
		</>
	)
}

export function AgentsPage() {
	const queryClient = useQueryClient()
	const { session } = useRouteContext({ from: '/_app/agents' })
	const orgId = session.session.activeOrganizationId ?? ''
	const list = useQuery(agentsQuery(orgId))
	const { data, isPending, isError } = list
	const liveAgents = useAgentsLive(orgId)
	const agents = useMemo(
		() => liveAgents.data ?? data?.agents ?? [],
		[liveAgents.data, data?.agents],
	)
	const { data: options } = useQuery(newAgentOptionsQuery(orgId))
	const canCreate = data ? AGENT_ADMIN_ROLES.includes(data.role) : false

	const templateMap = useMemo(
		() => new Map(options?.templates.map((t) => [t.id, t.title])),
		[options?.templates],
	)
	const modelMap = useMemo(
		() => new Map(options?.models.map((m) => [m.id, m.label])),
		[options?.models],
	)
	const templateTitle = useCallback((id: string) => templateMap.get(id) ?? id, [templateMap])
	const modelLabel = useCallback(
		(id: string | null) => (id && modelMap.get(id)) ?? id ?? 'No model',
		[modelMap],
	)
	const prefetchAgent = useCallback(
		(agentId: string) => {
			if (!orgId) return
			void queryClient.prefetchQuery(agentDefinitionQuery(orgId, agentId))
		},
		[queryClient, orgId],
	)

	return (
		<>
			<SiteHeader title="Agents">
				{canCreate ? (
					<>
						<AgentsMenu orgId={orgId} />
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
					onPrefetchAgent={prefetchAgent}
				/>
			</div>
		</>
	)
}
