import { useQuery } from '@tanstack/react-query'
import { createFileRoute, type ErrorComponentProps, Link, useRouter } from '@tanstack/react-router'
import {
	CopyIcon,
	DownloadIcon,
	FileUpIcon,
	MessageSquareIcon,
	MoreHorizontalIcon,
	PauseIcon,
	PlayIcon,
	TriangleAlertIcon,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import {
	ExportAgentButton,
	ImportAgentDialog,
	useExportAgent,
} from '@/components/agent-export-import'
import { ConfirmButton } from '@/components/confirm-button'
import { StaleUpdateFallback } from '@/components/route-fallbacks'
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
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useDuplicateAgent } from '@/lib/agent-duplicate'
import { useSetAgentPaused } from '@/lib/agent-pause'
import { agentsQuery } from '@/lib/agent-queries'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { useAgentsLive } from '@/lib/db'
import { isStaleDeployError } from '@/lib/app-version'

// Not under /agents/: hare-web passes that prefix to hare-agents (src/server.ts).
export const Route = createFileRoute('/_app/settings/$agentId')({
	loader: ({ context, params }) => {
		const orgId = context.session.session.activeOrganizationId
		if (!orgId) return null
		return context.queryClient.ensureQueryData(agentSettingsQuery(orgId, params.agentId))
	},
	component: AgentSettingsPage,
	errorComponent: SettingsError,
})

function AgentSettingsHeaderActions(props: {
	orgId: string
	agentId: string
	canManage: boolean
}) {
	const { orgId, agentId, canManage } = props
	const [importOpen, setImportOpen] = useState(false)
	const { exportAgent, isPending } = useExportAgent(orgId, agentId)
	const duplicate = useDuplicateAgent({ orgId, agentId })

	return (
		<>
			<div className="hidden items-center gap-2 sm:flex">
				<ExportAgentButton orgId={orgId} agentId={agentId} />
				<Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(true)}>
					<FileUpIcon />
					Import agent
				</Button>
				{canManage && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={duplicate.isPending}
						onClick={() => duplicate.mutate()}
					>
						{duplicate.isPending ? <Spinner /> : <CopyIcon />}
						Duplicate
					</Button>
				)}
			</div>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						type="button"
						variant="outline"
						size="icon-sm"
						className="sm:hidden"
						aria-label="More actions"
					>
						<MoreHorizontalIcon />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem disabled={isPending} onSelect={exportAgent}>
						<DownloadIcon />
						Export
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setImportOpen(true)}>
						<FileUpIcon />
						Import agent
					</DropdownMenuItem>
					{canManage && (
						<DropdownMenuItem disabled={duplicate.isPending} onSelect={() => duplicate.mutate()}>
							<CopyIcon />
							Duplicate
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<ImportAgentDialog orgId={orgId} open={importOpen} onOpenChange={setImportOpen} hideTrigger />
		</>
	)
}

/** Says whether the agent runs, with the switch for those who may change it. */
function AgentPauseBar(props: { orgId: string; agentId: string; canManage: boolean }) {
	const { orgId, agentId, canManage } = props
	const { data } = useQuery(agentsQuery(orgId))
	const liveAgents = useAgentsLive(orgId)
	const setPaused = useSetAgentPaused({ orgId, agentId })
	const barRef = useRef<HTMLDivElement>(null)
	// The button that was used goes away with the change, so the bar takes the focus.
	const change = (paused: boolean) =>
		setPaused.mutate(paused, { onSuccess: () => barRef.current?.focus() })
	const agent = (liveAgents.data ?? data?.agents)?.find(({ id }) => id === agentId)
	if (!agent) return null
	const paused = agent.status === 'suspended'
	if (!paused && !canManage) return null
	return (
		<Item
			ref={barRef}
			tabIndex={-1}
			variant="outline"
			className="mb-6"
			role="group"
			aria-label="Agent status"
		>
			<ItemContent>
				<ItemTitle>{paused ? 'This agent is paused' : 'This agent is active'}</ItemTitle>
				<ItemDescription>
					{paused
						? 'Chats, schedules, webhooks and workflows cannot start on it.'
						: 'Pause it to stop chats, schedules, webhooks and workflows from starting.'}
				</ItemDescription>
			</ItemContent>
			{canManage && (
				<ItemActions>
					{paused ? (
						<Button size="sm" disabled={setPaused.isPending} onClick={() => change(false)}>
							<PlayIcon />
							Resume agent
						</Button>
					) : (
						<ConfirmButton
							label="Pause agent"
							icon={<PauseIcon />}
							variant="outline"
							size="sm"
							title={`Pause ${agent.name}?`}
							description="Nobody can chat with it, and schedules, webhooks and workflows stop starting. Workflow runs in progress fail at their next agent step. Its settings and history stay."
							pending={setPaused.isPending}
							onConfirm={() => change(true)}
						/>
					)}
				</ItemActions>
			)}
		</Item>
	)
}

