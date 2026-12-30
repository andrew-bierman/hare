// The chat's one side panel: the agent's setup, its connected apps, the member's memory and its files.
import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { PanelRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { memo, type ReactNode, type RefObject, useMemo, useState } from 'react'
import { AgentFiles } from '@/components/agent-files'
import { AgentMemory } from '@/components/agent-memory'
import { LocalDateTime } from '@/components/local-time'
import { McpConnection } from '@/components/mcp-connections'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { summarizeMcpConnections } from '@/lib/chat-context'
import { useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { subAgentMcpRefetchInterval } from '@/lib/mcp-connections-ui'
import {
	filterMcpContextServers,
	inspectMcpServer,
	type McpContextFilter,
} from '@/lib/mcp-inspector'
import { cn } from '@/lib/utils'

const EMPTY_OWN_SERVERS: readonly McpServerStatus[] = []
const EMPTY_SUBAGENT_SERVERS: readonly SubAgentMcpStatus[] = []

function statusDotClass(status: McpServerStatus): string {
	const diag = inspectMcpServer(status)
	if (diag.isConnected) return 'bg-emerald-500'
	if (status.state === 'authenticating') return 'bg-amber-500'
	if (status.state === 'failed' || status.state === 'rejected') return 'bg-destructive'
	return 'bg-sky-500 animate-pulse'
}

const ContextMcpServerRow = memo(function ContextMcpServerRow({
	status,
	subAgentId,
	renderActions,
}: {
	status: McpServerStatus
	subAgentId?: string
	renderActions: (status: McpServerStatus, subAgentId?: string) => ReactNode
}) {
	const diag = inspectMcpServer(status)
	return (
		<Item variant="outline" size="sm" className="flex-col items-stretch gap-2">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<ItemContent className="min-w-0 flex-1">
					<ItemTitle className="flex flex-wrap items-center gap-1.5">
						<span
							className={cn('size-2 shrink-0 rounded-full', statusDotClass(status))}
							aria-hidden="true"
						/>
						<span className="font-mono text-sm">{status.name}</span>
						{diag.transportLabel && (
							<Badge variant="outline" className="text-[10px]">
								{diag.transportLabel}
							</Badge>
						)}
						{diag.authLabel && status.authState && status.authState !== 'none' && (
							<Badge variant="outline" className="text-[10px]">
								{diag.authLabel}
							</Badge>
						)}
					</ItemTitle>
					<ItemDescription
						className={
							status.error ? 'line-clamp-none text-destructive' : 'truncate font-mono text-xs'
						}
					>
						{status.error ?? status.url}
					</ItemDescription>
					{status.lastConnectedAt && (
						<span className="text-[11px] text-muted-foreground">
							Last connected <LocalDateTime value={status.lastConnectedAt} />
						</span>
					)}
				</ItemContent>
				<ItemActions className="shrink-0">{renderActions(status, subAgentId)}</ItemActions>
			</div>
		</Item>
	)
})

/** Presentational MCP Apps tab body for the chat context drawer, exported for direct SSR/unit testing. */
export function ChatContextMcpPanel({
	agentId,
	agentName,
	own,
	subAgents,
	searchQuery,
	filter,
	onSearchQueryChange,
	onFilterChange,
	renderActions,
	settingsLink,
}: {
	agentId: string
	agentName: string
	own: readonly McpServerStatus[]
	subAgents: readonly SubAgentMcpStatus[]
	searchQuery: string
	filter: McpContextFilter
	onSearchQueryChange: (next: string) => void
	onFilterChange: (next: McpContextFilter) => void
	renderActions: (status: McpServerStatus, subAgentId?: string) => ReactNode
	settingsLink?: ReactNode
}) {
	const summary = useMemo(() => summarizeMcpConnections({ own, subAgents }), [own, subAgents])
	const filtered = useMemo(
		() => filterMcpContextServers({ own, subAgents, query: searchQuery, filter }),
		[own, subAgents, searchQuery, filter],
	)
	const hasActiveFilter = Boolean(searchQuery.trim() || filter !== 'all')

	if (summary.totalServers === 0) {
		return (
			<div className="rounded-lg border border-dashed p-6 text-center">
				<p className="font-medium text-sm">No MCP apps configured</p>
				<p className="mt-1 text-muted-foreground text-xs">
					Add connectors in{' '}
					{settingsLink ?? (
						<Link
							to="/settings/$agentId"
							params={{ agentId }}
							className="underline underline-offset-4"
						>
							agent settings
						</Link>
					)}{' '}
					to give {agentName} external tools.
				</p>
			</div>
		)
	}

	return (
		<div className="flex flex-col gap-4" data-chat-context-mcp>
			<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant="secondary" className="gap-1.5 tabular-nums">
						<span
							className={cn(
								'size-1.5 rounded-full',
								summary.connectedServers === summary.totalServers
									? 'bg-emerald-500'
									: summary.connectedServers > 0
										? 'bg-amber-500'
										: 'bg-muted-foreground/60',
							)}
							aria-hidden="true"
						/>
						{summary.connectedServers}/{summary.totalServers} connected
					</Badge>
					{summary.totalTools > 0 && (
						<Badge variant="outline" className="tabular-nums">
							{summary.totalTools} live tool{summary.totalTools === 1 ? '' : 's'}
						</Badge>
					)}
					{summary.needingAction > 0 && (
						<Badge variant="destructive" className="tabular-nums">
							{summary.needingAction} need{summary.needingAction === 1 ? 's' : ''} action
						</Badge>
					)}
				</div>
				{settingsLink}
			</div>

			{summary.totalServers > 1 && (
				<div className="flex flex-col gap-2">
					<div className="flex items-center gap-2">
						<div className="relative flex-1">
							<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={searchQuery}
								onChange={(e) => onSearchQueryChange(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Escape' && searchQuery) {
										e.preventDefault()
										e.stopPropagation()
										onSearchQueryChange('')
									}
								}}
								placeholder="Filter servers or tools…"
								className="h-8 pl-8 text-xs"
								aria-label="Filter MCP apps and tools"
							/>
						</div>
						{hasActiveFilter && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="h-8 px-2 text-xs"
								onClick={() => {
									onSearchQueryChange('')
									onFilterChange('all')
								}}
							>
								<XIcon className="mr-1 size-3.5" />
								Reset
							</Button>
						)}
					</div>
					<div
						className="flex flex-wrap items-center gap-1.5"
						role="group"
						aria-label="Filter MCP apps by status"
					>
						<Button
							type="button"
							size="xs"
							variant={filter === 'all' ? 'secondary' : 'outline'}
							aria-pressed={filter === 'all'}
							onClick={() => onFilterChange('all')}
						>
							All ({summary.totalServers})
						</Button>
						<Button
							type="button"
							size="xs"
							variant={filter === 'connected' ? 'secondary' : 'outline'}
							aria-pressed={filter === 'connected'}
							onClick={() => onFilterChange('connected')}
						>
							Connected ({summary.connectedServers})
						</Button>
						{summary.needingAction > 0 && (
							<Button
								type="button"
								size="xs"
								variant={filter === 'attention' ? 'secondary' : 'outline'}
								aria-pressed={filter === 'attention'}
								onClick={() => onFilterChange('attention')}
							>
								Needs action ({summary.needingAction})
							</Button>
						)}
					</div>
				</div>
			)}

			{filtered.matchedCount === 0 ? (
				<div className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-4 text-xs text-muted-foreground">
					<span>No MCP servers match your filter.</span>
					<Button
						type="button"
						variant="outline"
						size="xs"
						onClick={() => {
							onSearchQueryChange('')
							onFilterChange('all')
						}}
					>
						Clear filters
					</Button>
				</div>
			) : (
				<>
					{filtered.own.length > 0 && (
						<ItemGroup className="gap-2">
							{filtered.own.map((status) => (
								<ContextMcpServerRow
									key={status.name}
									status={status}
									renderActions={renderActions}
								/>
							))}
						</ItemGroup>
					)}
					{filtered.subAgents.map((sub) => (
						<div key={sub.agentId} className="flex flex-col gap-2">
							<p className="font-medium text-muted-foreground text-xs">
								Sub-agent · {sub.agentName}
							</p>
							<ItemGroup className="gap-2">
								{sub.servers.map((status) => (
									<ContextMcpServerRow
										key={`${sub.agentId}:${status.name}`}
										status={status}
										subAgentId={sub.agentId}
										renderActions={renderActions}
									/>
								))}
							</ItemGroup>
						</div>
					))}
				</>
			)}
		</div>
	)
}

