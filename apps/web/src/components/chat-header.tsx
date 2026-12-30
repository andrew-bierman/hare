// What the chat header holds besides Call and the agent panel: the agent's menu, and the connection when it
// is not healthy.
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDownIcon, SearchIcon, SettingsIcon, WorkflowIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ThreadSearchDialog } from '@/components/thread-search-dialog'
import { Badge } from '@/components/ui/badge'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import type { ConnectionStatus } from '@/lib/chat-view'
import { useConnectionStatus } from '@/lib/hare-chat'

/** The agent's name, which opens what else can be done with it. */
export function AgentTitleMenu({
	orgId,
	agentId,
	agentName,
}: {
	orgId: string
	agentId: string
	agentName: string
}) {
	const connected = useConnectionStatus() === 'connected'
	const { data } = useQuery(agentDefinitionQuery(orgId, agentId))
	const [searching, setSearching] = useState(false)
	const triggerRef = useRef<HTMLButtonElement>(null)

	useEffect(() => {
		if (!connected) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault()
				setSearching((open) => !open)
			}
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [connected])

	return (
		<>
			<DropdownMenu modal={false}>
				<DropdownMenuTrigger
					ref={triggerRef}
					className="flex max-w-full items-center gap-1 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
				>
					<span className="truncate" title={agentName}>
						{agentName}
					</span>
					<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-56">
					<DropdownMenuItem disabled={!connected} onSelect={() => setSearching(true)}>
						<SearchIcon />
						Search conversation
						<DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
					</DropdownMenuItem>
					{Boolean(data?.definition.workflows.length) && (
						<DropdownMenuItem asChild>
							<Link to="/workflows/$agentId" params={{ agentId }}>
								<WorkflowIcon />
								Workflows
							</Link>
						</DropdownMenuItem>
					)}
					<DropdownMenuItem asChild>
						<Link to="/settings/$agentId" params={{ agentId }}>
							<SettingsIcon />
							Settings
						</Link>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			{searching && (
				<ThreadSearchDialog
					agentName={agentName}
					disabled={!connected}
					open={searching}
					onOpenChange={(open) => {
						setSearching(open)
						if (!open) requestAnimationFrame(() => triggerRef.current?.focus())
					}}
				/>
			)}
		</>
	)
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
	connected: 'Connected',
	connecting: 'Connecting',
	reconnecting: 'Reconnecting',
	offline: 'Offline',
}

/** A healthy connection shows nothing; it is still said to screen readers, so a recovery is announced. */
export function ConnectionBadge() {
	const status = useConnectionStatus()
	if (status === 'connected') {
		return (
			<span role="status" className="sr-only">
				{STATUS_LABEL[status]}
			</span>
		)
	}
	return (
		<Badge role="status" variant="outline">
			{status === 'offline' ? null : <Spinner />}
			{STATUS_LABEL[status]}
		</Badge>
	)
}
