import type { AsyncToolRunInfo } from '@hare/definition'
import { formatMicroUsd, isTimeZone } from '@hare/kit/browser'
import type { UIMessage } from 'ai'
import {
	CheckIcon,
	CopyIcon,
	FlagIcon,
	Loader2Icon,
	RefreshCwIcon,
	SquareIcon,
	Volume2Icon,
	XIcon,
} from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
	Message,
	MessageAction,
	MessageActions,
	MessageContent,
	MessageResponse,
} from '@/components/ai-elements/message'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { apiClient, unwrap } from '@/lib/api-client'
import {
	contentReportPayload,
	groupMessageParts,
	type MessageDisplayBlock,
	messageText,
} from '@/lib/chat-view'
import { useHareAgent } from '@/lib/hare-chat'
import {
	formatLocalDateTime,
	formatLocalTime,
	formatUtcDateTime,
	formatUtcTime,
	useBrowserTimeZone,
	useHydrated,
} from '@/lib/local-time'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import type { AgentToolRun } from './chat-activity'
import { useCancelQueuedMessage } from './chat-hooks'
import {
	areMessageBlockPropsEqual,
	ChatMessageBlock,
	type ChatMessageBlockProps,
	ChatMessageSources,
	type MessageSourcePart,
} from './chat-message-blocks'

export { areMessageBlockPropsEqual, type ChatMessageBlockProps }

const EMPTY_SOURCE_PARTS: readonly MessageSourcePart[] = []
const EMPTY_DISPLAY_BLOCKS: readonly MessageDisplayBlock[] = []

/** The background task a message carries the result of, as `onTaskFinished` tags it. */
function taskResult(message: UIMessage) {
	const metadata = message.metadata as
		{ source?: unknown; name?: unknown; status?: unknown } | undefined
	if (metadata?.source !== 'task') return undefined
	return { name: String(metadata.name), status: String(metadata.status) }
}

/** A finished background task: not something the member typed, so not a bubble of theirs. */
export const TaskResultCard = memo(function TaskResultCard({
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
	const sep = text.indexOf('\n\n')
	const body = sep >= 0 ? text.slice(sep + 2) : ''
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
				<TaskItem className={failed ? 'break-words text-destructive' : 'break-words'}>
					<MessageResponse>{body || text}</MessageResponse>
				</TaskItem>
			</TaskContent>
		</Task>
	)
})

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
	const task = useMemo(() => taskResult(message), [message])
	// MessageActions (Copy / Read aloud) are hidden while streaming or queued, so skip scanning parts
	// on every streamed token chunk unless this message is a completed background task card.
	const text = useMemo(
		() => (task !== undefined || (!streaming && !queued) ? messageText(message) : ''),
		[message, queued, streaming, task],
	)
	const sourceParts = useMemo(() => {
		if (task !== undefined || message.role !== 'assistant') return EMPTY_SOURCE_PARTS
		let found: MessageSourcePart[] | null = null
		for (const part of message.parts) {
			if (part.type === 'source-url' || part.type === 'source-document') {
				if (found === null) found = []
				found.push(part)
			}
		}
		return found ?? EMPTY_SOURCE_PARTS
	}, [message, task])
	const displayBlocks = useMemo(
		() => (task !== undefined ? EMPTY_DISPLAY_BLOCKS : groupMessageParts(message)),
		[message, task],
	)
	if (task) return <TaskResultCard task={task} text={text} id={message.id} />

	return (
		<Message from={message.role} data-message-id={message.id}>
			<MessageContent>
				{displayBlocks.map((block) => (
					<ChatMessageBlock
						key={block.kind === 'part' ? `${message.id}-${block.entry.index}` : block.id}
						block={block}
						messageId={message.id}
						role={message.role}
						totalParts={message.parts.length}
						streaming={streaming}
						onApprovalResponse={onApprovalResponse}
						getRunsForToolCall={getRunsForToolCall}
						getAsyncRunsForToolCall={getAsyncRunsForToolCall}
						onCancelAsyncTool={onCancelAsyncTool}
					/>
				))}
				{sourceParts.length > 0 && (
					<ChatMessageSources messageId={message.id} sourceParts={sourceParts} />
				)}
			</MessageContent>
			{queued && <QueuedNote messageId={message.id} />}
			{!streaming && !queued && (
				<MessageActions className={message.role === 'user' ? 'flex-wrap justify-end' : 'flex-wrap'}>
					{text && <CopyAction text={text} />}
					{text && speechSupported && onToggleSpeech && message.role === 'assistant' && (
						<MessageAction
							tooltip={speaking ? 'Stop reading' : 'Read aloud'}
							aria-pressed={speaking}
							onClick={() => onToggleSpeech(message.id, text)}
						>
							{speaking ? <SquareIcon /> : <Volume2Icon />}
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
						<span
							className="px-1 text-muted-foreground text-xs"
							title="Charged for this turn"
							aria-label={`Charged ${formatMicroUsd(charged)} for this turn`}
						>
							{formatMicroUsd(charged)}
						</span>
					)}
				</MessageActions>
			)}
		</Message>
	)
})

/**
 * A tool call's card. It opens when something in it starts to need the reader, which can be after it first
 * showed: a call streams in before its approval request does. It never closes by itself.
 */

export const QueuedNote = memo(function QueuedNote({ messageId }: { messageId: string }) {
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
})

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

const ReportMessageAction = memo(function ReportMessageAction({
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
})

const CopyAction = memo(function CopyAction({ text }: { text: string }) {
	const { copied, copy } = useCopyFeedback()
	return (
		<MessageAction
			tooltip={copied ? 'Copied' : 'Copy'}
			onClick={() =>
				void copy(text, {
					errorMessage: 'Could not copy the message',
				})
			}
		>
			{copied ? <CheckIcon /> : <CopyIcon />}
		</MessageAction>
	)
})

/** The time a message was written in the viewer's local time; full date (and agent time if different) on hover. */
const MessageTime = memo(function MessageTime({
	time,
	agentTimezone,
}: {
	time: number
	agentTimezone?: string
}) {
	const hydrated = useHydrated()
	const date = useMemo(() => new Date(time), [time])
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
})
