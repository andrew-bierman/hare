import type { AsyncToolRunInfo } from '@hare/definition'
import { formatMicroUsd, isTimeZone } from '@hare/kit/browser'
import { isToolUIPart, type UIMessage } from 'ai'
import {
	CheckIcon,
	CopyIcon,
	FlagIcon,
	MoreHorizontalIcon,
	RefreshCwIcon,
	SquareIcon,
	Volume2Icon,
	XIcon,
} from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useCopyToClipboard } from 'usehooks-ts'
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
import { Source, Sources, SourcesContent, SourcesTrigger } from '@/components/ai-elements/sources'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { MessageFileAttachments } from '@/components/chat-attachments'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { apiClient, unwrap } from '@/lib/api-client'
import { contentReportPayload, groupMessageParts, messageText } from '@/lib/chat-view'
import { useHareAgent } from '@/lib/hare-chat'
import {
	formatLocalDateTime,
	formatLocalTime,
	formatUtcDateTime,
	useBrowserTimeZone,
	useHydrated,
} from '@/lib/local-time'
import { plainError } from '@/lib/plain-error'
import { cn } from '@/lib/utils'
import { type AgentToolRun, ChatActivityBlock } from './chat-activity'
import { useCancelQueuedMessage } from './chat-hooks'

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
						<InlineCitation
							key={`${messageId}-cite-${part.sourceId || url}`}
							className="inline-flex min-w-0 max-w-full"
						>
							<InlineCitationCard>
								<InlineCitationCardTrigger
									sources={[url]}
									className="ml-0 h-auto max-w-full shrink"
								/>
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
			<MessageResponse animated isAnimating={streaming}>
				{part.text}
			</MessageResponse>
		)
	}
	if (isToolUIPart(part)) {
		return (
			<ChatActivityBlock
				messageId={message.id}
				totalParts={message.parts.length}
				entries={[block.entry]}
				streaming={streaming}
				onApprovalResponse={onApprovalResponse}
				getRunsForToolCall={getRunsForToolCall}
				getAsyncRunsForToolCall={getAsyncRunsForToolCall}
				onCancelAsyncTool={onCancelAsyncTool}
			/>
		)
	}
	return <p className="text-muted-foreground text-xs">Not shown here: {part.type}</p>
}

/** The background task a message carries the result of, as `onTaskFinished` tags it. */
function taskResult(message: UIMessage) {
	const metadata = message.metadata as
		{ source?: unknown; name?: unknown; status?: unknown } | undefined
	if (metadata?.source !== 'task') return undefined
	return { name: String(metadata.name), status: String(metadata.status) }
}

