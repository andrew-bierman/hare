// The browser's socket to a member's HareChat thread, and its callables as TanStack Query options.
// Ported from Tern `src/client/agent.tsx` and `src/client/tern.ts`, with the connect token added.
import { connectInstanceName } from '@hare/data/connect'
import { type HareSettingsResponse, hareSettingsResponse } from '@hare/definition'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { useAgent } from 'agents/react'
import { createContext, use, useCallback, useState, useSyncExternalStore } from 'react'
import { connectionStatus } from './chat-view'
import { connectToken } from './connect'

/** HareChat's callables the chat uses (`apps/hare-agents/src/hare-chat.ts`). */
export interface HareChatCallables {
	getSettings(): Promise<unknown>
	getHistoryPage(request: {
		before?: string
		limit?: number
	}): Promise<{ messages: UIMessage[]; nextBefore: string | null }>
	getMessageTimes(messageIds: string[]): Promise<Record<string, number>>
	getTurns(
		limit?: number,
	): Promise<{ requestId: string; model: string; answeredBy: string | null; fallback: boolean }[]>
	getMemory(): Promise<string>
	setMemory(text: string): Promise<string>
	stopReply(): Promise<boolean>
	cancelQueued(messageId: string): Promise<boolean>
}

type HareAgentSocket = ReturnType<typeof useAgent>
export type HareAgent = Omit<HareAgentSocket, 'stub'> & { stub: HareChatCallables }

/** Tokens last five minutes; the socket fetches a new one before that and on every reconnect. */
const TOKEN_CACHE_MS = 4 * 60_000

const HareAgentContext = createContext<{ agent: HareAgent; agentId: string } | null>(null)

/**
 * Opens the socket to the signed-in member's thread with an agent. The connect token is fetched for
 * each (re)connect; every reconnect refetches the agent's queries.
 */
export function HareAgentProvider({
	agentId,
	userId,
	children,
}: {
	agentId: string
	userId: string
	children: React.ReactNode
}) {
	const queryClient = useQueryClient()
	const query = useCallback(
		async () => ({ hare_token: (await connectToken({ data: { agentId } })).token }),
		[agentId],
	)
	const agent = useAgent({
		agent: 'hare-chat',
		name: connectInstanceName(agentId, userId),
		query,
		queryDeps: [agentId],
		cacheTtl: TOKEN_CACHE_MS,
		onOpen: () => void queryClient.invalidateQueries({ queryKey: ['hare-chat', agentId] }),
	}) as unknown as HareAgent
	return <HareAgentContext value={{ agent, agentId }}>{children}</HareAgentContext>
}

/** The socket and the agent it reaches. */
export function useHareAgent() {
	const value = use(HareAgentContext)
	if (!value) throw new Error('useHareAgent needs a HareAgentProvider')
	return value
}

/** A callable as query options, keyed under the agent so a reconnect refetches them all. */
export function callQuery<K extends keyof HareChatCallables>(
	{ agent, agentId }: ReturnType<typeof useHareAgent>,
	method: K,
	...args: Parameters<HareChatCallables[K]>
) {
	const run = agent.stub[method] as (
		...a: Parameters<HareChatCallables[K]>
	) => Promise<Awaited<ReturnType<HareChatCallables[K]>>>
	return queryOptions({
		queryKey: ['hare-chat', agentId, method, ...args] as const,
		queryFn: () => run(...args),
	})
}

/** The agent's settings: the models offered and the active definition. */
export function useHareSettings(): HareSettingsResponse | undefined {
	const { agent, agentId } = useHareAgent()
	return useQuery({
		queryKey: ['hare-chat', agentId, 'getSettings'],
		queryFn: async () => hareSettingsResponse.parse(await agent.stub.getSettings()),
	}).data
}

function subscribeOnline(onChange: () => void) {
	window.addEventListener('online', onChange)
	window.addEventListener('offline', onChange)
	return () => {
		window.removeEventListener('online', onChange)
		window.removeEventListener('offline', onChange)
	}
}

/** Whether the socket is up, coming up, coming back, or the device is offline. */
export function useConnectionStatus() {
	const { identified } = useHareAgent().agent
	const online = useSyncExternalStore(
		subscribeOnline,
		() => navigator.onLine,
		() => true,
	)
	const [connectedBefore, setConnectedBefore] = useState(false)
	if (identified && !connectedBefore) setConnectedBefore(true)
	return connectionStatus({ online, identified, connectedBefore })
}
