import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BrainIcon, PlugIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { AgentMemory } from '@/components/agent-memory'
import { McpConnection } from '@/components/mcp-connections'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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

export function ChatContextTrigger({
	orgId,
	agentId,
	userId,
	agentName,
}: {
	orgId: string
	agentId: string
	userId: string
	agentName: string
}) {
	const hare = useHareAgent()
	const [open, setOpen] = useState(false)
	const triggerRef = useRef<HTMLButtonElement>(null)
	const ownQuery = useQuery(callQuery(hare, 'getMcpStatus'))
	const subAgentsQuery = useQuery({
		...callQuery(hare, 'getSubAgentMcpStatus'),
		refetchInterval: (query) => subAgentMcpRefetchInterval(query.state.data),
	})
	const settingsQuery = useQuery({
		...agentSettingsQuery(orgId, agentId),
		enabled: open && Boolean(orgId),
	})

	const own = ownQuery.data ?? []
	const subAgents = subAgentsQuery.data ?? []
	const summary = summarizeMcpConnections({ own, subAgents })
	const memoryEnabled = settingsQuery.data?.definition.memory.enabled ?? true

	return (
		<>
			<Button
				ref={triggerRef}
				type="button"
				variant="outline"
				size="sm"
				className="max-sm:size-8 max-sm:px-0"
				aria-label="Memory and connected apps"
				onClick={() => setOpen(true)}
			>
				<PlugIcon />
				<span className="sr-only sm:not-sr-only">Context</span>
				{summary.needingAction > 0 ? (
					<Badge variant="destructive" className="max-sm:hidden">
						{summary.needingAction}
					</Badge>
				) : summary.totalServers > 0 ? (
					<Badge variant="secondary" className="max-sm:hidden tabular-nums">
						{summary.connectedServers}/{summary.totalServers}
					</Badge>
				) : null}
			</Button>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent
					className="w-full gap-0 sm:max-w-lg"
					onCloseAutoFocus={(event) => {
						event.preventDefault()
						triggerRef.current?.focus()
					}}
				>
					<SheetHeader className="border-b">
						<SheetTitle>{agentName} context</SheetTitle>
						<SheetDescription>
							Manage connected MCP apps and your personal memory without leaving chat.
						</SheetDescription>
					</SheetHeader>
					<Tabs defaultValue="mcp" className="flex min-h-0 flex-1 flex-col gap-0">
						<div className="shrink-0 border-b px-4 py-2">
							<TabsList className="w-full">
								<TabsTrigger value="mcp" className="gap-1.5">
									<PlugIcon className="size-3.5" />
									MCP Apps
									{summary.totalServers > 0 && (
										<Badge variant="secondary" className="tabular-nums">
											{summary.connectedServers}/{summary.totalServers}
										</Badge>
									)}
								</TabsTrigger>
								<TabsTrigger value="memory" className="gap-1.5">
									<BrainIcon className="size-3.5" />
									Memory
								</TabsTrigger>
							</TabsList>
						</div>
						<TabsContent value="mcp" className="min-h-0 flex-1">
							<ScrollArea className="h-full">
								<div className="flex flex-col gap-4 p-4">
									{summary.totalServers === 0 ? (
										<div className="rounded-lg border border-dashed p-6 text-center">
											<p className="font-medium text-sm">No MCP apps configured</p>
											<p className="mt-1 text-muted-foreground text-xs">
												Add connectors in{' '}
												<Link
													to="/settings/$agentId"
													params={{ agentId }}
													className="underline underline-offset-4"
												>
													agent settings
												</Link>{' '}
												to give {agentName} external tools.
											</p>
										</div>
									) : (
										<>
											{summary.totalTools > 0 && (
												<p className="text-muted-foreground text-xs tabular-nums">
													{summary.totalTools} live tool{summary.totalTools === 1 ? '' : 's'}{' '}
													available across {summary.connectedServers} connected server
													{summary.connectedServers === 1 ? '' : 's'}.
												</p>
											)}
											{own.length > 0 && (
												<ItemGroup className="gap-2">
													{own.map((status) => (
														<Item key={status.name} variant="outline" size="sm">
															<ItemContent className="min-w-0">
																<ItemTitle>{status.name}</ItemTitle>
																<ItemDescription className="truncate">{status.url}</ItemDescription>
															</ItemContent>
															<ItemActions>
																<McpConnection status={status} />
															</ItemActions>
														</Item>
													))}
												</ItemGroup>
											)}
											{subAgents.map((sub) =>
												sub.servers.length === 0 ? null : (
													<div key={sub.agentId} className="flex flex-col gap-2">
														<p className="font-medium text-muted-foreground text-xs">
															Sub-agent · {sub.agentName}
														</p>
														<ItemGroup className="gap-2">
															{sub.servers.map((status) => (
																<Item
																	key={`${sub.agentId}:${status.name}`}
																	variant="outline"
																	size="sm"
																>
																	<ItemContent className="min-w-0">
																		<ItemTitle>{status.name}</ItemTitle>
																		<ItemDescription className="truncate">
																			{status.url}
																		</ItemDescription>
																	</ItemContent>
																	<ItemActions>
																		<McpConnection status={status} subAgentId={sub.agentId} />
																	</ItemActions>
																</Item>
															))}
														</ItemGroup>
													</div>
												),
											)}
										</>
									)}
								</div>
							</ScrollArea>
						</TabsContent>
						<TabsContent value="memory" className="min-h-0 flex-1">
							<ScrollArea className="h-full">
								<div className="p-4">
									<AgentMemory agentId={agentId} userId={userId} enabled={memoryEnabled} />
								</div>
							</ScrollArea>
						</TabsContent>
					</Tabs>
				</SheetContent>
			</Sheet>
		</>
	)
}
