import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { BotIcon, SearchIcon, XIcon } from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { LoadError } from '@/components/load-error'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { NoAgentsEmpty } from '@/components/no-agents-empty'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import {
	type AgentDirectoryRow,
	type AgentDirectorySort,
	type AgentDirectoryStatusFilter,
	collectAgentTemplates,
	filterAndSortAgents,
	summarizeAgentDirectory,
} from '@/lib/agents-directory'
import { useAgentsLive } from '@/lib/db'

const AgentDirectoryItem = memo(function AgentDirectoryItem({
	agent,
	templateTitle,
	modelLabel,
	onPrefetchAgent,
}: {
	agent: AgentDirectoryRow
	templateTitle: string
	modelLabel: string
	onPrefetchAgent: (agentId: string) => void
}) {
	return (
		<Item variant="outline" asChild>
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
						{templateTitle} · {modelLabel}
					</ItemDescription>
				</ItemContent>
				{agent.status === 'active' ? null : (
					<ItemActions>
						<Badge variant="secondary">Paused</Badge>
					</ItemActions>
				)}
			</Link>
		</Item>
	)
})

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
	agents: readonly AgentDirectoryRow[]
	orgId: string
	canCreate: boolean
	templateTitle: (id: string) => string
	modelLabel: (id: string | null) => string
	onPrefetchAgent: (agentId: string) => void
}) {
	const [search, setSearch] = useState('')
	const [statusFilter, setStatusFilter] = useState<AgentDirectoryStatusFilter>('all')
	const [templateFilter, setTemplateFilter] = useState('all')
	const [sort, setSort] = useState<AgentDirectorySort>('default')

	const counts = useMemo(() => summarizeAgentDirectory(agents), [agents])
	const templates = useMemo(
		() => collectAgentTemplates(agents, templateTitle),
		[agents, templateTitle],
	)
	const filteredAgents = useMemo(
		() =>
			filterAndSortAgents(agents, {
				search,
				status: statusFilter,
				templateId: templateFilter,
				sort,
				templateTitle,
				modelLabel,
			}),
		[agents, search, statusFilter, templateFilter, sort, templateTitle, modelLabel],
	)
	const hasActiveFilters =
		search.trim() !== '' || statusFilter !== 'all' || templateFilter !== 'all'

	const clearFilters = () => {
		setSearch('')
		setStatusFilter('all')
		setTemplateFilter('all')
	}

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
				<div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
					<div className="flex flex-wrap items-center gap-2">
						<div className="relative w-full min-w-0 sm:w-auto sm:min-w-52 sm:max-w-xs sm:flex-1">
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
						{templates.length > 1 && (
							<Select value={templateFilter} onValueChange={setTemplateFilter}>
								<SelectTrigger className="w-40" aria-label="Filter by template">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="all">All templates</SelectItem>
									{templates.map((tpl) => (
										<SelectItem key={tpl.id} value={tpl.id}>
											{tpl.title} ({tpl.count})
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
						<Select value={sort} onValueChange={(next) => setSort(next as AgentDirectorySort)}>
							<SelectTrigger className="w-36" aria-label="Sort agents">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="default">Default order</SelectItem>
								<SelectItem value="name">Name (A–Z)</SelectItem>
								<SelectItem value="status">Active first</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div
						className="flex flex-wrap items-center gap-1.5"
						role="group"
						aria-label="Filter by status"
					>
						{(
							[
								['all', `All (${counts.all})`],
								['active', `Active (${counts.active})`],
								['paused', `Paused (${counts.paused})`],
							] as const
						).map(([status, label]) => (
							<Button
								key={status}
								type="button"
								size="sm"
								variant={statusFilter === status ? 'default' : 'outline'}
								aria-pressed={statusFilter === status}
								onClick={() => setStatusFilter(status)}
							>
								{label}
							</Button>
						))}
						{hasActiveFilters && (
							<Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
								<XIcon className="mr-1 size-3.5" />
								Clear
							</Button>
						)}
					</div>
				</div>
			)}
			{filteredAgents.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-4 py-5 text-muted-foreground text-sm">
					<span>No agents match this filter.</span>
					{hasActiveFilters && (
						<Button type="button" size="sm" variant="outline" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</div>
			) : (
				<ItemGroup>
					{filteredAgents.map((agent) => (
						<AgentDirectoryItem
							key={agent.id}
							agent={agent}
							templateTitle={templateTitle(agent.templateId)}
							modelLabel={modelLabel(agent.modelId)}
							onPrefetchAgent={onPrefetchAgent}
						/>
					))}
				</ItemGroup>
			)}
		</div>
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
					onPrefetchAgent={prefetchAgent}
				/>
			</div>
		</>
	)
}
