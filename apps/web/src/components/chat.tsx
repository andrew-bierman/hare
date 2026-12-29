// A member's thread with an agent. Ported from Tern `src/client/chat.tsx` (Tern PR #15: queue, retry, copy,
// times, draft), on stock AI Elements over Think's `useAgentChat`.
//
// Edit and resend is left out: Think 0.26 does not set the chat lane's `editRestarts`, so a resent edit
// keeps the old reply under the edited question and appends a new one (Tern issue #11). Retry of the
// newest reply works and is offered.
import { useAgentChat } from '@cloudflare/think/react'
import type { AsyncToolRunInfo } from '@hare/definition'
import {
	CHAT_FILE_ACCEPT,
	filterSkillsForSlashQuery,
	formatMicroUsd,
	isTimeZone,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
} from '@hare/kit/browser'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAgentToolEvents } from 'agents/react'
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import { cn } from 'cn'
import {
	CheckIcon,
	ClockIcon,
	CopyIcon,
	FlagIcon,
	Loader2Icon,
	MessageSquareIcon,
	RefreshCwIcon,
	SquareIcon,
	TriangleAlertIcon,
	Volume2Icon,
	WifiOffIcon,
	WrenchIcon,
	XIcon,
} from 'lucide-react'
import {
	formatLocalDateTime,
	formatLocalTime,
	formatUtcDateTime,
	formatUtcTime,
	useBrowserTimeZone,
	useHydrated,
} from '@/lib/local-time'
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { toast } from 'sonner'
import type { StickToBottomContext } from 'use-stick-to-bottom'
import { useCopyToClipboard, useLocalStorage } from 'usehooks-ts'
import {
	ChainOfThought,
	ChainOfThoughtContent,
	ChainOfThoughtHeader,
	ChainOfThoughtStep,
} from '@/components/ai-elements/chain-of-thought'
import {
	Confirmation,
	ConfirmationAccepted,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationRejected,
	ConfirmationRequest,
	ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import {
	Context,
	ContextContent,
	ContextContentBody,
	ContextContentFooter,
	ContextContentHeader,
	ContextModelInfo,
	ContextTrigger,
} from '@/components/ai-elements/context'
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import {
	InlineCitation,
	InlineCitationCard,
	InlineCitationCardBody,
	InlineCitationCardTrigger,
	InlineCitationSource,
} from '@/components/ai-elements/inline-citation'
import {
	Message,
	MessageAction,
	MessageActions,
	MessageContent,
	MessageResponse,
} from '@/components/ai-elements/message'
import {
	PromptInput,
	PromptInputButton,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTextarea,
	PromptInputTools,
	usePromptInputAttachments,
} from '@/components/ai-elements/prompt-input'
import {
	Queue,
	QueueItem,
	QueueItemAction,
	QueueItemActions,
	QueueItemContent,
	QueueItemIndicator,
	QueueList,
	QueueSection,
	QueueSectionContent,
	QueueSectionLabel,
	QueueSectionTrigger,
} from '@/components/ai-elements/queue'
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Source, Sources, SourcesContent, SourcesTrigger } from '@/components/ai-elements/sources'
import { SpeechInput } from '@/components/ai-elements/speech-input'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import {
	Tool,
	ToolContent,
	ToolHeader,
	ToolInput,
	ToolOutput,
	type ToolProps,
} from '@/components/ai-elements/tool'
import {
	ChatDropOverlay,
	ComposerAttachButton,
	ComposerAttachmentsHeader,
	MessageFileAttachments,
} from '@/components/chat-attachments'
import { ElicitationPrompts } from '@/components/elicitation-prompts'
import { McpConnectionsNotice } from '@/components/mcp-connections'
import { PausedCodeRun } from '@/components/paused-code-run'
import { PostTurnErrorsNotice } from '@/components/post-turn-errors'
import { ThreadSearchTrigger } from '@/components/thread-search-dialog'
import { VaultedToolOutputControl } from '@/components/tool-output-viewer'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { apiClient, unwrap } from '@/lib/api-client'
import { agentSkillsQuery } from '@/lib/agent-skills'
import { registerDraftFlush } from '@/lib/app-version-client'
import { isSpeechSynthesisSupported, joinTranscript } from '@/lib/browser-speech'
import {
	awaitingOutput,
	type ConnectionStatus,
	chatBusy,
	chatErrorText,
	chatErrorVisibility,
	codeRun,
	contentReportPayload,
	estimateContextTokens,
	groupMessageParts,
	messageText,
	queuedIdsFromFrame,
	recentWindow,
	SUMMARY_ID_PREFIX,
	shownMessages,
	toolBadgeState,
	toolTitle,
} from '@/lib/chat-view'
import { type ChatAnnouncementState, deriveNextChatAnnouncement } from '@/lib/chat-announcements'
import {
	type HareAgent,
	useAsyncToolRuns,
	useConnectionStatus,
	useHareAgent,
	useHareSettings,
} from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { type CachedChatThread, loadCachedChatThread, saveCachedChatThread } from '@/lib/db'
import { uploadFilePart } from '@/lib/files'

type AgentToolRun = ReturnType<ReturnType<typeof useAgentToolEvents>['getRunsForToolCall']>[number]

const PAGE_SIZE = 50
const STARTER_SUGGESTIONS = [
	'What can you help me with?',
	'Summarize what you know',
	'Help me draft a plan',
] as const

function useSocketErrorTracker(
	agent: HareAgent,
	connection: ConnectionStatus,
	errorMessage: string | undefined,
): boolean {
	// Bump an epoch whenever the socket is replaced (agent identity changes) or reconnects, so a
	// connection error recorded on the old socket is recognized as stale once the socket moved on.
	const [socketTracker, setSocketTracker] = useState<{
		agent: typeof agent
		connection: typeof connection
		epoch: number
		recordedError: { message: string; epoch: number } | null
	}>(() => ({
		agent,
		connection,
		epoch: 0,
		recordedError: errorMessage === undefined ? null : { message: errorMessage, epoch: 0 },
	}))
	let activeTracker = socketTracker
	if (
		socketTracker.agent !== agent ||
		socketTracker.connection !== connection ||
		(socketTracker.recordedError?.message ?? undefined) !== errorMessage
	) {
		let nextEpoch = socketTracker.epoch
		let socketReplacedThisRender = false
		if (socketTracker.agent !== agent) {
			nextEpoch += 1
			socketReplacedThisRender = true
		}
		if (connection === 'connected' && socketTracker.connection !== 'connected') {
			nextEpoch += 1
			socketReplacedThisRender = true
		}
		let nextRecordedError = socketTracker.recordedError
		if (errorMessage === undefined) {
			nextRecordedError = null
		} else if (nextRecordedError?.message !== errorMessage) {
			nextRecordedError = {
				message: errorMessage,
				epoch: nextEpoch - (socketReplacedThisRender ? 1 : 0),
			}
		}
		activeTracker = {
			agent,
			connection,
			epoch: nextEpoch,
			recordedError: nextRecordedError,
		}
		setSocketTracker(activeTracker)
	}
	return (
		errorMessage !== undefined &&
		activeTracker.recordedError !== null &&
		activeTracker.epoch > activeTracker.recordedError.epoch
	)
}

