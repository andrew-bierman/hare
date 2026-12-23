import { useQuery } from '@tanstack/react-query'
import { createFileRoute, type ErrorComponentProps, Link, useRouter } from '@tanstack/react-router'
import {
	DownloadIcon,
	FileUpIcon,
	MessageSquareIcon,
	MoreHorizontalIcon,
	TriangleAlertIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import {
	ExportAgentButton,
	ImportAgentDialog,
	useExportAgent,
} from '@/components/agent-export-import'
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
import { Skeleton } from '@/components/ui/skeleton'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { isStaleDeployError } from '@/lib/app-version'
import { handleStaleDeployError } from '@/lib/app-version-client'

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

function AgentSettingsHeaderActions({ orgId, agentId }: { orgId: string; agentId: string }) {
	const [importOpen, setImportOpen] = useState(false)
	const { exportAgent, isPending } = useExportAgent(orgId, agentId)

	return (
		<>
			<div className="hidden items-center gap-2 sm:flex">
				<ExportAgentButton orgId={orgId} agentId={agentId} />
				<Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(true)}>
					<FileUpIcon />
					Import agent
				</Button>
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
				</DropdownMenuContent>
			</DropdownMenu>
			<ImportAgentDialog orgId={orgId} open={importOpen} onOpenChange={setImportOpen} hideTrigger />
		</>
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
				{orgId ? <AgentSettingsHeaderActions orgId={orgId} agentId={agentId} /> : null}
				<Button variant="outline" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId }}>
						<MessageSquareIcon />
						Chat
					</Link>
				</Button>
			</SiteHeader>
			<div className="mx-auto w-full max-w-3xl p-4 pb-[calc(3rem+env(safe-area-inset-bottom))] lg:p-6">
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

function SettingsError({ error, reset }: ErrorComponentProps) {
	const router = useRouter()
	const { agentId } = Route.useParams()
	const stale = isStaleDeployError(error)
	const [reloadBlocked, setReloadBlocked] = useState(false)

	useEffect(() => {
		if (!stale) return
		if (!handleStaleDeployError()) setReloadBlocked(true)
	}, [stale])

	if (stale) {
		return (
			<>
				<SiteHeader title="Settings" />
				<StaleUpdateFallback blocked={reloadBlocked} />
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
