import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
	MessageSquareIcon,
	MoreHorizontalIcon,
	PlusIcon,
	SettingsIcon,
	WorkflowIcon,
} from 'lucide-react'
import { LoadError } from '@/components/load-error'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { RunDetail, RunForm, RunList } from '@/components/workflow-runs'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { prefetchOnClient } from '@/lib/route-prefetch'
import { workflowRunsQuery } from '@/lib/workflow-runs'

export const Route = createFileRoute('/_app/workflows/$agentId')({
	validateSearch: (search: Record<string, unknown>): { run?: string } => ({
		run: typeof search.run === 'string' && search.run !== '' ? search.run : undefined,
	}),
	loader: ({ context: { queryClient, session }, params: { agentId } }) => {
		const orgId = session.session.activeOrganizationId
		if (!orgId) return null
		return Promise.all([
			prefetchOnClient({ queryClient, query: agentSettingsQuery(orgId, agentId) }),
			prefetchOnClient({ queryClient, query: workflowRunsQuery({ orgId, agentId }) }),
		])
	},
	component: WorkflowsPage,
})

function WorkflowsPage() {
	const { agentId } = Route.useParams()
	const { run } = Route.useSearch()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const navigate = useNavigate({ from: Route.fullPath })
	const settings = useQuery(agentSettingsQuery(orgId, agentId))
	const agent = { orgId, agentId }
	const runs = useQuery(workflowRunsQuery(agent))
	const workflows = settings.data?.definition.workflows
	const name = settings.data?.agent.name
	if (settings.isError && !settings.data)
		return (
			<>
				<SiteHeader title="Workflows" />
				<LoadError title="Could not open this agent's workflows" query={settings} />
			</>
		)
	const canEdit = settings.data?.canEdit ?? false
	const noWorkflows = (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<WorkflowIcon />
				</EmptyMedia>
				<EmptyTitle>No workflows</EmptyTitle>
				<EmptyDescription>
					{canEdit
						? 'A workflow runs a set of steps in order, and can pause for your approval.'
						: 'Ask an admin of this organization to add one.'}
				</EmptyDescription>
			</EmptyHeader>
			{canEdit && (
				<EmptyContent>
					<Button asChild size="sm">
						<Link to="/settings/$agentId" params={{ agentId }} search={{ tab: 'automations' }}>
							<PlusIcon />
							Add a workflow
						</Link>
					</Button>
				</EmptyContent>
			)}
		</Empty>
	)
	// With nothing to run and nothing to look back on, one empty state says it all.
	const blank = workflows?.length === 0 && !run && runs.data?.runs.length === 0
	return (
		<>
			<SiteHeader title={name ? `${name} workflows` : 'Workflows'}>
				<Button asChild variant="outline" size="sm">
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
				<DropdownMenu modal={false}>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="More actions">
							<MoreHorizontalIcon />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuItem asChild>
							<Link to="/settings/$agentId" params={{ agentId }}>
								<SettingsIcon />
								Settings
							</Link>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</SiteHeader>
			{blank ? (
				<div className="flex flex-1 p-4 md:p-6">{noWorkflows}</div>
			) : (
				<div className="mx-auto grid w-full max-w-6xl flex-1 content-start gap-6 p-4 md:p-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
					<div className="flex min-w-0 flex-col gap-6">
						{!workflows ? (
							<Skeleton className="h-48 w-full" />
						) : workflows.length === 0 ? (
							noWorkflows
						) : (
							<RunForm
								agent={agent}
								workflows={workflows}
								onStarted={(runId) => void navigate({ search: { run: runId } })}
							/>
						)}
						<section className="flex flex-col gap-2" aria-label="Your runs">
							<h2 className="font-medium text-sm">Your runs</h2>
							<RunList agent={agent} openRunId={run} />
						</section>
					</div>
					<div className="min-w-0">
						{run ? (
							<RunDetail key={run} agent={agent} runId={run} />
						) : (
							<p className="text-muted-foreground text-sm">Choose a run to see its steps.</p>
						)}
					</div>
				</div>
			)}
		</>
	)
}
