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
import { SquareIcon, Volume2Icon } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StickToBottomContext } from 'use-stick-to-bottom'
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { ChatDropOverlay } from '@/components/chat-attachments'
import { ElicitationPrompts } from '@/components/elicitation-prompts'
import { McpConnectionsNotice } from '@/components/mcp-connections'
import { PostTurnErrorsNotice } from '@/components/post-turn-errors'
import { Button } from '@/components/ui/button'
import { CallDock } from '@/components/voice-call'
import {
	awaitingOutput,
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
import { ChatMessage, ReportMessageActionView } from './chat/chat-message'

export { ReportMessageActionView }

const EMPTY_AGENT_TOOL_RUNS: AgentToolRun[] = []
const EMPTY_QUEUED_MESSAGES: readonly UIMessage[] = []

const ChatMessageList = memo(function ChatMessageList({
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
	speechSupported,
	speakingId,
	onToggleSpeech,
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
	speechSupported: boolean
	speakingId: string | null
	onToggleSpeech: (id: string, text: string) => void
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
						speechSupported={isAssistant && speechSupported}
						speaking={isAssistant && speakingId === message.id}
						onToggleSpeech={isAssistant && speechSupported ? onToggleSpeech : undefined}
						onApprovalResponse={onApprovalResponse}
						getRunsForToolCall={getRunsForToolCall}
						getAsyncRunsForToolCall={getAsyncRunsForToolCall}
						onCancelAsyncTool={onCancelAsyncTool}
					/>
				)
			})}
		</>
	)
})

