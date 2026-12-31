import { useQuery } from '@tanstack/react-query'
import {
	createFileRoute,
	type ErrorComponentProps,
	Link,
	notFound,
	useRouter,
} from '@tanstack/react-router'
import {
	CopyIcon,
	DownloadIcon,
	FileUpIcon,
	MessageSquareIcon,
	MoreHorizontalIcon,
	PauseIcon,
	PlayIcon,
	Trash2Icon,
	TriangleAlertIcon,
} from 'lucide-react'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import { SettingsAttention } from '@/components/agent-settings/settings-attention'
import { ImportAgentDialog, useExportAgent } from '@/components/agent-export-import'
import { ConfirmDialog } from '@/components/confirm-button'
import { StaleUpdateFallback } from '@/components/route-fallbacks'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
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
import { useDeleteAgent } from '@/lib/agent-delete'
import { useDuplicateAgent } from '@/lib/agent-duplicate'
import { useSetAgentPaused } from '@/lib/agent-pause'
import { agentsQuery } from '@/lib/agent-queries'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { isNotFoundError } from '@/lib/api-client'
import { useAgentsLive } from '@/lib/db'
import { isStaleDeployError } from '@/lib/app-version'
import { SETTINGS_TABS, type SettingsTabId } from '@/lib/settings-groups'

// Not under /agents/: hare-web passes that prefix to hare-agents (src/server.ts).
export const Route = createFileRoute('/_app/settings/$agentId')({
	validateSearch: (search: Record<string, unknown>): { tab?: SettingsTabId } => ({
		tab: SETTINGS_TABS.find(({ id }) => id === search.tab)?.id,
	}),
	loader: async ({ context, params }) => {
		const orgId = context.session.session.activeOrganizationId
		if (!orgId) return null
		try {
			return await context.queryClient.ensureQueryData(agentSettingsQuery(orgId, params.agentId))
		} catch (err) {
			if (isNotFoundError(err)) throw notFound()
			throw err
		}
	},
	component: AgentSettingsPage,
	notFoundComponent: SettingsNotFound,
	errorComponent: SettingsError,
})

/** The header's overflow menu: what is done to the agent as a whole. */
function AgentActions(props: {
	orgId: string
	agentId: string
	canManage: boolean
	triggerRef: RefObject<HTMLButtonElement | null>
}) {
	const { orgId, agentId, canManage, triggerRef } = props
	const [importOpen, setImportOpen] = useState(false)
	const [pauseOpen, setPauseOpen] = useState(false)
	const [deleteOpen, setDeleteOpen] = useState(false)
	const duplicate = useDuplicateAgent({ orgId, agentId })
	const deleteAgent = useDeleteAgent({ orgId, agentId })
	const { exportAgent, prefetchExport, isPending } = useExportAgent(orgId, agentId)
	const agent = useAgent(orgId, agentId)
	const setPaused = useSetAgentPaused({ orgId, agentId })
	return (
		<>
			<DropdownMenu modal={false} onOpenChange={(open) => open && prefetchExport()}>
				<DropdownMenuTrigger asChild>
					<Button
						ref={triggerRef}
						type="button"
						variant="ghost"
						size="icon-sm"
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
					{canManage && agent && agent.status !== 'suspended' && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem disabled={setPaused.isPending} onSelect={() => setPauseOpen(true)}>
								<PauseIcon />
								Pause agent
							</DropdownMenuItem>
						</>
					)}
					{canManage && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								variant="destructive"
								disabled={deleteAgent.isPending}
								onSelect={() => setDeleteOpen(true)}
							>
								<Trash2Icon />
								Delete agent
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<ImportAgentDialog orgId={orgId} open={importOpen} onOpenChange={setImportOpen} hideTrigger />
			<ConfirmDialog
				open={pauseOpen}
				onOpenChange={setPauseOpen}
				label="Pause agent"
				title={`Pause ${agent?.name}?`}
				description="Nobody can chat with it, and schedules, webhooks and workflows stop starting. Workflow runs in progress fail at their next agent step. Its settings and history stay."
				onConfirm={() => setPaused.mutate(true)}
			/>
			<ConfirmDialog
				open={deleteOpen}
				onOpenChange={setDeleteOpen}
				label="Delete agent"
				title={`Delete ${agent?.name ?? 'this agent'}?`}
				description="This removes the agent, its settings, chats, files, schedules, webhooks and workflows. Usage and billing history stay. This cannot be undone."
				pending={deleteAgent.isPending}
				onConfirm={() => deleteAgent.mutate()}
			/>
		</>
	)
}

