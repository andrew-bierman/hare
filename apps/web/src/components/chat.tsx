// A member's thread with an agent. Ported from Tern `src/client/chat.tsx` (Tern PR #15: queue, retry, copy,
// times, draft), on stock AI Elements over Think's `useAgentChat`.
//
// Edit and resend is left out: Think 0.26 does not set the chat lane's `editRestarts`, so a resent edit
// keeps the old reply under the edited question and appends a new one (Tern issue #11). Retry of the
// newest reply works and is offered.
import { useAgentChat } from '@cloudflare/think/react'
import type { AsyncToolRunInfo } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { useAgentToolEvents } from 'agents/react'
import type { UIMessage } from 'ai'
import { ChevronRightIcon, SquareIcon, Volume2Icon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { StickToBottomContext } from 'use-stick-to-bottom'
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import { ChatDropOverlay } from '@/components/chat-attachments'
import { ElicitationPrompts } from '@/components/elicitation-prompts'
import { McpConnectionsNotice } from '@/components/mcp-connections'
import { PostTurnErrorsNotice } from '@/components/post-turn-errors'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CallDock, CallStage, useVoiceCall } from '@/components/voice-call'
import {
	chatBusy,
	chatErrorText,
	chatErrorVisibility,
	estimateContextTokens,
	SUMMARY_ID_PREFIX,
} from '@/lib/chat-view'
import {
	useAsyncToolRuns,
	useConnectionStatus,
	useHareAgent,
	useHareSettings,
} from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { type PersonaState, threadPresence } from '@/lib/presence'
import { useAgentPersona, useDelight } from '@/lib/use-persona'
import { cn } from '@/lib/utils'
import { callPresence, isCallLive } from '@/lib/voice-call'
import { type AgentToolRun, Note, SubAgentRunRow } from './chat/chat-activity'
import { ChatConnectionBanner, ChatEmptyState, ChatErrorAlert } from './chat/chat-banners'
import { ChatComposer, ChatQueuedMessages, ChatSlashMenu } from './chat/chat-composer'
import {
	useCancelQueuedMessage,
	useChatAnnouncements,
	useChatDraft,
	useChatSlashMenu,
	useChatThreadHistory,
	useFileDragOverlay,
	useQueuedMessageIds,
	useReadAloud,
	useSocketErrorTracker,
} from './chat/chat-hooks'
import { ChatMessage } from './chat/chat-message'
import { ChatPresenceRow } from './chat/chat-presence-row'

export interface ChatHeaderPresence {
	state: PersonaState
	/** No messages yet, so the persona is large in the middle of the page instead. */
	empty: boolean
}

