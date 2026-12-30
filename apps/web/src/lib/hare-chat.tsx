// The browser's socket to a member's HareChat thread, and its callables as TanStack Query options.
// Ported from Tern `src/client/agent.tsx` and `src/client/tern.ts`, with the connect token added.
import { connectInstanceName } from '@hare/data/connect'
import {
	type AsyncToolEventFrame,
	type AsyncToolRunInfo,
	ELICITATION_CLIENT_PARAM,
	type ElicitationAction,
	type ElicitationPrompt,
	type HareSettingsResponse,
	hareSettingsResponse,
	type McpServerStatus,
	type SubAgentMcpStatus,
} from '@hare/definition'
import type { ToolOutputSlice } from '@hare/kit/browser'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAgent } from 'agents/react'
import type { UIMessage } from 'ai'
import {
	createContext,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { connectionStatus } from './chat-view'
import { connectToken } from './connect'
import { httpsUrl } from './hare-chat-helpers'

/** The member's answer to an MCP server's prompt. */
export interface ElicitationAnswer {
	action: ElicitationAction
	content?: Record<string, unknown>
}

/** HareChat's callables the chat uses (`apps/agents/src/hare-chat.ts`). */
export interface HareChatCallables {
	getSettings(): Promise<unknown>
	getHistoryPage(request: {
		before?: string
		limit?: number
	}): Promise<{ messages: UIMessage[]; nextBefore: string | null }>
	getMessageTimes(messageIds: string[]): Promise<Record<string, number>>
	getTurns(limit?: number): Promise<
		{
			requestId: string
			model: string
			answeredBy: string | null
			fallback: boolean
			/** What the turn was charged, markup included, in integer micro-USD. */
			costMicroUsd: number
		}[]
	>
	getMemory(): Promise<string>
	setMemory(text: string): Promise<string>
	getPostTurnErrors(limit?: number): Promise<PostTurnErrorRow[]>
	searchHistory(query: string, limit?: number): Promise<HistorySearchMatch[]>
	readToolOutput(input: {
		id: string
		offset?: number
		limit?: number
		startLine?: number
		endLine?: number
		query?: string
	}): Promise<ToolOutputSlice | null>
	stopReply(): Promise<boolean>
	cancelTask(runId: string): Promise<void>
	cancelQueued(messageId: string): Promise<boolean>
	getMcpStatus(): Promise<McpServerStatus[]>
	connectMcpServer(name: string): Promise<McpServerStatus>
	disconnectMcpServer(name: string): Promise<McpServerStatus>
	refreshMcpTools(name: string): Promise<McpServerStatus>
	signOutMcpServer(name: string): Promise<McpServerStatus>
	listAsyncTools(limit?: number): Promise<AsyncToolRunInfo[]>
	cancelAsyncTool(handleId: string): Promise<{ handleId: string; cancelled: boolean }>
	getSubAgentMcpStatus(): Promise<SubAgentMcpStatus[]>
	connectSubAgentMcpServer(agentId: string, name: string): Promise<McpServerStatus>
	getElicitations(): Promise<ElicitationPrompt[]>
	answerElicitation(id: string, answer: ElicitationAnswer): Promise<void>
	listScheduledTasks(): Promise<ScheduledTaskRow[]>
	createScheduledTask(input: {
		name: string
		prompt: string
		schedule: string
		timezone?: string
		workflow?: string | null
	}): Promise<ScheduledTaskRow>
	updateScheduledTask(input: {
		id: string
		name?: string
		prompt?: string
		schedule?: string
		timezone?: string
		enabled?: boolean
		/** Omitted keeps the task's workflow; null goes back to a chat turn. */
		workflow?: string | null
	}): Promise<ScheduledTaskRow>
	deleteScheduledTask(input: { id: string }): Promise<{ deleted: boolean }>
	pendingExecutions(executionId?: string): Promise<PendingCodeAction[]>
	/** `seq` is the action the person saw; the agent refuses when the run is waiting on another. */
	approveExecution(executionId: string, seq?: number): Promise<unknown>
	rejectExecution(executionId: string, reason?: string): Promise<unknown>
}

/** The tool call a paused code run is waiting on. */
export interface PendingCodeAction {
	executionId: string
	seq: number
	connector: string
	method: string
	args: unknown
}

/** Background post-turn task categories recorded by HareChat. */
export type PostTurnErrorKind = 'compaction' | 'push' | 'hook'

/** One persisted or broadcast background failure from `HareChat.getPostTurnErrors`. */
export interface PostTurnErrorRow {
	kind: PostTurnErrorKind
	message: string
	createdAt: number
}

/** One full-text match returned by `HareChat.searchHistory`. */
export interface HistorySearchMatch {
	id: string
	role: string
	createdAt: number | null
	snippet: string
}

/** One recurring scheduled task as stored on the agent's Durable Object. */
export interface ScheduledTaskRow {
	id: string
	name: string
	/** The workflow's input when `workflow` is set. */
	prompt: string
	/** The workflow each run starts; null is a chat turn. Missing from agents deployed before workflows. */
	workflow?: string | null
	schedule: string
	timezone: string | null
	enabled: boolean
	nextRunAt: number | null
	lastRunAt: number | null
	lastError: string | null
}

type HareAgentSocket = ReturnType<typeof useAgent>
export type HareAgent = Omit<HareAgentSocket, 'stub'> & { stub: HareChatCallables }

const HareAgentContext = createContext<{
	agent: HareAgent
	agentId: string
	identified: boolean
	ready: Promise<void>
	state: unknown
	connectionError: unknown
} | null>(null)

/**
 * Fetches a connect token and opens the socket to the signed-in member's thread with an agent.
 * The token is kept under its own query key so `onOpen`'s invalidation of `['hare-chat', agentId]`
 * does not refetch it in a loop; it stays cached across refetches and failures so network trouble
 * never suspends or unmounts the chat.
 */
export function HareAgentProvider({
	agentId,
	userId,
	fallback = null,
	children,
}: {
	agentId: string
	userId: string
	fallback?: React.ReactNode
	children: React.ReactNode
}) {
	// Inside the chat page the socket is already open (the Configure pane): share it, don't open another.
	if (use(HareAgentContext)?.agentId === agentId) return children
	return (
		<HareAgentTokenProvider agentId={agentId} userId={userId} fallback={fallback}>
			{children}
		</HareAgentTokenProvider>
	)
}

function HareAgentTokenProvider({
	agentId,
	userId,
	fallback,
	children,
}: {
	agentId: string
	userId: string
	fallback: React.ReactNode
	children: React.ReactNode
}) {
	const queryClient = useQueryClient()
	const tokenQuery = useQuery({
		queryKey: ['connect-token', agentId],
		queryFn: async () => (await connectToken({ agentId })).token,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
		refetchInterval: false,
		networkMode: 'online',
	})
	const handleClose = useCallback(() => {
		void queryClient.invalidateQueries({ queryKey: ['connect-token', agentId] })
	}, [queryClient, agentId])
	if (tokenQuery.error && !tokenQuery.data) throw tokenQuery.error
	if (!tokenQuery.data) return fallback
	return (
		<HareAgentSocketProvider
			agentId={agentId}
			userId={userId}
			token={tokenQuery.data}
			onClose={handleClose}
		>
			{children}
		</HareAgentSocketProvider>
	)
}

function HareAgentSocketProvider({
	agentId,
	userId,
	token,
	onClose,
	children,
}: {
	agentId: string
	userId: string
	token: string
	onClose: () => void
	children: React.ReactNode
}) {
	const queryClient = useQueryClient()
	const socketRef = useRef<HareAgent | null>(null)
	const lastTokenRef = useRef(token)
	const ignoringCloseRef = useRef(false)
	// Declared before useAgent so this effect runs before usePartySocket's reconnect effect.
	useEffect(() => {
		if (token === lastTokenRef.current) return
		lastTokenRef.current = token
		// usePartySocket reuses the same PartySocket instance when `query` changes and calls reconnect(),
		// which closes any in-flight or open socket and emits `onClose` on that same instance.
		if (socketRef.current && socketRef.current.readyState !== WebSocket.CLOSED) {
			ignoringCloseRef.current = true
		}
	}, [token])
	const agent = useAgent({
		agent: 'hare-chat',
		name: connectInstanceName(agentId, userId),
		// The second parameter says this client can show MCP prompts.
		query: { hare_token: token, [ELICITATION_CLIENT_PARAM]: '1' },
		onOpen: () => {
			ignoringCloseRef.current = false
			void queryClient.invalidateQueries({ queryKey: ['hare-chat', agentId] })
		},
		onClose: (event) => {
			// Skip the close emitted when usePartySocket replaces an old socket after the token updates.
			if (ignoringCloseRef.current) {
				ignoringCloseRef.current = false
				return
			}
			if (event.target && socketRef.current && event.target !== socketRef.current) return
			onClose()
		},
		// Connection changes (a sign-in finishing in its popup, a server failing) arrive as broadcasts.
		onMcpUpdate: ({ servers }) =>
			queryClient.setQueryData<McpServerStatus[]>(
				['hare-chat', agentId, 'getMcpStatus'],
				(statuses) => {
					if (!statuses) return statuses
					let changed = false
					const next = statuses.map((status) => {
						const server = servers[status.name]
						if (!server || status.state === 'rejected') return status
						const nextAuthUrl = server.state === 'authenticating' ? httpsUrl(server.auth_url) : null
						if (
							status.state === server.state &&
							status.authUrl === nextAuthUrl &&
							status.error === server.error
						) {
							return status
						}
						changed = true
						return {
							...status,
							state: server.state,
							authUrl: nextAuthUrl,
							error: server.error,
						}
					})
					return changed ? next : statuses
				},
			),
	}) as unknown as HareAgent
	useEffect(() => {
		socketRef.current = agent
	}, [agent])
	// `useAgent` mutates reactive properties (`identified`, `ready`, `state`, `connectionError`) on
	// the same `PartySocket` instance, so include them explicitly for context propagation.
	const { identified, ready, state, connectionError } = agent
	const contextValue = useMemo(
		() => ({ agent, agentId, identified, ready, state, connectionError }),
		[agent, agentId, identified, ready, state, connectionError],
	)
	return <HareAgentContext value={contextValue}>{children}</HareAgentContext>
}

/** The socket and the agent it reaches. */
export function useHareAgent() {
	const value = use(HareAgentContext)
	if (!value) throw new Error('useHareAgent needs a HareAgentProvider')
	return value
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

function getOnlineSnapshot() {
	return navigator.onLine
}

function getServerOnlineSnapshot() {
	return true
}

const EMPTY_ASYNC_RUNS: AsyncToolRunInfo[] = []
const returnEmptyAsyncRuns = () => EMPTY_ASYNC_RUNS

/**
 * Parses a `hare_async_tool_event` WebSocket broadcast frame into an `AsyncToolRunInfo`,
 * fast-rejecting non-matching frames (such as high-frequency streaming token deltas and
 * history frames) before `JSON.parse`.
 */
export function parseAsyncToolEventFrame(data: unknown): AsyncToolRunInfo | null {
	if (typeof data !== 'string' || !data.includes('hare_async_tool_event')) return null
	let parsed: unknown
	try {
		parsed = JSON.parse(data)
	} catch {
		return null
	}
	if (
		!parsed ||
		typeof parsed !== 'object' ||
		(parsed as { type?: unknown }).type !== 'hare_async_tool_event'
	) {
		return null
	}
	const { event } = parsed as Partial<AsyncToolEventFrame>
	if (!event || typeof event !== 'object' || typeof event.handleId !== 'string') return null
	return {
		handleId: event.handleId,
		threadId: event.threadId,
		toolCallId: event.toolCallId,
		toolName: event.toolName,
		serverId: event.serverId ?? null,
		status: event.status,
		startedAt: event.startedAt,
		deadlineAt: event.deadlineAt,
		endedAt: event.endedAt ?? null,
		summary: event.summary ?? null,
		error: event.error ?? null,
	}
}

/** Live and persisted background tool runs for the active thread (`#706`). */
export function useAsyncToolRuns() {
	const { agent, agentId, identified } = useHareAgent()
	const queryClient = useQueryClient()
	const queryKey = useMemo(() => ['hare-chat', agentId, 'listAsyncTools', 50] as const, [agentId])
	const { data: runs = EMPTY_ASYNC_RUNS } = useQuery({
		queryKey,
		queryFn: () => agent.stub.listAsyncTools(50),
		enabled: identified,
	})

	useEffect(() => {
		const handleMessage = (event: MessageEvent) => {
			const next = parseAsyncToolEventFrame(event.data)
			if (!next) return
			queryClient.setQueryData<AsyncToolRunInfo[]>(queryKey, (prev = EMPTY_ASYNC_RUNS) => {
				const idx = prev.findIndex((r) => r.handleId === next.handleId)
				if (idx === -1) return [next, ...prev]
				const current = prev[idx]
				if (
					current &&
					current.status === next.status &&
					current.endedAt === next.endedAt &&
					current.summary === next.summary &&
					current.error === next.error &&
					current.deadlineAt === next.deadlineAt
				) {
					return prev
				}
				const copy = [...prev]
				copy[idx] = next
				return copy
			})
		}
		agent.addEventListener('message', handleMessage)
		return () => agent.removeEventListener('message', handleMessage)
	}, [agent, queryClient, queryKey])

	const getAsyncRunsForToolCall = useMemo(() => {
		if (runs.length === 0) return returnEmptyAsyncRuns
		const byToolCall = new Map<string, AsyncToolRunInfo[]>()
		for (const run of runs) {
			const list = byToolCall.get(run.toolCallId)
			if (list) list.push(run)
			else byToolCall.set(run.toolCallId, [run])
		}
		return (toolCallId: string) => byToolCall.get(toolCallId) ?? EMPTY_ASYNC_RUNS
	}, [runs])

	const cancelAsyncTool = useMemo(
		() => (handleId: string) => agent.stub.cancelAsyncTool(handleId),
		[agent],
	)

	return { runs, getAsyncRunsForToolCall, cancelAsyncTool }
}

/** Whether the socket is up, coming up, coming back, or the device is offline. */
export function useConnectionStatus() {
	const { identified } = useHareAgent()
	const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, getServerOnlineSnapshot)
	const [connectedBefore, setConnectedBefore] = useState(false)
	if (identified && !connectedBefore) setConnectedBefore(true)
	return connectionStatus({ online, identified, connectedBefore })
}
