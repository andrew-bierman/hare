// This member's connection to an agent's MCP servers, live tool inspector trigger, and notice for servers needing action.
// The sign-in URL comes from the Agents SDK's own client state (`getMcpServers().servers[].auth_url`),
// which the SDK broadcasts to writable sockets only; the result of a sign-in arrives as an MCP update.
import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlugIcon, WrenchIcon, XIcon } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { McpToolsInspectorDialog, McpToolsInspectorView } from '@/components/mcp-tools-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Spinner } from '@/components/ui/spinner'
import { useHareAgent } from '@/lib/hare-chat'
import { callQuery, httpsUrl } from '@/lib/hare-chat-helpers'
import {
	mcpNoticeRows,
	mcpNoticeSignature,
	subAgentMcpRefetchInterval,
} from '@/lib/mcp-connections-ui'
import { inspectMcpServer } from '@/lib/mcp-inspector'

export { McpToolsInspectorView }

/** Why a server is not usable yet, in the member's words; provider text stays plain text. */
function stateText(status: McpServerStatus) {
	switch (status.state) {
		case 'authenticating':
			return 'Needs sign-in. Its tools stay hidden until you connect.'
		case 'failed':
			return status.error ? `Failed: ${status.error}` : 'Failed to connect.'
		case 'disconnected':
			return 'Disconnected.'
		case 'rejected':
			return status.error ? `Refused: ${status.error}` : 'Hare refuses this server URL.'
		default:
			return status.error ?? status.url
	}
}

const EMPTY_MCP_STATUSES: McpServerStatus[] = []
const EMPTY_SUB_AGENT_MCP: SubAgentMcpStatus[] = []

/**
 * A saved server's state for this member, with Connect while it waits for sign-in and a clickable
 * tool-count badge to inspect discovered tools. The sign-in opens in a popup that closes itself;
 * the result arrives as an MCP update broadcast. `subAgentId` marks a sub-agent's server, which
 * is retried on that sub-agent and re-read rather than broadcast here.
 */
export const McpConnection = memo(function McpConnection({
	status,
	subAgentId,
}: {
	status: McpServerStatus
	subAgentId?: string
}) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const [toolsOpen, setToolsOpen] = useState(false)
	const retry = useMutation({
		mutationFn: () =>
			subAgentId
				? hare.agent.stub.connectSubAgentMcpServer(subAgentId, status.name)
				: hare.agent.stub.connectMcpServer(status.name),
		onSuccess: (next) => {
			if (subAgentId) {
				return queryClient.invalidateQueries({
					queryKey: callQuery(hare, 'getSubAgentMcpStatus').queryKey,
				})
			}
			queryClient.setQueryData<McpServerStatus[]>(callQuery(hare, 'getMcpStatus').queryKey, (all) =>
				all?.map((s) => (s.name === next.name ? next : s)),
			)
		},
		onError: (error) => toast.error(error.message),
	})
	const control = useMutation({
		mutationFn: (action: 'disconnect' | 'refresh' | 'signOut') => {
			if (action === 'disconnect') return hare.agent.stub.disconnectMcpServer(status.name)
			if (action === 'refresh') return hare.agent.stub.refreshMcpTools(status.name)
			return hare.agent.stub.signOutMcpServer(status.name)
		},
		onSuccess: (next) => {
			queryClient.setQueryData<McpServerStatus[]>(callQuery(hare, 'getMcpStatus').queryKey, (all) =>
				all?.map((s) => (s.name === next.name ? next : s)),
			)
		},
		onError: (error) => toast.error(error.message),
	})
	const isBusy = retry.isPending || control.isPending
	const diag = useMemo(() => inspectMcpServer(status), [status])
	const toolLabel =
		diag.toolCount !== null ? `${diag.toolCount} tool${diag.toolCount === 1 ? '' : 's'}` : null

	switch (status.state) {
		case 'ready':
		case 'connected':
			return (
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant="secondary" className="gap-1.5">
						<span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
						Connected
					</Badge>
					{toolLabel && (
						<Button
							type="button"
							size="xs"
							variant="outline"
							className="h-6 gap-1 px-2 text-xs tabular-nums"
							aria-label={`Inspect ${toolLabel} for ${status.name}`}
							title="Inspect live MCP tools"
							onClick={() => setToolsOpen(true)}
						>
							<WrenchIcon className="size-3" />
							{toolLabel}
						</Button>
					)}
					{!subAgentId && (
						<>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={isBusy}
								onClick={() => control.mutate('refresh')}
							>
								{control.isPending && <Spinner />}
								Refresh tools
							</Button>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={isBusy}
								onClick={() => retry.mutate()}
							>
								Reconnect
							</Button>
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={isBusy}
								onClick={() => control.mutate('disconnect')}
							>
								Disconnect
							</Button>
							{status.authState === 'authenticated' && (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={isBusy}
									onClick={() => control.mutate('signOut')}
								>
									Sign out
								</Button>
							)}
						</>
					)}
					{toolsOpen ? (
						<McpToolsInspectorDialog status={status} open={toolsOpen} onOpenChange={setToolsOpen} />
					) : null}
				</div>
			)
		case 'rejected':
			return <Badge variant="destructive">Refused</Badge>
		case 'disconnected':
			return (
				<div className="flex items-center gap-1.5">
					<Badge variant="outline">Disconnected</Badge>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={isBusy}
						onClick={() => retry.mutate()}
					>
						{retry.isPending && <Spinner />}
						Connect
					</Button>
				</div>
			)
		case 'authenticating': {
			const authUrl = httpsUrl(status.authUrl)
			return (
				<Button
					type="button"
					size="sm"
					disabled={!authUrl}
					onClick={() =>
						authUrl &&
						window.open(authUrl, 'hare-mcp-sign-in', 'popup,noopener,width=520,height=720')
					}
				>
					Connect
				</Button>
			)
		}
		case 'failed':
			return (
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={isBusy}
					onClick={() => retry.mutate()}
				>
					{retry.isPending && <Spinner />}
					Retry
				</Button>
			)
		default:
			return (
				<div className="flex items-center gap-1.5">
					<Badge variant="outline">
						<Spinner />
						Connecting
					</Badge>
					{!subAgentId && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={isBusy}
							onClick={() => control.mutate('disconnect')}
						>
							Disconnect
						</Button>
					)}
				</div>
			)
	}
})