function useFileDragOverlay(): boolean {
	const [isDraggingFiles, setIsDraggingFiles] = useState(false)
	const dragDepthRef = useRef(0)

	useEffect(() => {
		const hasFiles = (event: DragEvent) =>
			Array.from(event.dataTransfer?.types ?? []).includes('Files')
		const onDragEnter = (event: DragEvent) => {
			if (!hasFiles(event)) return
			dragDepthRef.current += 1
			setIsDraggingFiles(true)
		}
		const onDragLeave = (event: DragEvent) => {
			if (!hasFiles(event)) return
			dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
			if (dragDepthRef.current === 0) setIsDraggingFiles(false)
		}
		const onDrop = () => {
			dragDepthRef.current = 0
			setIsDraggingFiles(false)
		}
		document.addEventListener('dragenter', onDragEnter)
		document.addEventListener('dragleave', onDragLeave)
		document.addEventListener('drop', onDrop)
		return () => {
			document.removeEventListener('dragenter', onDragEnter)
			document.removeEventListener('dragleave', onDragLeave)
			document.removeEventListener('drop', onDrop)
		}
	}, [])

	return isDraggingFiles
}

function ChatConnectionBanner({ connection }: { connection: ConnectionStatus }) {
	if (connection !== 'reconnecting' && connection !== 'offline') return null
	return (
		<div className="mx-auto w-full max-w-3xl px-4 pt-3">
			<Alert>
				{connection === 'reconnecting' ? <Spinner /> : <WifiOffIcon />}
				<AlertTitle>{connection === 'offline' ? 'You are offline' : 'Reconnecting…'}</AlertTitle>
				<AlertDescription>
					{connection === 'offline'
						? 'Showing your last messages. Reconnection will resume when you are back online.'
						: 'Showing your last messages while reconnecting to the agent.'}
				</AlertDescription>
			</Alert>
		</div>
	)
}

function ChatErrorAlert({
	agentName,
	errorText,
	rawMessage,
	onRetry,
}: {
	agentName: string
	errorText: string
	rawMessage: string
	onRetry: () => void
}) {
	return (
		<Alert variant="destructive">
			<TriangleAlertIcon />
			<AlertTitle>{agentName} could not answer</AlertTitle>
			<AlertDescription>
				<p>{errorText}</p>
				{rawMessage !== errorText && (
					<Collapsible>
						<CollapsibleTrigger asChild>
							<Button size="xs" variant="link" className="px-0">
								Details
							</Button>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<p className="break-words">{rawMessage}</p>
						</CollapsibleContent>
					</Collapsible>
				)}
			</AlertDescription>
			<AlertAction>
				<Button size="xs" variant="outline" onClick={onRetry}>
					Retry
				</Button>
			</AlertAction>
		</Alert>
	)
}

function ChatQueuedMessages({
	queuedMessages,
	cancelling,
	onCancel,
}: {
	queuedMessages: readonly UIMessage[]
	cancelling: boolean
	onCancel: (messageId: string) => void
}) {
	if (queuedMessages.length === 0) return null
	return (
		<Queue>
			<QueueSection defaultOpen>
				<QueueSectionTrigger>
					<QueueSectionLabel
						count={queuedMessages.length}
						icon={<ClockIcon className="size-3.5" />}
						label={queuedMessages.length === 1 ? 'queued message' : 'queued messages'}
					/>
				</QueueSectionTrigger>
				<QueueSectionContent>
					<QueueList>
						{queuedMessages.map((qm) => (
							<QueueItem key={qm.id}>
								<div className="flex items-center gap-2">
									<QueueItemIndicator />
									<QueueItemContent>{messageText(qm) || 'Attachment'}</QueueItemContent>
									<QueueItemActions>
										<QueueItemAction
											aria-label="Cancel queued message"
											disabled={cancelling}
											onClick={() => onCancel(qm.id)}
										>
											<XIcon className="size-3.5" />
										</QueueItemAction>
									</QueueItemActions>
								</div>
							</QueueItem>
						))}
					</QueueList>
				</QueueSectionContent>
			</QueueSection>
		</Queue>
	)
}

function ChatSlashMenu({
	matches,
	activeIndex,
	onSelect,
}: {
	matches: ReadonlyArray<{ slug: string; command: string; title: string; description: string }>
	activeIndex: number
	onSelect: (slug: string) => void
}) {
	if (matches.length === 0) return null
	return (
		<div
			role="listbox"
			aria-label="Saved skills"
			className="overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-sm"
		>
			<div className="border-b px-3 py-1.5 text-muted-foreground text-xs">
				Skills — type <span className="font-mono">/slug</span> or choose one
			</div>
			<ul className="max-h-48 overflow-y-auto py-1">
				{matches.map((skill, index) => (
					<li key={skill.slug}>
						<button
							type="button"
							role="option"
							aria-selected={index === activeIndex}
							className={cn(
								'flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-sm transition-colors',
								index === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
							)}
							onMouseDown={(e) => {
								e.preventDefault()
								onSelect(skill.slug)
							}}
						>
							<span className="shrink-0 font-mono text-xs">{skill.command}</span>
							<span className="shrink-0 font-medium text-xs">{skill.title}</span>
							<span className="min-w-0 truncate text-muted-foreground text-xs">
								{skill.description}
							</span>
						</button>
					</li>
				))}
			</ul>
		</div>
	)
}