/** A finished background task: not something the member typed, so not a bubble of theirs. */
export function TaskResultCard({
	id,
	task,
	text,
}: {
	id: string
	task: { name: string; status: string }
	text: string
}) {
	const failed = task.status === 'error' || task.status === 'interrupted'
	// The first paragraph is the line the model reads ("Background task ... finished:").
	const body = text.split('\n\n').slice(1).join('\n\n')
	const outcome =
		task.status === 'completed' ? 'finished' : task.status === 'aborted' ? 'stopped' : 'failed'
	return (
		<Task
			data-message-id={id}
			defaultOpen={failed}
			className="w-full rounded-lg border bg-muted/20 px-3 py-2"
		>
			<TaskTrigger title={`${task.name} ${outcome}`} />
			<TaskContent className="mt-2">
				{failed ? (
					<TaskItem className="flex flex-col items-start gap-1">
						<span className="text-destructive">{plainError(body || text)}</span>
						<Collapsible className="w-full">
							<CollapsibleTrigger asChild>
								<Button size="xs" variant="link" className="h-auto px-0">
									Details
								</Button>
							</CollapsibleTrigger>
							<CollapsibleContent className="mt-1 text-xs wrap-anywhere">
								<MessageResponse>{body || text}</MessageResponse>
							</CollapsibleContent>
						</Collapsible>
					</TaskItem>
				) : (
					<TaskItem className="break-words">
						<MessageResponse>{body || text}</MessageResponse>
					</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
}

/** A turn: text, the model's reasoning, its tool calls, and a line for any part the chat does not know. */
export const ChatMessage = memo(function ChatMessage({
	message,
	conversationId,
	streaming,
	queued,
	time,
	agentTimezone,
	answeredBy,
	charged,
	onRetry,
	speechSupported = false,
	speaking = false,
	onToggleSpeech,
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
	/** Whether browser speechSynthesis is available for assistant messages. */
	speechSupported?: boolean
	/** Whether this message is currently being read aloud. */
	speaking?: boolean
	/** Toggles browser speechSynthesis for an assistant message. */
	onToggleSpeech?: (messageId: string, text: string) => void
	/** Responds to a pending tool approval request. */
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	/** Live/retained sub-agent runs keyed by parent tool call id. */
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	/** Live/persisted background tool runs keyed by parent tool call id. */
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const text = useMemo(() => messageText(message), [message])
	const sourceParts = useMemo(
		() =>
			message.role === 'assistant'
				? message.parts.filter(
						(part): part is Extract<typeof part, { type: 'source-url' | 'source-document' }> =>
							part.type === 'source-url' || part.type === 'source-document',
					)
				: [],
		[message],
	)
	const displayBlocks = useMemo(() => groupMessageParts(message), [message])
	const task = taskResult(message)
	if (task) return <TaskResultCard task={task} text={text} id={message.id} />

	return (
		<Message from={message.role} data-message-id={message.id}>
			{/* Upstream sizes content to fit, which squeezes tables and code into a narrow box. */}
			<MessageContent className="group-[.is-assistant]:w-full">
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
				<MessageActions
					className={cn(
						'transition-opacity',
						message.role === 'user' && 'justify-end',
						// Only the newest reply keeps its actions in view; touch screens cannot hover.
						!onRetry &&
							'[@media(hover:hover)]:opacity-0 focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100',
					)}
				>
					{text && <CopyAction text={text} />}
					{onRetry && (
						<MessageAction tooltip="Retry" className="touch-target" onClick={onRetry}>
							<RefreshCwIcon />
						</MessageAction>
					)}
					<MessageMenu
						messageId={message.id}
						conversationId={conversationId}
						time={time}
						agentTimezone={agentTimezone}
						answeredBy={answeredBy}
						charged={charged}
						speaking={speaking}
						onReadAloud={
							text && speechSupported && onToggleSpeech && message.role === 'assistant'
								? () => onToggleSpeech(message.id, text)
								: undefined
						}
					/>
				</MessageActions>
			)}
		</Message>
	)
})

export function QueuedNote({ messageId }: { messageId: string }) {
	const { agent } = useHareAgent()
	const cancelQueued = useCancelQueuedMessage(agent)
	return (
		<div className="flex items-center justify-end gap-1">
			<Badge variant="outline">Queued</Badge>
			<Button
				variant="ghost"
				size="xs"
				className="touch-target"
				disabled={cancelQueued.isPending}
				onClick={() => void cancelQueued.cancel(messageId)}
				aria-label="Cancel queued message"
			>
				<XIcon /> Cancel
			</Button>
		</div>
	)
}

/** The report item's words and state: idle, waiting on the request, and reported. */
export function reportAction({ pending, reported }: { pending: boolean; reported: boolean }) {
	const label = pending ? 'Reporting message' : reported ? 'Message reported' : 'Report Message'
	return { label, busy: pending, disabled: pending || reported }
}

function useReportMessage({
	messageId,
	conversationId,
}: {
	messageId: string
	conversationId: string
}) {
	const [status, setStatus] = useState<'idle' | 'pending' | 'reported'>('idle')
	const report = async () => {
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
	const action = reportAction({ pending: status === 'pending', reported: status === 'reported' })
	return { ...action, reported: status === 'reported', report }
}

/** Everything about a message that is not needed to read it or answer it. */
function MessageMenu({
	messageId,
	conversationId,
	time,
	agentTimezone,
	answeredBy,
	charged,
	speaking,
	onReadAloud,
}: {
	messageId: string
	conversationId: string
	time: number | undefined
	agentTimezone: string | undefined
	answeredBy: string | undefined
	charged: number | undefined
	speaking: boolean
	onReadAloud: (() => void) | undefined
}) {
	const report = useReportMessage({ messageId, conversationId })
	const hasDetails = time !== undefined || answeredBy !== undefined || charged !== undefined
	return (
		<DropdownMenu modal={false}>
			<DropdownMenuTrigger asChild>
				<MessageAction label="More" aria-label="More" className="touch-target">
					<MoreHorizontalIcon />
				</MessageAction>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				className="min-w-52 max-w-[calc(100vw-2rem)] wrap-anywhere"
			>
				{onReadAloud && (
					<DropdownMenuItem onSelect={onReadAloud}>
						{speaking ? <SquareIcon /> : <Volume2Icon />}
						{speaking ? 'Stop reading' : 'Read aloud'}
					</DropdownMenuItem>
				)}
				<DropdownMenuItem
					disabled={report.disabled}
					aria-busy={report.busy}
					onSelect={(event) => {
						event.preventDefault()
						void report.report()
					}}
				>
					{report.busy ? <Spinner /> : report.reported ? <CheckIcon /> : <FlagIcon />}
					{report.label}
				</DropdownMenuItem>
				{hasDetails && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="flex flex-col gap-0.5 font-normal text-muted-foreground text-xs">
							{time !== undefined && <MessageTime time={time} agentTimezone={agentTimezone} />}
							{answeredBy && <span>Answered by {answeredBy}</span>}
							{charged !== undefined && (
								<span title="Charged for this turn">Cost {formatMicroUsd(charged)}</span>
							)}
						</DropdownMenuLabel>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

function CopyAction({ text }: { text: string }) {
	const [copied, copy] = useCopyToClipboard()
	return (
		<MessageAction
			tooltip="Copy"
			className="touch-target"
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

/** When a message was written, in the viewer's local time, and in the agent's when that differs. */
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
		<>
			<time dateTime={date.toISOString()}>
				{hydrated ? formatLocalDateTime(date) : formatUtcDateTime(date)}
			</time>
			{showAgentTime && <span>{formatLocalTime(date, agentTimezone)} agent time</span>}
		</>
	)
}