function useAgent(orgId: string, agentId: string) {
	const { data } = useQuery(agentsQuery(orgId))
	const liveAgents = useAgentsLive(orgId)
	return (liveAgents.data ?? data?.agents)?.find(({ id }) => id === agentId)
}

/** Shown only while the agent is paused, with the switch for those who may change it. */
function AgentPausedNotice(props: {
	orgId: string
	agentId: string
	canManage: boolean
	onResumed: () => void
}) {
	const { orgId, agentId, canManage, onResumed } = props
	const setPaused = useSetAgentPaused({ orgId, agentId })
	const agent = useAgent(orgId, agentId)
	// The menu item that paused it is gone, so the notice takes the focus when it appears.
	const wasActive = useRef(false)
	const noticeRef = useRef<HTMLDivElement>(null)
	const status = agent?.status
	useEffect(() => {
		if (!status) return
		if (status === 'suspended' && wasActive.current) noticeRef.current?.focus()
		wasActive.current = status !== 'suspended'
	}, [status])
	if (status !== 'suspended') return null
	return (
		<Item
			ref={noticeRef}
			tabIndex={-1}
			variant="outline"
			className="mb-6"
			role="group"
			aria-label="Agent status"
		>
			<ItemContent>
				<ItemTitle>This agent is paused</ItemTitle>
				<ItemDescription>
					Chats, schedules, webhooks and workflows cannot start on it.
				</ItemDescription>
			</ItemContent>
			{canManage && (
				<ItemActions>
					<Button
						size="sm"
						disabled={setPaused.isPending}
						onClick={() => setPaused.mutate(false, { onSuccess: onResumed })}
					>
						<PlayIcon />
						Resume agent
					</Button>
				</ItemActions>
			)}
		</Item>
	)
}

function AgentSettingsPage() {
	const { tab } = Route.useSearch()
	const { agentId } = Route.useParams()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const { data, isError, error, refetch } = useQuery(agentSettingsQuery(orgId, agentId))
	const actionsRef = useRef<HTMLButtonElement>(null)
	return (
		<>
			<SiteHeader title={data ? `${data.agent.name} settings` : 'Settings'}>
				<Button variant="outline" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
				{orgId ? (
					<AgentActions
						orgId={orgId}
						agentId={agentId}
						canManage={data?.canEdit ?? false}
						triggerRef={actionsRef}
					/>
				) : null}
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
						<AgentPausedNotice
							orgId={orgId}
							agentId={agentId}
							canManage={data.canEdit}
							onResumed={() => actionsRef.current?.focus()}
						/>
						<SettingsAttention
							orgId={orgId}
							agentId={agentId}
							userId={session.user.id}
							definition={data.definition}
						/>
						<AgentSettingsForm
							key={agentId}
							settings={data}
							userId={session.user.id}
							initialTab={tab}
						/>
					</>
				) : (
					<Skeleton className="h-96 w-full" />
				)}
			</div>
		</>
	)
}

function SettingsUnavailable({ message, onRetry }: { message?: string; onRetry: () => void }) {
	const { agentId } = Route.useParams()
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
					<Button onClick={onRetry}>Try again</Button>
					<Button variant="outline" asChild>
						<Link to="/agents">Back to agents</Link>
					</Button>
				</EmptyContent>
			</Empty>
		</>
	)
}

function SettingsNotFound() {
	const router = useRouter()
	return <SettingsUnavailable onRetry={() => void router.invalidate()} />
}

function SettingsError({ error, reset }: ErrorComponentProps) {
	const router = useRouter()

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
		<SettingsUnavailable
			message={message}
			onRetry={() => {
				void router.invalidate()
				reset()
			}}
		/>
	)
}