type InspectorTab = 'setup' | 'apps' | 'memory' | 'files'

export function AgentInspector({
	orgId,
	agentId,
	userId,
	agentName,
	open,
	onOpenChange,
	triggerRef,
	onPrepare,
	setup,
}: {
	orgId: string
	agentId: string
	userId: string
	agentName: string
	open: boolean
	onOpenChange: (open: boolean) => void
	triggerRef: RefObject<HTMLButtonElement | null>
	/** Called when the button is about to be used, to load the setup form early. */
	onPrepare: () => void
	/** Left out while the setup form is already beside the chat. */
	setup?: ReactNode
}) {
	const hare = useHareAgent()
	const ownQuery = useQuery(callQuery(hare, 'getMcpStatus'))
	const subAgentsQuery = useQuery({
		...callQuery(hare, 'getSubAgentMcpStatus'),
		refetchInterval: (query) => subAgentMcpRefetchInterval(query.state.data),
	})
	const settingsQuery = useQuery({
		...agentSettingsQuery(orgId, agentId),
		enabled: open && Boolean(orgId),
	})

	const own = ownQuery.data ?? EMPTY_OWN_SERVERS
	const subAgents = subAgentsQuery.data ?? EMPTY_SUBAGENT_SERVERS
	const summary = useMemo(() => summarizeMcpConnections({ own, subAgents }), [own, subAgents])
	const memoryEnabled = settingsQuery.data?.definition.memory.enabled ?? true
	const [chosen, setChosen] = useState<InspectorTab>('setup')
	const tab = chosen === 'setup' && !setup ? 'apps' : chosen
	const [mcpSearch, setMcpSearch] = useState('')
	const [mcpFilter, setMcpFilter] = useState<McpContextFilter>('all')

	return (
		<>
			<Button
				ref={triggerRef}
				type="button"
				variant="ghost"
				size="icon-sm"
				className="relative"
				title="Agent panel (⌘.)"
				aria-label={
					summary.needingAction > 0
						? `Agent panel, ${summary.needingAction} apps need attention`
						: 'Agent panel'
				}
				aria-keyshortcuts="Meta+Period Control+Period"
				onMouseEnter={onPrepare}
				onFocus={onPrepare}
				onClick={() => {
					if (summary.needingAction > 0) setChosen('apps')
					onOpenChange(true)
				}}
			>
				<PanelRightIcon />
				{summary.needingAction > 0 && (
					<span className="absolute top-1 right-1 size-2 rounded-full bg-destructive" />
				)}
			</Button>
			<Sheet open={open} onOpenChange={onOpenChange}>
				<SheetContent
					className="w-full gap-0 sm:max-w-xl"
					onCloseAutoFocus={(event) => {
						event.preventDefault()
						triggerRef.current?.focus()
					}}
				>
					<SheetHeader className="border-b">
						<SheetTitle>{agentName}</SheetTitle>
						<SheetDescription>
							Changes apply to the next message.{' '}
							<Link
								to="/settings/$agentId"
								params={{ agentId }}
								className="underline underline-offset-4"
							>
								All settings
							</Link>
						</SheetDescription>
					</SheetHeader>
					<Tabs
						value={tab}
						onValueChange={(value) => setChosen(value as InspectorTab)}
						className="flex min-h-0 flex-1 flex-col gap-0"
					>
						<div className="shrink-0 border-b px-4 py-2">
							<TabsList className="w-full">
								{setup && <TabsTrigger value="setup">Setup</TabsTrigger>}
								<TabsTrigger value="apps" className="gap-1.5">
									Apps
									{summary.totalServers > 0 && (
										<Badge variant="secondary" className="tabular-nums">
											{summary.connectedServers}/{summary.totalServers}
										</Badge>
									)}
								</TabsTrigger>
								<TabsTrigger value="memory">Memory</TabsTrigger>
								{orgId && <TabsTrigger value="files">Files</TabsTrigger>}
							</TabsList>
						</div>
						{setup && (
							// Kept mounted so unsaved edits survive a look at another tab.
							<TabsContent
								value="setup"
								forceMount
								className="min-h-0 flex-1 data-[state=inactive]:hidden"
							>
								{setup}
							</TabsContent>
						)}
						<TabsContent value="apps" className="min-h-0 flex-1">
							<ScrollArea className="h-full">
								<div className="p-4">
									<ChatContextMcpPanel
										agentId={agentId}
										agentName={agentName}
										own={own}
										subAgents={subAgents}
										searchQuery={mcpSearch}
										filter={mcpFilter}
										onSearchQueryChange={setMcpSearch}
										onFilterChange={setMcpFilter}
										renderActions={(status, subAgentId) => (
											<McpConnection status={status} subAgentId={subAgentId} />
										)}
									/>
								</div>
							</ScrollArea>
						</TabsContent>
						<TabsContent value="memory" className="min-h-0 flex-1">
							<ScrollArea className="h-full">
								<div className="p-4">
									{tab === 'memory' && (
										<AgentMemory agentId={agentId} userId={userId} enabled={memoryEnabled} />
									)}
								</div>
							</ScrollArea>
						</TabsContent>
						{orgId && (
							<TabsContent value="files" className="min-h-0 flex-1">
								<ScrollArea className="h-full">
									<div className="p-4">
										{tab === 'files' && <AgentFiles orgId={orgId} agentId={agentId} />}
									</div>
								</ScrollArea>
							</TabsContent>
						)}
					</Tabs>
				</SheetContent>
			</Sheet>
		</>
	)
}