const dismissedKey = (agentId: string) => `hare:mcp-notice-dismissed:${agentId}`

/** The signature this browser session dismissed for the agent, or null. Storage can be unavailable. */
function readDismissed(agentId: string): string | null {
	try {
		return window.sessionStorage.getItem(dismissedKey(agentId))
	} catch {
		return null
	}
}

function writeDismissed(options: { agentId: string; signature: string }) {
	try {
		window.sessionStorage.setItem(dismissedKey(options.agentId), options.signature)
	} catch {
		// Without storage the dismissal still holds until the chat is left.
	}
}

/**
 * The chat's MCP row: one line per server this member still has to act on (sign in, retry, fix a
 * refused URL), and nothing at all while every server is connected or still connecting.
 */
export const McpConnectionsNotice = memo(function McpConnectionsNotice() {
	const hare = useHareAgent()
	const { data } = useQuery(callQuery(hare, 'getMcpStatus'))
	const { data: subAgents } = useQuery({
		...callQuery(hare, 'getSubAgentMcpStatus'),
		refetchInterval: (query) => subAgentMcpRefetchInterval(query.state.data),
	})
	// Cache the sessionStorage dismissal per agentId so chat renders do not do synchronous
	// storage I/O on every streamed chunk.
	const [dismissedEntry, setDismissedEntry] = useState<{
		agentId: string
		signature: string | null
	}>(() => ({ agentId: hare.agentId, signature: readDismissed(hare.agentId) }))
	let activeDismissed = dismissedEntry
	if (dismissedEntry.agentId !== hare.agentId) {
		activeDismissed = { agentId: hare.agentId, signature: readDismissed(hare.agentId) }
		setDismissedEntry(activeDismissed)
	}
	const ownStatuses = data ?? EMPTY_MCP_STATUSES
	const subAgentStatuses = subAgents ?? EMPTY_SUB_AGENT_MCP
	const needing = useMemo(
		() => mcpNoticeRows({ own: ownStatuses, subAgents: subAgentStatuses }),
		[ownStatuses, subAgentStatuses],
	)
	const signature = useMemo(
		() => (needing.length > 0 ? mcpNoticeSignature(needing) : ''),
		[needing],
	)
	if (needing.length === 0) return null
	if (signature === activeDismissed.signature) return null
	return (
		<Alert data-mcp-connections-notice>
			<PlugIcon />
			<AlertTitle className="flex items-start justify-between gap-2">
				<span>
					{needing.length === 1
						? 'One connected app needs you'
						: `${needing.length} connected apps need you`}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="-mt-1 -mr-1 shrink-0"
					aria-label="Dismiss connected apps notice"
					onClick={() => {
						writeDismissed({ agentId: hare.agentId, signature })
						setDismissedEntry({ agentId: hare.agentId, signature })
					}}
				>
					<XIcon />
				</Button>
			</AlertTitle>
			<AlertDescription>
				<ItemGroup className="gap-2">
					{needing.map(({ status, subAgent }) => (
						<Item key={`${subAgent?.id ?? ''}:${status.name}`} variant="outline" size="sm">
							<ItemContent className="min-w-0">
								<ItemTitle>
									{subAgent ? `${subAgent.name} · ${status.name}` : status.name}
								</ItemTitle>
								<ItemDescription className="break-words">{stateText(status)}</ItemDescription>
							</ItemContent>
							<ItemActions>
								<McpConnection status={status} subAgentId={subAgent?.id} />
							</ItemActions>
						</Item>
					))}
				</ItemGroup>
			</AlertDescription>
		</Alert>
	)
})