function ChatEmptyState({
	agentName,
	onSelectStarter,
}: {
	agentName: string
	onSelectStarter: (text: string) => void
}) {
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<MessageSquareIcon />
				</EmptyMedia>
				<EmptyTitle>Start talking to {agentName}</EmptyTitle>
				<EmptyDescription>Type a message below or pick a starter.</EmptyDescription>
			</EmptyHeader>
			<Suggestions className="w-full flex-wrap justify-center pt-2">
				{STARTER_SUGGESTIONS.map((suggestion) => (
					<Suggestion key={suggestion} suggestion={suggestion} onClick={onSelectStarter} />
				))}
			</Suggestions>
		</Empty>
	)
}

function ChatComposer({
	orgId,
	agentId,
	agentName,
	input,
	setInput,
	clearInput,
	connected,
	busy,
	isUploading,
	setIsUploading,
	sendMessage,
	stop,
	slashMatches,
	activeSlashIndex,
	setSlashIndex,
	setSlashDismissedInput,
	applySlashSkill,
	contextWindow,
	estimatedTokens,
	activeModelLabel,
	charged,
	compactAfterTokens,
}: {
	orgId: string
	agentId: string
	agentName: string
	input: string
	setInput: React.Dispatch<React.SetStateAction<string>>
	clearInput: () => void
	connected: boolean
	busy: boolean
	isUploading: boolean
	setIsUploading: (next: boolean) => void
	sendMessage: ReturnType<typeof useAgentChat>['sendMessage']
	stop: () => void
	slashMatches: ReadonlyArray<{ slug: string; command: string; title: string; description: string }>
	activeSlashIndex: number
	setSlashIndex: React.Dispatch<React.SetStateAction<number>>
	setSlashDismissedInput: (value: string | null) => void
	applySlashSkill: (slug: string) => void
	contextWindow: number | null
	estimatedTokens: number
	activeModelLabel: string
	charged: number | undefined
	compactAfterTokens: number | null
}) {
	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (slashMatches.length > 0) {
			if (e.key === 'ArrowDown') {
				e.preventDefault()
				setSlashIndex((i) => (i + 1) % slashMatches.length)
				return
			}
			if (e.key === 'ArrowUp') {
				e.preventDefault()
				setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length)
				return
			}
			if (e.key === 'Escape') {
				e.preventDefault()
				setSlashDismissedInput(input)
				return
			}
			const chosen = slashMatches[activeSlashIndex]
			if (
				chosen &&
				(e.key === 'Tab' ||
					(e.key === 'Enter' && !e.shiftKey && input.toLowerCase() !== `/${chosen.slug}`))
			) {
				e.preventDefault()
				applySlashSkill(chosen.slug)
				return
			}
		}
		if (e.key === 'Escape' && busy) {
			e.preventDefault()
			stop()
		}
	}

	return (
		<PromptInput
			multiple
			globalDrop
			keepBlobUrls
			accept={CHAT_FILE_ACCEPT}
			maxFiles={MAX_ATTACHMENTS_PER_MESSAGE}
			maxFileSize={MAX_ATTACHMENT_BYTES}
			onError={(err) => toast.error(err.message)}
			onSubmit={async ({ text, files }) => {
				const trimmed = text.trim()
				if ((!trimmed && files.length === 0) || isUploading) return
				if (files.length === 0) {
					// Sending stays open mid-reply: the agent queues the message behind it (L6).
					void sendMessage({ text: trimmed })
					clearInput()
					return
				}
				setIsUploading(true)
				try {
					const uploaded = await Promise.all(
						files.map((part) => uploadFilePart({ orgId, agentId, part })),
					)
					void sendMessage(trimmed ? { text: trimmed, files: uploaded } : { files: uploaded })
					clearInput()
				} catch (uploadError) {
					toast.error(
						uploadError instanceof Error ? uploadError.message : 'Could not upload attachment.',
					)
					// Rethrow so PromptInput keeps the staged attachments for retry.
					throw uploadError
				} finally {
					setIsUploading(false)
				}
			}}
		>
			<ComposerAttachmentsHeader disabled={isUploading} />
			<PromptInputTextarea
				value={input}
				onChange={(e) => {
					setInput(e.target.value)
					setSlashDismissedInput(null)
					setSlashIndex(0)
				}}
				onKeyDown={handleKeyDown}
				placeholder={`Message ${agentName}`}
				aria-label="Message"
			/>
			<PromptInputFooter className="justify-between">
				<PromptInputTools>
					<ComposerAttachButton disabled={isUploading} />
					<ThreadSearchTrigger agentName={agentName} disabled={!connected} />
					{contextWindow !== null && contextWindow > 0 && (
						<Context
							usedTokens={estimatedTokens}
							maxTokens={contextWindow}
							modelLabel={activeModelLabel}
							costMicroUsd={charged}
							compactAfterTokens={compactAfterTokens}
						>
							<ContextTrigger />
							<ContextContent>
								<ContextContentHeader />
								<ContextContentBody>
									<ContextModelInfo />
								</ContextContentBody>
								<ContextContentFooter />
							</ContextContent>
						</Context>
					)}
				</PromptInputTools>
				<div className="flex items-center gap-1">
					<SpeechInput
						size="icon-sm"
						aria-label="Dictate message"
						onTranscriptionChange={(transcript) =>
							setInput((prev) => joinTranscript(prev, transcript))
						}
					/>
					{busy && (
						// Stops the reply in progress only; queued messages keep their turns.
						<PromptInputButton onClick={stop}>
							<SquareIcon /> Stop <Kbd className="hidden sm:inline-flex">Esc</Kbd>
						</PromptInputButton>
					)}
					<ComposerSubmitButton
						hasText={Boolean(input.trim())}
						connected={connected}
						uploading={isUploading}
					/>
				</div>
			</PromptInputFooter>
		</PromptInput>
	)
}

function useChatDraft(userId: string, agentId: string) {
	// The unsent message survives a reload, per member and agent: people can share a browser.
	const draftKey = `hare:draft:${userId}:${agentId}`
	const [input, setInput, clearInput] = useLocalStorage(draftKey, '')
	const inputRef = useRef(input)
	useEffect(() => {
		inputRef.current = input
	}, [input])
	useEffect(
		() =>
			registerDraftFlush(() => {
				if (inputRef.current) localStorage.setItem(draftKey, JSON.stringify(inputRef.current))
				else localStorage.removeItem(draftKey)
			}),
		[draftKey],
	)
	return { input, setInput, clearInput }
}

