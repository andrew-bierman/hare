import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { DownloadIcon, FileUpIcon, MessageSquareIcon, MoreHorizontalIcon } from 'lucide-react'
import { useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import {
	ExportAgentButton,
	ImportAgentDialog,
	useExportAgent,
} from '@/components/agent-export-import'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { agentSettingsQuery } from '@/lib/agent-settings'

// Not under /agents/: hare-web passes that prefix to hare-agents (src/server.ts).
export const Route = createFileRoute('/_app/settings/$agentId')({
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData(
			agentSettingsQuery(context.session.session.activeOrganizationId ?? '', params.agentId),
		),
	component: AgentSettingsPage,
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
	const { data } = useQuery(agentSettingsQuery(orgId, agentId))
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
				{data ? (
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