function AgentSettingsPage() {
	const { agentId } = Route.useParams()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const { data, isError, error, refetch } = useQuery(agentSettingsQuery(orgId, agentId))
	return (
		<>
			<SiteHeader title={data ? `${data.agent.name} settings` : 'Settings'}>
				{orgId ? (
					<AgentSettingsHeaderActions
						orgId={orgId}
						agentId={agentId}
						canManage={data?.canEdit ?? false}
					/>
				) : null}
				<Button variant="outline" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
			</SiteHeader>
			<div className="mx-auto w-full max-w-3xl p-4 pb-0 lg:p-6 lg:pb-0">
				{!orgId ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<TriangleAlertIcon />
							</EmptyMedia>
							<EmptyTitle>No active organization</EmptyTitle>
							<EmptyDescription>
								Select an organization to view or edit this agent&apos;s settings.
							</EmptyDescription>
						</EmptyHeader>
						<EmptyContent>
							<Button variant="outline" asChild>
								<Link to="/agents">Back to agents</Link>
							</Button>
						</EmptyContent>
					</Empty>
				) : isError ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<TriangleAlertIcon />
							</EmptyMedia>
							<EmptyTitle>Could not load agent settings</EmptyTitle>
							<EmptyDescription>
								{error instanceof Error ? error.message : 'Something went wrong.'}
							</EmptyDescription>
						</EmptyHeader>
						<EmptyContent className="flex-row justify-center">
							<Button variant="outline" onClick={() => void refetch()}>
								Try again
							</Button>
							<Button variant="outline" asChild>
								<Link to="/chat/$agentId" params={{ agentId }}>
									Back to chat
								</Link>
							</Button>
						</EmptyContent>
					</Empty>
				) : data ? (
					<>
						<AgentPauseBar orgId={orgId} agentId={agentId} canManage={data.canEdit} />
						<AgentSettingsForm key={agentId} settings={data} userId={session.user.id} />
					</>
				) : (
					<Skeleton className="h-96 w-full" />
				)}
			</div>
		</>
	)
}

function SettingsError({ error, reset }: ErrorComponentProps) {
	const router = useRouter()
	const { agentId } = Route.useParams()

	if (isStaleDeployError(error)) {
		return (
			<>
				<SiteHeader title="Settings" />
				<StaleUpdateFallback />
			</>
		)
	}

	const message = error instanceof Error ? error.message : String(error)

	return (
		<>
			<SiteHeader title="Settings">
				<Button variant="outline" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
			</SiteHeader>
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<TriangleAlertIcon />
					</EmptyMedia>
					<EmptyTitle>Could not open agent settings</EmptyTitle>
					<EmptyDescription>
						{import.meta.env.DEV && message ? message : 'Try again in a moment.'}
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent className="flex-row justify-center">
					<Button
						onClick={() => {
							void router.invalidate()
							reset()
						}}
					>
						Try again
					</Button>
					<Button variant="outline" asChild>
						<Link to="/agents">Back to agents</Link>
					</Button>
				</EmptyContent>
			</Empty>
		</>
	)
}
