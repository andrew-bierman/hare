import { useQuery } from '@tanstack/react-query'
import {
	createFileRoute,
	type ErrorComponentProps,
	Link,
	useNavigate,
} from '@tanstack/react-router'
import { MessageSquareIcon, SlidersHorizontalIcon } from 'lucide-react'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { RunDetail, RunForm, RunList } from '@/components/workflow-runs'
import { agentSettingsQuery } from '@/lib/agent-settings'

export const Route = createFileRoute('/_app/workflows/$agentId')({
	validateSearch: (search: Record<string, unknown>): { run?: string } => ({
		run: typeof search.run === 'string' && search.run !== '' ? search.run : undefined,
	}),
	component: WorkflowsPage,
	errorComponent: WorkflowsError,
})

function WorkflowsPage() {
	const { agentId } = Route.useParams()
	const { run } = Route.useSearch()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const navigate = useNavigate({ from: Route.fullPath })
	const settings = useQuery({ ...agentSettingsQuery(orgId, agentId), throwOnError: true })
	const agent = { orgId, agentId }
	const workflows = settings.data?.definition.workflows
	const name = settings.data?.agent.name
	return (
		<>
			<SiteHeader title={name ? `${name} workflows` : 'Workflows'}>
				<Button asChild variant="outline" size="sm" className="max-sm:size-8 max-sm:px-0">
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						<span className="sr-only sm:not-sr-only">Chat</span>
					</Link>
				</Button>
				<Button asChild variant="outline" size="sm" className="max-sm:size-8 max-sm:px-0">
					<Link to="/settings/$agentId" params={{ agentId }}>
						<SlidersHorizontalIcon />
						<span className="sr-only sm:not-sr-only">Settings</span>
					</Link>
				</Button>
			</SiteHeader>
			<div className="mx-auto grid w-full max-w-6xl flex-1 content-start gap-6 p-4 md:p-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
				<div className="flex min-w-0 flex-col gap-6">
					{!workflows ? (
						<Skeleton className="h-48 w-full" />
					) : workflows.length === 0 ? (
						<Empty>
							<EmptyHeader>
								<EmptyTitle>No workflows</EmptyTitle>
								<EmptyDescription>
									Add one under Automations in this agent's settings.
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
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
		</>
	)
}

function WorkflowsError({ error, reset }: ErrorComponentProps) {
	return (
		<>
			<SiteHeader title="Workflows" />
			<Empty>
				<EmptyHeader>
					<EmptyTitle>Could not open this agent's workflows</EmptyTitle>
					<EmptyDescription>
						{error instanceof Error ? error.message : 'Something went wrong.'}
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button variant="outline" onClick={reset}>
						Try again
					</Button>
				</EmptyContent>
			</Empty>
		</>
	)
}