const ChatConversationArea = memo(function ChatConversationArea({
	conversation,
	agentId,
	agentName,
	agentTimezone,
	shown,
	last,
	busy,
	isStreaming,
	isRecovering,
	queued,
	times,
	answeredByLabel,
	charged,
	isFetchingHistory,
	atStart,
	showEmpty,
	error,
	showError,
	errorText,
	onSendStarter,
	onLoadOlder,
	onRetry,
	speechSupported,
	speakingId,
	onToggleSpeech,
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
	isRecovering: boolean
	queued: ReadonlySet<string>
	times: Record<string, number>
	answeredByLabel: string | undefined
	charged: number | undefined
	isFetchingHistory: boolean
	atStart: boolean
	showEmpty: boolean
	error: Error | undefined
	showError: boolean
	errorText: string
	onSendStarter: (text: string) => void
	onLoadOlder: () => void
	onRetry: () => void
	speechSupported: boolean
	speakingId: string | null
	onToggleSpeech: (id: string, text: string) => void
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const shimmerText = isRecovering
		? 'Recovering…'
		: last?.role === 'assistant'
			? 'Working…'
			: 'Thinking…'
	return (
		<Conversation contextRef={conversation} className="min-h-0">
			<ConversationContent className="mx-auto w-full max-w-3xl px-4">
				<McpConnectionsNotice />
				{isFetchingHistory && <Note>Loading earlier messages…</Note>}
				{atStart && <Note>Start of the conversation</Note>}
				{showEmpty && <ChatEmptyState agentName={agentName} onSelectStarter={onSendStarter} />}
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
					speechSupported={speechSupported}
					speakingId={speakingId}
					onToggleSpeech={onToggleSpeech}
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
				{busy && (isRecovering || awaitingOutput(last)) && (
					<Shimmer className="text-sm" duration={1.5}>
						{shimmerText}
					</Shimmer>
				)}
			</ConversationContent>
			<ConversationScrollButton />
		</Conversation>
	)
})

/** Isolates draft text, slash-menu matching, and upload state so typing never re-renders the chat thread. */
const ChatComposerDock = memo(function ChatComposerDock({
	orgId,
	agentId,
	agentName,
	userId,
	connected,
	busy,
	sendMessage,
	stop,
	contextWindow,
	estimatedTokens,
	activeModelLabel,
	charged,
	compactAfterTokens,
}: {
	orgId: string
	agentId: string
	agentName: string
	userId: string
	connected: boolean
	busy: boolean
	sendMessage: ReturnType<typeof useAgentChat>['sendMessage']
	stop: () => void
	contextWindow: number | null
	estimatedTokens: number
	activeModelLabel: string
	charged: number | undefined
	compactAfterTokens: number | null
}) {
	const { input, setInput, clearInput } = useChatDraft(userId, agentId)
	const slash = useChatSlashMenu({ orgId, agentId, busy, input, setInput })
	const [isUploading, setIsUploading] = useState(false)
	return (
		<>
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
				activeModelLabel={activeModelLabel}
				charged={charged}
				compactAfterTokens={compactAfterTokens}
			/>
		</>
	)
})

export const Chat = memo(function Chat({
	orgId,
	agentName,
	agentTimezone,
	userId,
}: {
	orgId: string
	agentName: string
	agentTimezone?: string
	userId: string
}) {
	const hare = useHareAgent()
	const { agent, agentId } = hare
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
	} = useAgentChat({ agent })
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
		(toolCallId: string) => runsByToolCallId[toolCallId] ?? EMPTY_AGENT_TOOL_RUNS,
		[runsByToolCallId],
	)
	const { getAsyncRunsForToolCall, cancelAsyncTool } = useAsyncToolRuns()
	const settings = useHareSettings()
	const models = settings?.models
	const modelsById = useMemo(() => new Map((models ?? []).map((m) => [m.id, m])), [models])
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
	const answeredByLabel = answeredBy ? (modelsById.get(answeredBy)?.label ?? answeredBy) : undefined
	const activeModelId = answeredBy ?? settings?.agent?.model
	const activeModelLabel = activeModelId
		? (modelsById.get(activeModelId)?.label ?? activeModelId)
		: ''
	const contextWindow = activeModelId
		? (modelsById.get(activeModelId)?.contextWindow ?? null)
		: null
	const estimatedTokens = useMemo(() => estimateContextTokens(recent), [recent])
	const queuedMessages = useMemo(
		() => (queued.size === 0 ? EMPTY_QUEUED_MESSAGES : shown.filter((m) => queued.has(m.id))),
		[shown, queued],
	)
	const cancelQueued = useCancelQueuedMessage(agent)
	const onCancelQueued = useCallback(
		(id: string) => {
			void cancelQueued.cancel(id)
		},
		[cancelQueued.cancel],
	)
	const onSendStarter = useCallback(
		(text: string) => {
			void sendMessage({ text })
		},
		[sendMessage],
	)
	const retry = useCallback(() => void regenerate(), [regenerate])
	const loadOlderCallback = useCallback(() => void loadOlder(), [loadOlder])
	const stop = useCallback(() => {
		void agent.stub.stopReply()
	}, [agent])

	const speech = useReadAloud()
	const announcement = useChatAnnouncements({
		agentName,
		isStreaming,
		last,
		visibleErrorText: errorVisibility.showError ? errorText : undefined,
	})
	const isDraggingFiles = useFileDragOverlay()
	const showEmpty =
		shown.length === 0 && connected && status === 'ready' && !busy && !errorVisibility.showError

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<ChatDropOverlay visible={isDraggingFiles} />
			<div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{announcement}
			</div>
			<ChatConnectionBanner connection={connection} />
			<ChatConversationArea
				conversation={conversation}
				agentId={agentId}
				agentName={agentName}
				agentTimezone={agentTimezone}
				shown={shown}
				last={last}
				busy={busy}
				isStreaming={isStreaming}
				isRecovering={isRecovering}
				queued={queued}
				times={times}
				answeredByLabel={answeredByLabel}
				charged={charged}
				isFetchingHistory={isFetchingHistory}
				atStart={atStart}
				showEmpty={showEmpty}
				error={error}
				showError={errorVisibility.showError}
				errorText={errorText}
				onSendStarter={onSendStarter}
				onLoadOlder={loadOlderCallback}
				onRetry={retry}
				speechSupported={speech.supported}
				speakingId={speech.speakingId}
				onToggleSpeech={speech.toggle}
				onApprovalResponse={addToolApprovalResponse}
				getRunsForToolCall={getRunsForToolCall}
				getAsyncRunsForToolCall={getAsyncRunsForToolCall}
				onCancelAsyncTool={cancelAsyncTool}
			/>
			<ElicitationPrompts />
			<PostTurnErrorsNotice />
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
				<ChatTaskTray runs={runsById} />
				<ChatQueuedMessages
					queuedMessages={queuedMessages}
					cancelling={cancelQueued.isPending}
					onCancel={onCancelQueued}
				/>
				{speech.speakingId && (
					<div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-xs">
						<div className="flex min-w-0 items-center gap-2">
							<Volume2Icon className="size-3.5 shrink-0 text-primary" />
							<span className="truncate text-muted-foreground">Reading reply aloud…</span>
						</div>
						<Button size="xs" variant="ghost" onClick={speech.stop} aria-label="Stop reading aloud">
							<SquareIcon className="size-3" /> Stop
						</Button>
					</div>
				)}
				<CallDock agentId={agentId} agentName={agentName} />
				<ChatComposerDock
					orgId={orgId}
					agentId={agentId}
					agentName={agentName}
					userId={userId}
					connected={connected}
					busy={busy}
					sendMessage={sendMessage}
					stop={stop}
					contextWindow={contextWindow}
					estimatedTokens={estimatedTokens}
					activeModelLabel={activeModelLabel}
					charged={charged}
					compactAfterTokens={settings?.agent?.compaction?.compactAfterTokens ?? null}
				/>
			</div>
		</div>
	)
})

/** The sub-agent tasks running now, each with its progress and a Stop button. */
const ChatTaskTray = memo(function ChatTaskTray({ runs }: { runs: Record<string, AgentToolRun> }) {
	const running = useMemo(() => {
		let list: AgentToolRun[] | null = null
		for (const key in runs) {
			if (!Object.hasOwn(runs, key)) continue
			const run = runs[key]
			if (run && run.status === 'running') {
				if (list === null) list = [run]
				else list.push(run)
			}
		}
		return list
	}, [runs])
	if (!running) return null
	return (
		<section aria-label="Running tasks" className="max-h-48 overflow-y-auto rounded-lg border">
			{running.map((run) => (
				<SubAgentRunRow key={run.runId} run={run} />
			))}
		</section>
	)
})
