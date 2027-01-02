import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import {
	ArchiveRestoreIcon,
	BotIcon,
	FileUpIcon,
	MoreHorizontalIcon,
	SearchIcon,
} from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { AgentMenu } from '@/components/agent-lifecycle'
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
import { useSetAgentArchived } from '@/lib/agent-archive'
import { agentsQuery, archivedAgentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import { useAgentsLive } from '@/lib/db'

interface AgentRow {
	id: string
	name: string
	templateId: string
	modelId: string | null
	status: string
}

const STATUS_FILTERS = [
	{ id: 'all', label: 'All' },
	{ id: 'active', label: 'Active' },
	{ id: 'paused', label: 'Paused' },
	{ id: 'archived', label: 'Archived' },
] as const

type AgentStatusFilter = (typeof STATUS_FILTERS)[number]['id']

function AgentsListBody({
	isPending,
	isError,
	list,
	agents,
	archived,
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
	archived: readonly AgentRow[]
	orgId: string
	canCreate: boolean
	templateTitle: (id: string) => string
	modelLabel: (id: string | null) => string
	onPrefetchAgent: (agentId: string) => void
}) {
	const [search, setSearch] = useState('')
	const [statusFilter, setStatusFilter] = useState<AgentStatusFilter>('all')

	const showsArchived = statusFilter === 'archived'

	const filteredAgents = useMemo(() => {
		const q = search.trim().toLowerCase()
		return (showsArchived ? archived : agents).filter((agent) => {
			if (statusFilter === 'active' && agent.status !== 'active') return false
			if (statusFilter === 'paused' && agent.status === 'active') return false
			if (!q) return true
			return (
				agent.name.toLowerCase().includes(q) ||
				templateTitle(agent.templateId).toLowerCase().includes(q) ||
				modelLabel(agent.modelId).toLowerCase().includes(q)
			)
		})
	}, [agents, archived, showsArchived, search, statusFilter, templateTitle, modelLabel])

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
	if (agents.length === 0 && archived.length === 0 && !showsArchived) {
		return <NoAgentsEmpty orgId={orgId} canCreate={canCreate} />
	}
	const total = agents.length + archived.length
	return (
		<div className="flex flex-col gap-3">
			{(total > 1 || archived.length > 0 || showsArchived) && (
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
					<div
						className="flex flex-wrap items-center gap-1.5"
						role="group"
						aria-label="Filter by status"
					>
						{STATUS_FILTERS.map(({ id, label }) => (
							<Button
								key={id}
								type="button"
								size="sm"
								variant={statusFilter === id ? 'default' : 'outline'}
								aria-pressed={statusFilter === id}
								onClick={() => setStatusFilter(id)}
							>
								{label}
								{id === 'archived' && archived.length > 0 ? ` (${archived.length})` : ''}
							</Button>
						))}
					</div>
				</div>
			)}
			{filteredAgents.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					{search.trim() || statusFilter === 'active' || statusFilter === 'paused'
						? 'No agents match this filter.'
						: showsArchived
							? 'No archived agents. Archiving hides an agent and keeps everything in it.'
							: 'Every agent is archived. Open Archived to restore one.'}
				</p>
			) : (
				<ItemGroup>
					{filteredAgents.map((agent) => (
						<Item
							key={agent.id}
							variant="outline"
							className="relative flex-nowrap has-[a:focus-visible]:border-ring has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-ring/50 has-[a:hover]:bg-muted"
						>
							<ItemMedia variant="icon">
								<BotIcon />
							</ItemMedia>
							<ItemContent className="min-w-0">
								<ItemTitle title={agent.name}>
									{/* The link covers the row; the buttons sit above it. */}
									<Link
										to="/chat/$agentId"
										params={{ agentId: agent.id }}
										className="outline-none after:absolute after:inset-0"
										onMouseEnter={() => onPrefetchAgent(agent.id)}
										onFocus={() => onPrefetchAgent(agent.id)}
									>
										{agent.name}
									</Link>
								</ItemTitle>
								<ItemDescription>
									{templateTitle(agent.templateId)} · {modelLabel(agent.modelId)}
								</ItemDescription>
							</ItemContent>
							<ItemActions className="relative">
								{showsArchived ? (
									canCreate && <RestoreButton orgId={orgId} agentId={agent.id} name={agent.name} />
								) : agent.status === 'active' ? null : (
									<Badge variant="secondary">Paused</Badge>
								)}
								<AgentMenu orgId={orgId} agentId={agent.id} />
							</ItemActions>
						</Item>
					))}
				</ItemGroup>
			)}
		</div>
	)
}

function RestoreButton({ orgId, agentId, name }: { orgId: string; agentId: string; name: string }) {
	const setArchived = useSetAgentArchived({ orgId, agentId })
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			aria-label={`Restore ${name}`}
			disabled={setArchived.isPending}
			onClick={() => setArchived.mutate(false)}
		>
			<ArchiveRestoreIcon />
			Restore
		</Button>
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

const NONE: readonly AgentRow[] = []

export function AgentsPage() {
	const queryClient = useQueryClient()
	const { session } = useRouteContext({ from: '/_app/agents' })
	const orgId = session.session.activeOrganizationId ?? ''
	const list = useQuery(agentsQuery(orgId))
	const { data, isPending, isError } = list
	const liveAgents = useAgentsLive(orgId)
	const archive = useQuery(archivedAgentsQuery(orgId))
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
					archived={archive.data?.agents ?? NONE}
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