function useChatThreadHistory({
	userId,
	agentId,
	agent,
	messages,
	connected,
	busy,
	conversation,
}: {
	userId: string
	agentId: string
	agent: HareAgent
	messages: readonly UIMessage[]
	connected: boolean
	busy: boolean
	conversation: React.RefObject<StickToBottomContext | null>
}) {
	const keepOffset = useRef<number | null>(null)
	const threadCacheKey = `${userId}:${agentId}`
	const [cachedEntry, setCachedEntry] = useState<{
		key: string
		thread: CachedChatThread | null
	} | null>(null)
	const cachedThread = cachedEntry?.key === threadCacheKey ? cachedEntry.thread : null
	useEffect(() => {
		let active = true
		void loadCachedChatThread(userId, agentId).then((thread) => {
			if (active) setCachedEntry({ key: threadCacheKey, thread })
		})
		return () => {
			active = false
		}
	}, [agentId, threadCacheKey, userId])

	const activeMessages = messages.length > 0 ? messages : (cachedThread?.messages ?? [])
	const recent = recentWindow(activeMessages)
	const windowStart = messages.length > 0 ? recent[0]?.id : undefined
	const history = useInfiniteQuery({
		queryKey: ['hare-chat', agentId, 'getHistoryPage', windowStart],
		queryFn: ({ pageParam }) => agent.stub.getHistoryPage({ before: pageParam, limit: PAGE_SIZE }),
		initialPageParam: windowStart,
		getNextPageParam: (page) => page.nextBefore ?? undefined,
		enabled: false,
	})
	const older = history.data?.pages.flatMap((page) => page.messages).reverse() ?? []
	const atStart = history.data !== undefined && !history.hasNextPage
	const shown = shownMessages(activeMessages, recent, older)

	useLayoutEffect(() => {
		const el = conversation.current?.scrollRef.current
		if (!el || keepOffset.current === null || !history.data) return
		el.scrollTop = el.scrollHeight - keepOffset.current
		keepOffset.current = null
	}, [history.data, conversation])

	async function loadOlder() {
		if (!connected || !windowStart || history.isFetching || atStart) return
		const el = conversation.current?.scrollRef.current
		if (el) keepOffset.current = el.scrollHeight - el.scrollTop
		const result = await history.fetchNextPage({ cancelRefetch: false })
		if (result.isError) keepOffset.current = null
	}

	const onReachTop = useEffectEvent(() => void loadOlder())
	useEffect(() => {
		const el = conversation.current?.scrollRef.current
		if (!el) return
		const onScroll = () => {
			if (el.scrollTop === 0) onReachTop()
		}
		el.addEventListener('scroll', onScroll, { passive: true })
		return () => el.removeEventListener('scroll', onScroll)
	}, [conversation])

	const liveTimes = useMessageTimes(messages.length > 0 ? shown : [], busy)
	const times = useMemo(
		() => (cachedThread ? { ...cachedThread.times, ...liveTimes } : liveTimes),
		[cachedThread, liveTimes],
	)

	useEffect(() => {
		if (busy || messages.length === 0) return
		const timer = setTimeout(() => {
			void saveCachedChatThread(userId, agentId, { messages: [...messages], times })
		}, 500)
		return () => clearTimeout(timer)
	}, [agentId, busy, messages, times, userId])

	return { recent, shown, times, isFetchingHistory: history.isFetching, atStart, loadOlder }
}

function useChatSlashMenu({
	orgId,
	agentId,
	busy,
	input,
	setInput,
}: {
	orgId: string
	agentId: string
	busy: boolean
	input: string
	setInput: React.Dispatch<React.SetStateAction<string>>
}) {
	const queryClient = useQueryClient()
	const skillsQuery = useQuery(agentSkillsQuery(orgId, agentId, 'active'))
	const activeSkills = skillsQuery.data?.skills ?? []
	const wasBusy = useRef(busy)
	useEffect(() => {
		if (wasBusy.current && !busy && orgId) {
			void queryClient.invalidateQueries({ queryKey: ['agents', orgId, agentId, 'skills'] })
		}
		wasBusy.current = busy
	}, [agentId, busy, orgId, queryClient])
	const [slashDismissedInput, setSlashDismissedInput] = useState<string | null>(null)
	const [slashIndex, setSlashIndex] = useState(0)
	const slashMenu =
		slashDismissedInput === input ? null : filterSkillsForSlashQuery(activeSkills, input)
	const slashMatches = slashMenu?.matches ?? []
	const activeSlashIndex =
		slashMatches.length > 0 ? Math.min(slashIndex, slashMatches.length - 1) : 0
	const applySlashSkill = (slug: string) => {
		setInput(`/${slug} `)
		setSlashDismissedInput(null)
		setSlashIndex(0)
	}
	return {
		slashMatches,
		activeSlashIndex,
		setSlashIndex,
		setSlashDismissedInput,
		applySlashSkill,
	}
}

function useChatAnnouncements({
	agentName,
	isStreaming,
	last,
	visibleErrorText,
}: {
	agentName: string
	isStreaming: boolean
	last: UIMessage | undefined
	visibleErrorText: string | undefined
}) {
	const [announcement, setAnnouncement] = useState('')
	const announcementStateRef = useRef<ChatAnnouncementState>({
		streamingReplyId: null,
		shownError: undefined,
	})
	const streamingReplyId = isStreaming && last?.role === 'assistant' ? last.id : null
	const lastAssistantId = last?.role === 'assistant' ? last.id : null
	const lastAssistantText = last?.role === 'assistant' ? messageText(last) : null
	useEffect(() => {
		const lastAssistantMessage =
			lastAssistantId !== null && lastAssistantText !== null
				? { id: lastAssistantId, text: lastAssistantText }
				: null
		const { announcement: nextAnnouncement, state } = deriveNextChatAnnouncement(
			announcementStateRef.current,
			{
				streamingReplyId,
				lastAssistantMessage,
				shownError: visibleErrorText,
				agentName,
			},
		)
		announcementStateRef.current = state
		if (nextAnnouncement) setAnnouncement(nextAnnouncement)
	}, [agentName, lastAssistantId, lastAssistantText, streamingReplyId, visibleErrorText])
	return announcement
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
				const messageSpeech =
					speech.supported && message.role === 'assistant'
						? {
								speaking: speech.speakingId === message.id,
								onToggle: (text: string) => speech.toggle(message.id, text),
							}
						: undefined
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
						speech={messageSpeech}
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
	speech: ReturnType<typeof useReadAloud>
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
				{busy && (isRecovering || awaitingOutput(last)) && (
					<Shimmer className="text-sm" duration={1.5}>
						{shimmerText}
					</Shimmer>
				)}
			</ConversationContent>
			<ConversationScrollButton />
		</Conversation>
	)
}

