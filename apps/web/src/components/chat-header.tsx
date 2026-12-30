// What the chat header holds besides Call and the agent panel: the agent's menu, and the connection when it
// is not healthy.
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	SearchIcon,
	SettingsIcon,
	WorkflowIcon,
} from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ThreadSearchDialog } from '@/components/thread-search-dialog'
import { Badge } from '@/components/ui/badge'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import { describeConnectionStatus } from '@/lib/chat-composer-ux'
import type { ConnectionStatus } from '@/lib/chat-view'
import { useConnectionStatus } from '@/lib/hare-chat'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

/** The agent's name, which opens what else can be done with it. */
export const AgentTitleMenu = memo(function AgentTitleMenu({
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
	const { copied, copy } = useCopyFeedback()
	const triggerRef = useRef<HTMLButtonElement>(null)
	const workflowCount = data?.definition.workflows.length ?? 0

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
					<span className="truncate">{agentName}</span>
					<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-56">
					<DropdownMenuItem disabled={!connected} onSelect={() => setSearching(true)}>
						<SearchIcon />
						Search conversation
						<DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
					</DropdownMenuItem>
					{workflowCount > 0 && (
						<DropdownMenuItem asChild>
							<Link to="/workflows/$agentId" params={{ agentId }}>
								<WorkflowIcon />
								<span className="flex-1">Workflows</span>
								<Badge variant="secondary" className="ml-auto text-[10px] tabular-nums">
									{workflowCount}
								</Badge>
							</Link>
						</DropdownMenuItem>
					)}
					<DropdownMenuItem asChild>
						<Link to="/settings/$agentId" params={{ agentId }}>
							<SettingsIcon />
							Settings
						</Link>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						onSelect={() => {
							void copy(agentId, { errorMessage: 'Could not copy agent ID.' }).then((ok) => {
								if (ok) toast.success('Agent ID copied')
							})
						}}
					>
						{copied ? <CheckIcon /> : <CopyIcon />}
						{copied ? 'Copied agent ID' : 'Copy agent ID'}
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
})

/** Presentational connection badge, exported for direct SSR/unit testing. */
export const ConnectionBadgeView = memo(function ConnectionBadgeView({
	status,
}: {
	status: ConnectionStatus
}) {
	const info = describeConnectionStatus(status)
	if (status === 'connected') {
		return (
			<span role="status" aria-live="polite" className="sr-only">
				{info.label}
			</span>
		)
	}
	return (
		<Badge role="status" aria-live="polite" variant="outline" className="gap-1.5">
			{info.showSpinner ? (
				<Spinner />
			) : (
				<span className={cn('size-1.5 rounded-full', info.dotClass)} aria-hidden="true" />
			)}
			{info.label}
		</Badge>
	)
})

/** A healthy connection shows nothing; it is still said to screen readers, so a recovery is announced. */
export const ConnectionBadge = memo(function ConnectionBadge() {
	const status = useConnectionStatus()
	return <ConnectionBadgeView status={status} />
})
