// This member's connection to an agent's MCP servers, and what to do about the ones that need it.
// The sign-in URL comes from the Agents SDK's own client state (`getMcpServers().servers[].auth_url`),
// which the SDK broadcasts to writable sockets only; the result of a sign-in arrives as an MCP update.
import { mcpNeedsAction, type McpServerStatus } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlugIcon } from 'lucide-react'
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
 * popup that closes itself; the result arrives as an MCP update broadcast.
 */
export function McpConnection({ status }: { status: McpServerStatus }) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const retry = useMutation({
		mutationFn: () => hare.agent.stub.connectMcpServer(status.name),
		onSuccess: (next) =>
			queryClient.setQueryData<McpServerStatus[]>(callQuery(hare, 'getMcpStatus').queryKey, (all) =>
				all?.map((s) => (s.name === next.name ? next : s)),
			),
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

/**
 * The chat's MCP row: one line per server this member still has to act on (sign in, retry, fix a
 * refused URL), and nothing at all while every server is connected or still connecting. The sign-in
 * popup closes itself and the row updates from the agent's MCP broadcast, so a finished sign-in
 * removes the row without a reload.
 */
export function McpConnectionsNotice() {
	const hare = useHareAgent()
	const { data } = useQuery(callQuery(hare, 'getMcpStatus'))
	const needing = (data ?? []).filter(mcpNeedsAction)
	if (needing.length === 0) return null
	return (
		<div className="mx-auto w-full max-w-3xl px-4 pt-3">
			<Alert>
				<PlugIcon />
				<AlertTitle>
					{needing.length === 1
						? 'One connected app needs you'
						: `${needing.length} connected apps need you`}
				</AlertTitle>
				<AlertDescription>
					<ItemGroup className="gap-2">
						{needing.map((status) => (
							<Item key={status.name} variant="outline" size="sm">
								<ItemContent className="min-w-0">
									<ItemTitle>{status.name}</ItemTitle>
									<ItemDescription className="break-words">{stateText(status)}</ItemDescription>
								</ItemContent>
								<ItemActions>
									<McpConnection status={status} />
								</ItemActions>
							</Item>
						))}
					</ItemGroup>
				</AlertDescription>
			</Alert>
		</div>
	)
}
