// The chat header besides Call: the agent's name, which opens everything else that can be done with it.
import { AGENT_ACTION_EVENT, type AgentAction } from '@/lib/agent-actions'
import { usePinnedAgents } from '@/lib/pinned-agents'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
	ChevronDownIcon,
	ExternalLinkIcon,
	PanelRightIcon,
	PinIcon,
	PinOffIcon,
	SearchIcon,
	SettingsIcon,
	WorkflowIcon,
} from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useState } from 'react'
import { useAppsNeedingAttention } from '@/components/agent-inspector'
import { ThreadSearchDialog } from '@/components/thread-search-dialog'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import type { ConnectionStatus } from '@/lib/chat-view'
import { useConnectionStatus } from '@/lib/hare-chat'

/** The agent's name, which opens what else can be done with it. */
export function AgentTitleMenu({
	orgId,
	agentId,
	agentName,
	persona,
	triggerRef,
	onPrepareDetails,
	onOpenDetails,
}: {
	orgId: string
	agentId: string
	agentName: string
	/** The small persona beside the name; left out while the large one is on screen. */
	persona?: ReactNode
	triggerRef: RefObject<HTMLButtonElement | null>
	/** Called when the menu opens, to load the details panel early. */
	onPrepareDetails: () => void
	onOpenDetails: (tab?: 'apps') => void
}) {
	const connected = useConnectionStatus() === 'connected'
	const { data } = useQuery(agentDefinitionQuery(orgId, agentId))
	const [searching, setSearching] = useState(false)
	const attention = useAppsNeedingAttention()
	const pins = usePinnedAgents(orgId)
	const pinned = pins.ids.includes(agentId)

	useEffect(() => {
		const onAction = (event: Event) => {
			const { detail } = event as CustomEvent<AgentAction>
			if (detail === 'details') onOpenDetails()
			else if (connected) setSearching(true)
		}
		window.addEventListener(AGENT_ACTION_EVENT, onAction)
		return () => window.removeEventListener(AGENT_ACTION_EVENT, onAction)
	}, [connected, onOpenDetails])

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
			<DropdownMenu modal={false} onOpenChange={(open) => open && onPrepareDetails()}>
				<DropdownMenuTrigger
					ref={triggerRef}
					className="flex max-w-full items-center gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [@media(pointer:coarse)]:min-h-11"
					aria-label={attention > 0 ? `${agentName}, ${attention} apps need attention` : agentName}
				>
					{persona}
					<span className="truncate" title={agentName}>
						{agentName}
					</span>
					<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
					{attention > 0 && <span className="size-2 shrink-0 rounded-full bg-destructive" />}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-56">
					<DropdownMenuItem disabled={!connected} onSelect={() => setSearching(true)}>
						<SearchIcon />
						Search conversation
						<DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onOpenDetails(attention > 0 ? 'apps' : undefined)}>
						<PanelRightIcon />
						Details
						<DropdownMenuShortcut>⌘.</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => pins.toggle(agentId)}>
						{pinned ? <PinOffIcon /> : <PinIcon />}
						{pinned ? 'Unpin from sidebar' : 'Pin to sidebar'}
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
					<DropdownMenuItem asChild>
						<Link
							to="/chat/$agentId"
							params={{ agentId }}
							search={{ setup: undefined }}
							target="_blank"
							rel="noopener"
						>
							<ExternalLinkIcon />
							Open in new tab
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

/** Said to screen readers only: on screen, the banner and the resting persona already show trouble. */
export function ConnectionStatusText() {
	const status = useConnectionStatus()
	return (
		<span role="status" className="sr-only">
			{STATUS_LABEL[status]}
		</span>
	)
}
