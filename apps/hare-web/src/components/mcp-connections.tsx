// This member's connection to an agent's MCP servers, and what to do about the ones that need it.
// The sign-in URL comes from the Agents SDK's own client state (`getMcpServers().servers[].auth_url`),
// which the SDK broadcasts to writable sockets only; the result of a sign-in arrives as an MCP update.
import { mcpNeedsAction, type McpServerStatus, type SubAgentMcpStatus } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlugIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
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
import { callQuery, httpsUrl, useHareAgent } from '@/lib/hare-chat'

/** Why a server is not usable yet, in the member's words; provider text stays plain text. */
function stateText(status: McpServerStatus) {
	switch (status.state) {
		case 'authenticating':
			return 'Needs sign-in. Its tools stay hidden until you connect.'
		case 'failed':
			return status.error ? `Failed: ${status.error}` : 'Failed to connect.'
		case 'rejected':
			return status.error ? `Refused: ${status.error}` : 'Hare refuses this server URL.'
		default:
			return status.error ?? status.url
	}
}

/**
 * A saved server's state for this member, with Connect while it waits for sign-in. The sign-in opens in a
 * popup that closes itself; the result arrives as an MCP update broadcast. `subAgentId` marks a
 * sub-agent's server, which is retried on that sub-agent and re-read rather than broadcast here.
 */
export function McpConnection({
	status,
	subAgentId,
}: {
	status: McpServerStatus
	subAgentId?: string
}) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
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
	switch (status.state) {
		case 'ready':
			return <Badge variant="secondary">Connected</Badge>
		case 'rejected':
			return <Badge variant="destructive">Refused</Badge>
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
					disabled={retry.isPending}
					onClick={() => retry.mutate()}
				>
					{retry.isPending && <Spinner />}
					Retry
				</Button>
			)
		default:
			return (
				<Badge variant="outline">
					<Spinner />
					Connecting
				</Badge>
			)
	}
}

/** One server the member still has to act on, on this agent or on one of its sub-agents. */
export interface McpNoticeRow {
	status: McpServerStatus
	subAgent?: { id: string; name: string }
}

/** This agent's servers needing action, then each sub-agent's. */
export function mcpNoticeRows({
	own,
	subAgents,
}: {
	own: McpServerStatus[]
	subAgents: SubAgentMcpStatus[]
}): McpNoticeRow[] {
	return [
		...own.filter(mcpNeedsAction).map((status) => ({ status })),
		...subAgents.flatMap(({ agentId, agentName, servers }) =>
			servers
				.filter(mcpNeedsAction)
				.map((status) => ({ status, subAgent: { id: agentId, name: agentName } })),
		),
	]
}

/**
 * How often to re-read sub-agent servers: a sign-in finishing there is broadcast to that agent's sockets,
 * not this one, so it is polled while any of them is unfinished.
 */
export function subAgentMcpRefetchInterval(subAgents: SubAgentMcpStatus[] | undefined) {
	const unfinished = subAgents?.some(({ servers }) =>
		servers.some((s) => s.state !== 'ready' && s.state !== 'rejected'),
	)
	return unfinished ? 5_000 : false
}

/** What the notice is about: the servers needing action and why, so a new problem shows it again. */
export function mcpNoticeSignature(rows: McpNoticeRow[]): string {
	return rows
		.map(({ status, subAgent }) =>
			[subAgent?.id, status.name, status.state].filter(Boolean).join(':'),
		)
		.sort()
		.join('|')
}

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
 * refused URL), and nothing at all while every server is connected or still connecting. It is part of
 * the thread, so it scrolls away with the messages instead of staying pinned above them, and it can be
 * dismissed for the browser session; a server that newly needs action brings it back. The sign-in
 * popup closes itself and the row updates from the agent's MCP broadcast, so a finished sign-in
 * removes the row without a reload.
 */
export function McpConnectionsNotice() {
	const hare = useHareAgent()
	const { data } = useQuery(callQuery(hare, 'getMcpStatus'))
	const { data: subAgents } = useQuery({
		...callQuery(hare, 'getSubAgentMcpStatus'),
		refetchInterval: (query) => subAgentMcpRefetchInterval(query.state.data),
	})
	const [dismissed, setDismissed] = useState<string | null>(null)
	const needing = mcpNoticeRows({ own: data ?? [], subAgents: subAgents ?? [] })
	if (needing.length === 0) return null
	const signature = mcpNoticeSignature(needing)
	if (signature === (dismissed ?? readDismissed(hare.agentId))) return null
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
						setDismissed(signature)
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
}