function ChatMessageList({
	shown,
	agentId,
	agentTimezone,
	last,
	busy,
	isStreaming,
	queued,
	times,
	answeredByLabel,
	charged,
	onLoadOlder,
	onRetry,
	speech,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	shown: readonly UIMessage[]
	agentId: string
	agentTimezone: string | undefined
	last: UIMessage | undefined
	busy: boolean
	isStreaming: boolean
	queued: ReadonlySet<string>
	times: Record<string, number>
	answeredByLabel: string | undefined
	charged: number | undefined
	onLoadOlder: () => void
	onRetry: () => void
	speech: ReturnType<typeof useReadAloud>
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	return (
		<>
			{shown.map((message) => {
				if (message.id.startsWith(SUMMARY_ID_PREFIX)) {
					return (
						<Note key={message.id}>
							Earlier messages are summarized for the model.{' '}
							<Button variant="link" size="xs" className="h-auto p-0" onClick={onLoadOlder}>
								Show them
							</Button>
						</Note>
					)
				}
				const isSettledLastAssistant = !busy && message === last && message.role === 'assistant'
				const isAssistant = message.role === 'assistant'
				return (
					<ChatMessage
						key={message.id}
						message={message}
						conversationId={agentId}
						streaming={isStreaming && message === last}
						queued={queued.has(message.id)}
						time={times[message.id]}
						agentTimezone={agentTimezone}
						answeredBy={isSettledLastAssistant ? answeredByLabel : undefined}
						charged={isSettledLastAssistant ? charged : undefined}
						onRetry={isSettledLastAssistant ? onRetry : undefined}
						speechSupported={isAssistant && speech.supported}
						speaking={isAssistant && speech.speakingId === message.id}
						onToggleSpeech={isAssistant && speech.supported ? speech.toggle : undefined}
						onApprovalResponse={onApprovalResponse}
						getRunsForToolCall={getRunsForToolCall}
						getAsyncRunsForToolCall={getAsyncRunsForToolCall}
						onCancelAsyncTool={onCancelAsyncTool}
					/>
				)
			})}
		</>
	)
}

function ChatConversationArea({
	conversation,
	agentId,
	agentName,
	agentTimezone,
	shown,
	last,
	busy,
	isStreaming,
	queued,
	times,
	answeredByLabel,
	charged,
	isFetchingHistory,
	atStart,
	showEmpty,
	emptyState,
	presenceRow,
	error,
	showError,
	errorText,
	onLoadOlder,
	onRetry,
	speech,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	conversation: React.RefObject<StickToBottomContext | null>
	agentId: string
	agentName: string
	agentTimezone: string | undefined
	shown: readonly UIMessage[]
	last: UIMessage | undefined
	busy: boolean
	isStreaming: boolean
	queued: ReadonlySet<string>
	times: Record<string, number>
	answeredByLabel: string | undefined
	charged: number | undefined
	isFetchingHistory: boolean
	atStart: boolean
	showEmpty: boolean
	emptyState: React.ReactNode
	presenceRow: React.ReactNode
	error: Error | undefined
	showError: boolean
	errorText: string
	onLoadOlder: () => void
	onRetry: () => void
	speech: ReturnType<typeof useReadAloud>
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	return (
		<Conversation contextRef={conversation} className="min-h-0">
			<ConversationContent className="mx-auto w-full max-w-3xl px-4">
				<McpConnectionsNotice />
				{isFetchingHistory && <Note>Loading earlier messages…</Note>}
				{atStart && <Note>Start of the conversation</Note>}
				{showEmpty && emptyState}
				<ChatMessageList
					shown={shown}
					agentId={agentId}
					agentTimezone={agentTimezone}
					last={last}
					busy={busy}
					isStreaming={isStreaming}
					queued={queued}
					times={times}
					answeredByLabel={answeredByLabel}
					charged={charged}
					onLoadOlder={onLoadOlder}
					onRetry={onRetry}
					speech={speech}
					onApprovalResponse={onApprovalResponse}
					getRunsForToolCall={getRunsForToolCall}
					getAsyncRunsForToolCall={getAsyncRunsForToolCall}
					onCancelAsyncTool={onCancelAsyncTool}
				/>
				{error && showError && (
					<ChatErrorAlert
						agentName={agentName}
						errorText={errorText}
						rawMessage={error.message}
						onRetry={onRetry}
					/>
				)}
				{!showEmpty && presenceRow}
			</ConversationContent>
			<ConversationScrollButton />
		</Conversation>
	)
}

export function Chat({
	orgId,
	agentName,
	agentTimezone,
	userId,
	onPresence,
}: {
	orgId: string
	agentName: string
	agentTimezone?: string
	userId: string
	/** Tells the page header what the persona there should show. */
	onPresence: (presence: ChatHeaderPresence) => void
}) {
	const hare = useHareAgent()
	const { agent, agentId } = hare
	// The throttle batches stream chunks, so text arrives evenly instead of one reflow per token.
	const {
		messages,
		sendMessage,
		regenerate,
		status,
		error,
		addToolApprovalResponse,
		isStreaming,
		isServerStreaming,
		isRecovering,
		isToolContinuation,
		clearError,
	} = useAgentChat({ agent, experimental_throttle: 50 })
	const connection = useConnectionStatus()
	const connected = connection === 'connected'
	const errorMessage = error?.message
	const socketReplaced = useSocketErrorTracker(agent, connection, errorMessage)

	const busy = chatBusy({
		status,
		isStreaming,
		isServerStreaming,
		isRecovering,
		isToolContinuation,
		message: errorMessage,
		connectionStatus: connection,
	})
	const errorVisibility = chatErrorVisibility({
		status,
		isStreaming,
		isServerStreaming,
		isRecovering,
		isToolContinuation,
		message: errorMessage,
		connectionStatus: connection,
		socketReplaced,
	})
	const errorText = chatErrorText(errorMessage)
	const lastClearedError = useRef<unknown>(null)
	useEffect(() => {
		if (!error) {
			lastClearedError.current = null
			return
		}
		if (!errorVisibility.clearError || lastClearedError.current === error) return
		lastClearedError.current = error
		clearError()
	}, [clearError, error, errorVisibility.clearError])

	const queued = useQueuedMessageIds(agent)
	// `useAgentToolEvents` returns a fresh wrapper object each render; depend on `runsByToolCallId`
	// directly so settled `ChatMessage` rows keep referential prop equality across streaming chunks
	// and draft keystrokes.
	const { runsById, runsByToolCallId } = useAgentToolEvents({ agent })
	const getRunsForToolCall = useCallback(
		(toolCallId: string) => runsByToolCallId[toolCallId] ?? [],
		[runsByToolCallId],
	)
	const { getAsyncRunsForToolCall, cancelAsyncTool } = useAsyncToolRuns()
	const settings = useHareSettings()
	const models = settings?.models
	const modelsById = useMemo(() => new Map((models ?? []).map((m) => [m.id, m])), [models])
	const { input, setInput, clearInput } = useChatDraft(userId, agentId)
	const conversation = useRef<StickToBottomContext>(null)
	const { recent, shown, times, isFetchingHistory, atStart, loadOlder } = useChatThreadHistory({
		userId,
		agentId,
		agent,
		messages,
		connected,
		busy,
		conversation,
	})

	const last = useMemo(() => {
		for (let i = shown.length - 1; i >= 0; i -= 1) {
			const msg = shown[i]
			if (msg && !queued.has(msg.id)) return msg
		}
		return undefined
	}, [shown, queued])
	const { data: turns } = useQuery({
		...callQuery(hare, 'getTurns', 1),
		enabled: !busy,
		staleTime: 0,
	})
	const answeredBy = turns?.[0]?.answeredBy
	const charged = turns?.[0]?.costMicroUsd
	const modelLabel = (id: string) => modelsById.get(id)?.label ?? id
	const activeModelId = answeredBy ?? settings?.agent?.model
	const contextWindow = activeModelId
		? (modelsById.get(activeModelId)?.contextWindow ?? null)
		: null
	const estimatedTokens = useMemo(() => estimateContextTokens(recent), [recent])
	const queuedMessages = useMemo(
		() => (queued.size === 0 ? [] : shown.filter((m) => queued.has(m.id))),
		[shown, queued],
	)
	const cancelQueued = useCancelQueuedMessage(agent)
	const loadOlderCallback = useCallback(() => void loadOlder(), [loadOlder])
	// A queued message has not been asked yet: Stop ends the reply before it.
	const lastAsked = useMemo(
		() =>
			shown.reduce<string | undefined>(
				(id, m) => (m.role === 'user' && !queued.has(m.id) ? m.id : id),
				undefined,
			),
		[shown, queued],
	)
	const [stoppedAt, setStoppedAt] = useState<string>()
	// Every way of asking again goes through here, so none leaves the thread marked stopped.
	const retry = useCallback(() => {
		setStoppedAt(undefined)
		void regenerate()
	}, [regenerate])
	const stop = () => {
		setStoppedAt(lastAsked)
		void agent.stub.stopReply()
	}
	const retrying = useRef(false)
	const [isRetrying, setIsRetrying] = useState(false)
	const tryAgain = async () => {
		if (retrying.current) return
		retrying.current = true
		setIsRetrying(true)
		setStoppedAt(undefined)
		try {
			if (busy) await agent.stub.stopReply()
			await regenerate()
		} catch {
			toast.error('Could not try again. Check your connection.')
		} finally {
			retrying.current = false
			setIsRetrying(false)
		}
	}

	const slash = useChatSlashMenu({ orgId, agentId, busy, input, setInput })
	const speech = useReadAloud()
	const announcement = useChatAnnouncements({
		agentName,
		isStreaming,
		last,
		visibleErrorText: errorVisibility.showError ? errorText : undefined,
	})
	const [isUploading, setIsUploading] = useState(false)
	const isDraggingFiles = useFileDragOverlay()
	const showEmpty =
		shown.length === 0 && connected && status === 'ready' && !busy && !errorVisibility.showError
	const { look, description } = useAgentPersona({ orgId, agentId })
	const presence = threadPresence({
		last,
		busy,
		failed: errorVisibility.showError,
		connected,
		readingAloud: speech.speakingId !== null,
	})
	const stopped = !busy && stoppedAt !== undefined && stoppedAt === lastAsked
	const shownState = useDelight(presence.state, { key: agentId, blocked: stopped })
	const displayPresence =
		shownState === presence.state ? presence : { ...presence, state: shownState }
	useEffect(() => {
		onPresence({ state: displayPresence.state, empty: showEmpty })
	}, [onPresence, displayPresence.state, showEmpty])
	// A new token whenever the reply or a helper reports anything, including a tool part updated in place.
	const progress = useMemo(() => ({}), [lastAsked, last, runsById])

	const { state: call, voice } = useVoiceCall()
	const onCall = isCallLive(call.phase) && call.target?.agentId === agentId
	const [transcriptDuringCall, setTranscriptDuringCall] = useState(false)
	if (!onCall && transcriptDuringCall) setTranscriptDuringCall(false)
	const stage = onCall && !transcriptDuringCall

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<ChatDropOverlay visible={isDraggingFiles} />
			<div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{announcement}
			</div>
			<ChatConnectionBanner connection={connection} />
			{stage && (
				<CallStage
					look={look}
					agentName={agentName}
					presence={callPresence({ phase: call.phase, voice, thread: presence })}
					onShowTranscript={() => setTranscriptDuringCall(true)}
				/>
			)}
			{/* Kept mounted under the call stage, so scroll position, draft and attachments survive it. */}
			<div className={cn('flex min-h-0 flex-1 flex-col', stage && 'hidden')}>
				<ChatConversationArea
					conversation={conversation}
					agentId={agentId}
					agentName={agentName}
					agentTimezone={agentTimezone}
					shown={shown}
					last={last}
					busy={busy}
					isStreaming={isStreaming}
					queued={queued}
					times={times}
					answeredByLabel={answeredBy ? modelLabel(answeredBy) : undefined}
					charged={charged}
					isFetchingHistory={isFetchingHistory}
					atStart={atStart}
					showEmpty={showEmpty}
					emptyState={
						<ChatEmptyState
							agentName={agentName}
							description={description}
							look={look}
							state={displayPresence.state}
							onSelectStarter={(text) => void sendMessage({ text })}
						/>
					}
					presenceRow={
						last && (
							<ChatPresenceRow
								look={look}
								agentName={agentName}
								presence={displayPresence}
								progress={progress}
								stopped={stopped}
								recovering={isRecovering}
								onStop={stop}
								onRetry={() => void tryAgain()}
								retrying={isRetrying}
							/>
						)
					}
					error={error}
					showError={errorVisibility.showError}
					errorText={errorText}
					onLoadOlder={loadOlderCallback}
					onRetry={retry}
					speech={speech}
					onApprovalResponse={addToolApprovalResponse}
					getRunsForToolCall={getRunsForToolCall}
					getAsyncRunsForToolCall={getAsyncRunsForToolCall}
					onCancelAsyncTool={cancelAsyncTool}
				/>
			</div>
			{/* Outside the hidden parts: a question or failure can arrive during a call, and must be seen. */}
			<ElicitationPrompts />
			<PostTurnErrorsNotice />
			<div className={cn(stage && 'hidden')}>
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
					<ChatTaskTray runs={runsById} />
					<ChatQueuedMessages
						queuedMessages={queuedMessages}
						cancelling={cancelQueued.isPending}
						onCancel={(id) => void cancelQueued.cancel(id)}
					/>
					{speech.speakingId && (
						<div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs">
							<div className="flex min-w-0 items-center gap-2">
								<Volume2Icon className="size-3.5 shrink-0 text-primary" />
								<span className="truncate text-muted-foreground">Reading reply aloud…</span>
							</div>
							<Button
								size="xs"
								variant="ghost"
								onClick={speech.stop}
								aria-label="Stop reading aloud"
							>
								<SquareIcon className="size-3" /> Stop
							</Button>
						</div>
					)}
					<CallDock
						agentId={agentId}
						agentName={agentName}
						look={look}
						onShowCall={() => setTranscriptDuringCall(false)}
					/>
					<ChatSlashMenu
						matches={slash.slashMatches}
						activeIndex={slash.activeSlashIndex}
						onActiveIndexChange={slash.setSlashIndex}
						onSelect={slash.applySlashSkill}
					/>
					<ChatComposer
						orgId={orgId}
						agentId={agentId}
						agentName={agentName}
						input={input}
						setInput={setInput}
						clearInput={clearInput}
						connected={connected}
						busy={busy}
						isUploading={isUploading}
						setIsUploading={setIsUploading}
						sendMessage={sendMessage}
						stop={stop}
						slashMatches={slash.slashMatches}
						activeSlashIndex={slash.activeSlashIndex}
						setSlashIndex={slash.setSlashIndex}
						setSlashDismissedInput={slash.setSlashDismissedInput}
						applySlashSkill={slash.applySlashSkill}
						contextWindow={contextWindow}
						estimatedTokens={estimatedTokens}
						activeModelLabel={modelLabel(activeModelId ?? '')}
						charged={charged}
						compactAfterTokens={settings?.agent?.compaction?.compactAfterTokens ?? null}
					/>
				</div>
			</div>
		</div>
	)
}

/** The helpers working now: one line, opening to each one's progress and Stop button. */
function ChatTaskTray({ runs }: { runs: Record<string, AgentToolRun> }) {
	const running = Object.values(runs).filter((run) => run.status === 'running')
	if (running.length === 0) return null
	return (
		<Collapsible asChild>
			<section aria-label="Running tasks" className="rounded-lg border text-sm">
				<CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
					Working on {running.length} {running.length === 1 ? 'task' : 'tasks'}
					<ChevronRightIcon className="size-4 transition-transform group-data-[state=open]:rotate-90" />
				</CollapsibleTrigger>
				<CollapsibleContent className="max-h-48 overflow-y-auto border-t">
					{running.map((run) => (
						<SubAgentRunRow key={run.runId} run={run} />
					))}
				</CollapsibleContent>
			</section>
		</Collapsible>
	)
}