function useCancelQueuedMessage(agent: HareAgent) {
	const [isPending, setIsPending] = useState(false)
	const cancel = useCallback(
		async (messageId: string) => {
			setIsPending(true)
			try {
				const cancelled = await agent.stub.cancelQueued(messageId)
				if (!cancelled) toast.info('That message has already started')
			} catch (err) {
				toast.error(err instanceof Error ? err.message : 'Could not cancel queued message')
			} finally {
				setIsPending(false)
			}
		},
		[agent],
	)
	return { isPending, cancel }
}

export function Chat({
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
	const toolEvents = useAgentToolEvents({ agent })
	const getRunsForToolCall = useCallback(
		(toolCallId: string) => toolEvents.getRunsForToolCall(toolCallId),
		[toolEvents],
	)
	const { getAsyncRunsForToolCall, cancelAsyncTool } = useAsyncToolRuns()
	const settings = useHareSettings()
	const models = settings?.models ?? []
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

	const last = shown.filter((m) => !queued.has(m.id)).at(-1)
	const { data: turns } = useQuery({
		...callQuery(hare, 'getTurns', 1),
		enabled: !busy,
		staleTime: 0,
	})
	const answeredBy = turns?.[0]?.answeredBy
	const charged = turns?.[0]?.costMicroUsd
	const modelLabel = (id: string) => models.find((m) => m.id === id)?.label ?? id
	const activeModelId = answeredBy ?? settings?.agent?.model
	const contextWindow = models.find((m) => m.id === activeModelId)?.contextWindow ?? null
	const estimatedTokens = estimateContextTokens(recent)
	const queuedMessages = shown.filter((m) => queued.has(m.id))
	const cancelQueued = useCancelQueuedMessage(agent)
	const retry = () => void regenerate()
	const stop = () => void agent.stub.stopReply()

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
				answeredByLabel={answeredBy ? modelLabel(answeredBy) : undefined}
				charged={charged}
				isFetchingHistory={isFetchingHistory}
				atStart={atStart}
				showEmpty={showEmpty}
				error={error}
				showError={errorVisibility.showError}
				errorText={errorText}
				onSendStarter={(text) => void sendMessage({ text })}
				onLoadOlder={() => void loadOlder()}
				onRetry={retry}
				speech={speech}
				onApprovalResponse={addToolApprovalResponse}
				getRunsForToolCall={getRunsForToolCall}
				getAsyncRunsForToolCall={getAsyncRunsForToolCall}
				onCancelAsyncTool={cancelAsyncTool}
			/>
			<ElicitationPrompts />
			<PostTurnErrorsNotice />
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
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
						<Button size="xs" variant="ghost" onClick={speech.stop} aria-label="Stop reading aloud">
							<SquareIcon className="size-3" /> Stop
						</Button>
					</div>
				)}
				<ChatSlashMenu
					matches={slash.slashMatches}
					activeIndex={slash.activeSlashIndex}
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
	)
}

const noopSubscribe = () => () => {}

/** Free browser speechSynthesis reader; speaks one assistant message at a time. */
function useReadAloud() {
	const supported = useSyncExternalStore(noopSubscribe, isSpeechSynthesisSupported, () => false)
	const [speakingId, setSpeakingId] = useState<string | null>(null)
	const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null)

	const stop = useCallback(() => {
		if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
			window.speechSynthesis.cancel()
		}
		utteranceRef.current = null
		setSpeakingId(null)
	}, [])

	const toggle = useCallback(
		(messageId: string, text: string) => {
			if (!supported) return
			if (speakingId === messageId) {
				stop()
				return
			}
			const trimmed = text.trim()
			if (!trimmed) return
			window.speechSynthesis.cancel()
			const utterance = new SpeechSynthesisUtterance(trimmed)
			utterance.onend = () => {
				if (utteranceRef.current === utterance) {
					utteranceRef.current = null
					setSpeakingId(null)
				}
			}
			utterance.onerror = () => {
				if (utteranceRef.current === utterance) {
					utteranceRef.current = null
					setSpeakingId(null)
				}
			}
			utteranceRef.current = utterance
			setSpeakingId(messageId)
			window.speechSynthesis.speak(utterance)
		},
		[supported, speakingId, stop],
	)

	useEffect(() => stop, [stop])

	return { supported, speakingId, toggle, stop }
}

/** Ids of the messages waiting behind the reply in progress, as the agent's message frames name them. */
function useQueuedMessageIds(agent: HareAgent) {
	const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const queued = queuedIdsFromFrame(event.data)
			if (queued) setIds(new Set(queued))
		}
		agent.addEventListener('message', onMessage)
		return () => agent.removeEventListener('message', onMessage)
	}, [agent])
	return ids
}

/** When the shown messages were written, by id; refreshed whenever no reply is streaming. */
function useMessageTimes(shown: readonly UIMessage[], busy: boolean) {
	const ids = shown.map((m) => m.id)
	const { data = {} } = useQuery({
		...callQuery(useHareAgent(), 'getMessageTimes', ids),
		enabled: !busy && ids.length > 0,
		staleTime: 0,
		placeholderData: keepPreviousData,
	})
	return data
}

function Note({ children }: { children: React.ReactNode }) {
	return <p className="text-center text-muted-foreground text-xs">{children}</p>
}

function ComposerSubmitButton({
	hasText,
	connected,
	uploading,
}: {
	hasText: boolean
	connected: boolean
	uploading: boolean
}) {
	const attachments = usePromptInputAttachments()
	return (
		<PromptInputSubmit
			status={uploading ? 'submitted' : undefined}
			disabled={(!hasText && attachments.files.length === 0) || !connected || uploading}
		/>
	)
}

function ChatToolPartCard({
	part,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const title = part.type === 'dynamic-tool' ? toolTitle(part.toolName) : toolTitle(part.type)
	const approval = part.approval
	const runs = getRunsForToolCall(part.toolCallId)
	const asyncRuns = getAsyncRunsForToolCall(part.toolCallId)
	const code = codeRun(part)
	const badge = toolBadgeState(part)
	return (
		<ToolCard
			needsAttention={
				part.state === 'approval-requested' ||
				runs.some((r) => r.status === 'running') ||
				asyncRuns.some((r) => r.status === 'running')
			}
		>
			{part.type === 'dynamic-tool' ? (
				<ToolHeader type={part.type} state={badge} toolName={part.toolName} title={title} />
			) : (
				<ToolHeader type={part.type} state={badge} title={title} />
			)}
			{code?.status === 'paused' && <PausedCodeRun executionId={code.executionId} />}
			<ToolContent>
				<ToolInput input={part.input} />
				{runs.map((run) => (
					<SubAgentRunRow key={run.runId} run={run} />
				))}
				{asyncRuns.map((run) => (
					<BackgroundRunRow key={run.handleId} run={run} onCancel={onCancelAsyncTool} />
				))}
				{approval && (
					<Confirmation approval={approval} state={part.state}>
						<ConfirmationTitle>
							<ConfirmationRequest>Allow {title} to run?</ConfirmationRequest>
							<ConfirmationAccepted>Approved</ConfirmationAccepted>
							<ConfirmationRejected>Denied</ConfirmationRejected>
						</ConfirmationTitle>
						<ConfirmationActions>
							<ConfirmationAction
								variant="outline"
								onClick={() => onApprovalResponse({ id: approval.id, approved: false })}
							>
								Deny
							</ConfirmationAction>
							<ConfirmationAction
								variant="default"
								onClick={() => onApprovalResponse({ id: approval.id, approved: true })}
							>
								Approve
							</ConfirmationAction>
						</ConfirmationActions>
					</Confirmation>
				)}
				{code?.status !== 'paused' && (
					<>
						<ToolOutput output={part.output} errorText={part.errorText} />
						<VaultedToolOutputControl output={part.output} />
					</>
				)}
			</ToolContent>
		</ToolCard>
	)
}

function ChatActivityBlock({
	messageId,
	totalParts,
	entries,
	streaming,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	messageId: string
	totalParts: number
	entries: Extract<ReturnType<typeof groupMessageParts>[number], { kind: 'activity' }>['entries']
	streaming: boolean
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const reasoningCount = entries.filter((e) => isReasoningUIPart(e.part)).length
	const toolCount = entries.filter((e) => isToolUIPart(e.part)).length
	const hasRunning = entries.some(
		(e) =>
			(isReasoningUIPart(e.part) && streaming && e.index === totalParts - 1) ||
			(isToolUIPart(e.part) &&
				(getRunsForToolCall(e.part.toolCallId).some((r) => r.status === 'running') ||
					getAsyncRunsForToolCall(e.part.toolCallId).some((r) => r.status === 'running'))),
	)
	const summaryParts = [
		reasoningCount > 0 ? (hasRunning ? 'Thinking' : 'Reasoning') : null,
		toolCount > 0 ? `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}` : null,
	].filter(Boolean)
	const headerLabel = summaryParts.join(' · ') || 'Activity'
	return (
		<ChainOfThought defaultOpen={hasRunning}>
			<ChainOfThoughtHeader>{headerLabel}</ChainOfThoughtHeader>
			<ChainOfThoughtContent>
				{entries.map(({ part, index }) => {
					const key = `${messageId}-${index}`
					if (isReasoningUIPart(part)) {
						return (
							<Reasoning key={key} isStreaming={streaming && index === totalParts - 1}>
								<ReasoningTrigger />
								<ReasoningContent>{part.text}</ReasoningContent>
							</Reasoning>
						)
					}
					if (isToolUIPart(part)) {
						return (
							<ChainOfThoughtStep
								key={key}
								icon={WrenchIcon}
								label={
									<ChatToolPartCard
										part={part}
										onApprovalResponse={onApprovalResponse}
										getRunsForToolCall={getRunsForToolCall}
										getAsyncRunsForToolCall={getAsyncRunsForToolCall}
										onCancelAsyncTool={onCancelAsyncTool}
									/>
								}
								status={
									part.state === 'output-available' || part.state === 'output-error'
										? 'complete'
										: 'active'
								}
							/>
						)
					}
					if (part.type === 'data-agent-progress') {
						const data = (
							part as { data?: { message?: string; phase?: string; fraction?: number } }
						).data
						const text =
							[
								data?.phase,
								data?.message,
								typeof data?.fraction === 'number'
									? `${Math.round(data.fraction * 100)}%`
									: undefined,
							]
								.filter(Boolean)
								.join(' · ') || 'Working…'
						return <ChainOfThoughtStep key={key} label={text} status="active" />
					}
					return null
				})}
			</ChainOfThoughtContent>
		</ChainOfThought>
	)
}

function ChatMessageSources({
	messageId,
	sourceParts,
}: {
	messageId: string
	sourceParts: ReadonlyArray<
		Extract<UIMessage['parts'][number], { type: 'source-url' | 'source-document' }>
	>
}) {
	if (sourceParts.length === 0) return null
	return (
		<div className="mt-2 space-y-2">
			<div className="flex flex-wrap items-center gap-1">
				{sourceParts.map((part) => {
					const url = part.type === 'source-url' ? part.url : undefined
					const title = part.title ?? url ?? 'Source'
					if (!url) return null
					return (
						<InlineCitation key={`${messageId}-cite-${part.sourceId || url}`}>
							<InlineCitationCard>
								<InlineCitationCardTrigger sources={[url]} />
								<InlineCitationCardBody>
									<div className="p-3">
										<InlineCitationSource title={title} url={url} />
									</div>
								</InlineCitationCardBody>
							</InlineCitationCard>
						</InlineCitation>
					)
				})}
			</div>
			<Sources className="mb-0">
				<SourcesTrigger count={sourceParts.length} />
				<SourcesContent>
					{sourceParts.map((part) => {
						const url = part.type === 'source-url' ? part.url : undefined
						const title = part.title ?? url ?? 'Source'
						return (
							<Source
								key={`${messageId}-source-${part.sourceId || url || title}`}
								href={url}
								title={title}
							/>
						)
					})}
				</SourcesContent>
			</Sources>
		</div>
	)
}

function ChatMessageBlock({
	block,
	message,
	streaming,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	block: ReturnType<typeof groupMessageParts>[number]
	message: UIMessage
	streaming: boolean
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	if (block.kind === 'activity') {
		return (
			<ChatActivityBlock
				messageId={message.id}
				totalParts={message.parts.length}
				entries={block.entries}
				streaming={streaming}
				onApprovalResponse={onApprovalResponse}
				getRunsForToolCall={getRunsForToolCall}
				getAsyncRunsForToolCall={getAsyncRunsForToolCall}
				onCancelAsyncTool={onCancelAsyncTool}
			/>
		)
	}
	if (block.kind === 'files') {
		return (
			<MessageFileAttachments
				messageId={message.id}
				entries={block.entries}
				alignEnd={message.role === 'user'}
			/>
		)
	}
	const { part } = block.entry
	if (part.type === 'text') {
		return message.role === 'user' ? (
			<p className="whitespace-pre-wrap break-words">{part.text}</p>
		) : (
			<MessageResponse>{part.text}</MessageResponse>
		)
	}
	if (isToolUIPart(part)) {
		return (
			<ChatToolPartCard
				part={part}
				onApprovalResponse={onApprovalResponse}
				getRunsForToolCall={getRunsForToolCall}
				getAsyncRunsForToolCall={getAsyncRunsForToolCall}
				onCancelAsyncTool={onCancelAsyncTool}
			/>
		)
	}
	return <p className="text-muted-foreground text-xs">Not shown here: {part.type}</p>
}

/** A turn: text, the model's reasoning, its tool calls, and a line for any part the chat does not know. */
function ChatMessage({
	message,
	conversationId,
	streaming,
	queued,
	time,
	agentTimezone,
	answeredBy,
	charged,
	onRetry,
	speech,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	message: UIMessage
	/** The thread the message belongs to (the agent id for agent threads). */
	conversationId: string
	/** The newest message while the model is still writing it. */
	streaming: boolean
	/** Sent mid-reply and still waiting for its turn. */
	queued: boolean
	/** When it was stored, in epoch milliseconds; unknown while it streams. */
	time?: number
	/** The agent's configured IANA timezone, shown in the time tooltip when it differs from the viewer's. */
	agentTimezone?: string
	/** The model that answered, on the newest reply. */
	answeredBy?: string
	/** What the newest reply's turn was charged, in micro-USD (markup included). */
	charged?: number
	/** Answers the question again; offered on the newest reply once it is done. */
	onRetry?: () => void
	/** Browser speechSynthesis toggle for assistant messages when supported. */
	speech?: { speaking: boolean; onToggle: (text: string) => void }
	/** Responds to a pending tool approval request. */
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	/** Live/retained sub-agent runs keyed by parent tool call id. */
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	/** Live/persisted background tool runs keyed by parent tool call id. */
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const text = messageText(message)
	const sourceParts =
		message.role === 'assistant'
			? message.parts.filter(
					(part): part is Extract<typeof part, { type: 'source-url' | 'source-document' }> =>
						part.type === 'source-url' || part.type === 'source-document',
				)
			: []
	const displayBlocks = groupMessageParts(message)

	return (
		<Message from={message.role}>
			<MessageContent>
				{displayBlocks.map((block) => (
					<ChatMessageBlock
						key={block.kind === 'part' ? `${message.id}-${block.entry.index}` : block.id}
						block={block}
						message={message}
						streaming={streaming}
						onApprovalResponse={onApprovalResponse}
						getRunsForToolCall={getRunsForToolCall}
						getAsyncRunsForToolCall={getAsyncRunsForToolCall}
						onCancelAsyncTool={onCancelAsyncTool}
					/>
				))}
				<ChatMessageSources messageId={message.id} sourceParts={sourceParts} />
			</MessageContent>
			{queued && <QueuedNote messageId={message.id} />}
			{!streaming && !queued && (
				<MessageActions className={message.role === 'user' ? 'flex-wrap justify-end' : 'flex-wrap'}>
					{text && <CopyAction text={text} />}
					{text && speech && (
						<MessageAction
							tooltip={speech.speaking ? 'Stop reading' : 'Read aloud'}
							aria-pressed={speech.speaking}
							onClick={() => speech.onToggle(text)}
						>
							{speech.speaking ? <SquareIcon /> : <Volume2Icon />}
						</MessageAction>
					)}
					{onRetry && (
						<MessageAction tooltip="Retry" onClick={onRetry}>
							<RefreshCwIcon />
						</MessageAction>
					)}
					<ReportMessageAction messageId={message.id} conversationId={conversationId} />
					{time !== undefined && <MessageTime time={time} agentTimezone={agentTimezone} />}
					{answeredBy && (
						<span className="max-w-full truncate px-1 text-muted-foreground text-xs">
							{answeredBy}
						</span>
					)}
					{charged !== undefined && (
						<span className="px-1 text-muted-foreground text-xs" title="Charged for this turn">
							{formatMicroUsd(charged)}
						</span>
					)}
				</MessageActions>
			)}
		</Message>
	)
}

/**
 * A tool call's card. It opens when something in it starts to need the reader, which can be after it first
 * showed: a call streams in before its approval request does. It never closes by itself.
 */
function ToolCard({ needsAttention, ...props }: ToolProps & { needsAttention: boolean }) {
	const [state, setState] = useState(() => ({ open: needsAttention, needed: needsAttention }))
	if (state.needed !== needsAttention) {
		setState({ open: needsAttention ? true : state.open, needed: needsAttention })
	}
	return (
		<Tool
			open={state.open}
			onOpenChange={(next) => setState((prev) => ({ ...prev, open: next }))}
			{...props}
		/>
	)
}

/** Status, live progress, and outcome of a sub-agent run attached to a parent tool call. */
function SubAgentRunRow({ run }: { run: AgentToolRun }) {
	const name = typeof run.display?.name === 'string' ? run.display.name : run.agentType
	const progressText = [
		run.progress?.phase,
		run.progress?.message,
		typeof run.progress?.fraction === 'number'
			? `${Math.round(run.progress.fraction * 100)}%`
			: undefined,
	]
		.filter(Boolean)
		.join(' · ')
	return (
		<Task defaultOpen={run.status === 'running' || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={name}>
				<div className="flex w-full cursor-pointer items-center gap-2 text-xs">
					<span className="font-medium">{name}</span>
					<Badge
						variant={
							run.status === 'error' || run.status === 'interrupted' ? 'destructive' : 'secondary'
						}
					>
						{run.status === 'running' && <Spinner className="mr-1 size-3" />}
						{run.status}
						{run.reason ? ` (${run.reason})` : ''}
					</Badge>
				</div>
			</TaskTrigger>
			<TaskContent className="mt-1">
				{progressText && <TaskItem className="text-xs">{progressText}</TaskItem>}
				{run.error && (
					<TaskItem className="break-words text-destructive text-xs">{run.error}</TaskItem>
				)}
				{run.status === 'completed' && run.summary && (
					<TaskItem className="whitespace-pre-wrap break-words text-xs">{run.summary}</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
}

function formatElapsedDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000))
	const minutes = Math.floor(totalSeconds / 60)
	const seconds = totalSeconds % 60
	return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

/** Status, elapsed timer, cancel action, and late result/error of a background tool run (`#706`). */
function BackgroundRunRow({
	run,
	onCancel,
}: {
	run: AsyncToolRunInfo
	onCancel: (handleId: string) => Promise<unknown>
}) {
	const [now, setNow] = useState(() => Date.now())
	const [cancelling, setCancelling] = useState(false)
	useEffect(() => {
		if (run.status !== 'running') return
		const timer = setInterval(() => setNow(Date.now()), 1000)
		return () => clearInterval(timer)
	}, [run.status])
	const elapsed = formatElapsedDuration((run.endedAt ?? now) - run.startedAt)
	const isError =
		run.status === 'failed' || run.status === 'timed_out' || run.status === 'cancelled'
	return (
		<Task defaultOpen={run.status === 'running' || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={run.toolName}>
				<div className="flex w-full cursor-pointer items-center justify-between gap-2 text-xs">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate font-medium">{run.toolName}</span>
						<Badge variant={isError ? 'destructive' : 'secondary'}>
							{run.status === 'running' && <Spinner className="mr-1 size-3" />}
							{run.status}
						</Badge>
						<span className="text-muted-foreground tabular-nums">{elapsed}</span>
					</div>
					{run.status === 'running' && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={cancelling}
							onClick={(e) => {
								e.stopPropagation()
								setCancelling(true)
								void onCancel(run.handleId).finally(() => setCancelling(false))
							}}
						>
							<XIcon className="mr-1 size-3" />
							Cancel
						</Button>
					)}
				</div>
			</TaskTrigger>
			<TaskContent className="mt-1">
				{run.error && (
					<TaskItem className="break-words text-destructive text-xs">{run.error}</TaskItem>
				)}
				{run.status === 'completed' && run.summary && (
					<TaskItem className="whitespace-pre-wrap break-words text-xs">{run.summary}</TaskItem>
				)}
				{run.status === 'timed_out' && !run.error && (
					<TaskItem className="text-destructive text-xs">
						Timed out after reaching its budget.
					</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
}

/** Marks a message as waiting for its turn, with a way to withdraw it. */
function QueuedNote({ messageId }: { messageId: string }) {
	const { agent } = useHareAgent()
	const cancelQueued = useCancelQueuedMessage(agent)
	return (
		<div className="flex items-center justify-end gap-1">
			<Badge variant="outline">Queued</Badge>
			<Button
				variant="ghost"
				size="xs"
				disabled={cancelQueued.isPending}
				onClick={() => void cancelQueued.cancel(messageId)}
				aria-label="Cancel queued message"
			>
				<XIcon /> Cancel
			</Button>
		</div>
	)
}

/** The report control's presentation: idle, waiting on the request, and reported. */
export function ReportMessageActionView({
	pending,
	reported,
	onReport,
}: {
	pending: boolean
	reported: boolean
	onReport: () => void
}) {
	const label = pending ? 'Reporting message' : reported ? 'Message reported' : 'Report Message'
	return (
		<MessageAction
			tooltip={label}
			label={label}
			aria-label={label}
			aria-busy={pending}
			disabled={pending || reported}
			onClick={onReport}
		>
			{pending ? (
				<Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
			) : reported ? (
				<CheckIcon aria-hidden="true" />
			) : (
				<FlagIcon aria-hidden="true" />
			)}
		</MessageAction>
	)
}

function ReportMessageAction({
	messageId,
	conversationId,
}: {
	messageId: string
	conversationId: string
}) {
	const [status, setStatus] = useState<'idle' | 'pending' | 'reported'>('idle')
	const handleReport = async () => {
		setStatus('pending')
		try {
			const { v1 } = await apiClient()
			unwrap(await v1.reports.post(contentReportPayload(messageId, conversationId)))
			setStatus('reported')
			toast.success('Message reported. Thank you.')
		} catch (error) {
			setStatus('idle')
			toast.error(
				`Could not report message: ${error instanceof Error ? error.message : 'Request failed'}`,
			)
		}
	}
	return (
		<ReportMessageActionView
			pending={status === 'pending'}
			reported={status === 'reported'}
			onReport={() => void handleReport()}
		/>
	)
}

function CopyAction({ text }: { text: string }) {
	const [copied, copy] = useCopyToClipboard()
	return (
		<MessageAction
			tooltip="Copy"
			onClick={() =>
				void copy(text).then((ok) => {
					if (!ok) toast.error('Could not copy the message')
				})
			}
		>
			{copied === text ? <CheckIcon /> : <CopyIcon />}
		</MessageAction>
	)
}

/** The time a message was written in the viewer's local time; full date (and agent time if different) on hover. */
function MessageTime({ time, agentTimezone }: { time: number; agentTimezone?: string }) {
	const hydrated = useHydrated()
	const date = new Date(time)
	const viewerTimezone = useBrowserTimeZone()
	const showAgentTime =
		agentTimezone &&
		isTimeZone(agentTimezone) &&
		viewerTimezone !== undefined &&
		agentTimezone !== viewerTimezone
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<time className="px-1 text-muted-foreground text-xs" dateTime={date.toISOString()}>
					{hydrated ? formatLocalTime(date) : formatUtcTime(date)}
				</time>
			</TooltipTrigger>
			<TooltipContent>
				<div>{hydrated ? formatLocalDateTime(date) : formatUtcDateTime(date)}</div>
				{showAgentTime && <div>{formatLocalTime(date, agentTimezone)} agent time</div>}
			</TooltipContent>
		</Tooltip>
	)
}
