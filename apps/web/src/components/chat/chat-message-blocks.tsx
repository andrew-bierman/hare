// Memoized message block and citation renderers extracted from chat-message.tsx.
import type { AsyncToolRunInfo } from '@hare/definition'
import { isToolUIPart, type UIMessage } from 'ai'
import { memo, useMemo } from 'react'
import {
	InlineCitation,
	InlineCitationCard,
	InlineCitationCardBody,
	InlineCitationCardTrigger,
	InlineCitationSource,
} from '@/components/ai-elements/inline-citation'
import { MessageResponse } from '@/components/ai-elements/message'
import { Source, Sources, SourcesContent, SourcesTrigger } from '@/components/ai-elements/sources'
import { MessageFileAttachments } from '@/components/chat-attachments'
import type { MessageDisplayBlock, MessagePartEntry } from '@/lib/chat-view'
import { type AgentToolRun, ChatActivityBlock, ChatToolPartCard } from './chat-activity'

export type MessageSourcePart = Extract<
	UIMessage['parts'][number],
	{ type: 'source-url' | 'source-document' }
>

export interface ChatMessageBlockProps {
	block: MessageDisplayBlock
	messageId: string
	role: UIMessage['role']
	totalParts: number
	streaming: boolean
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}

function arePartEntriesEqual(
	prev: readonly MessagePartEntry[],
	next: readonly MessagePartEntry[],
): boolean {
	if (prev === next) return true
	if (prev.length !== next.length) return false
	for (let i = 0; i < prev.length; i++) {
		const a = prev[i]
		const b = next[i]
		if (!a || !b || a.index !== b.index || a.part !== b.part) return false
	}
	return true
}

/**
 * Structural equality for `ChatMessageBlock` props so completed activity, attachment, and tool
 * blocks skip re-rendering on every streamed token chunk even though `groupMessageParts` allocates
 * fresh wrapper objects per message update.
 */
export function areMessageBlockPropsEqual(
	prev: ChatMessageBlockProps,
	next: ChatMessageBlockProps,
): boolean {
	if (
		prev.messageId !== next.messageId ||
		prev.role !== next.role ||
		prev.streaming !== next.streaming ||
		prev.onApprovalResponse !== next.onApprovalResponse ||
		prev.getRunsForToolCall !== next.getRunsForToolCall ||
		prev.getAsyncRunsForToolCall !== next.getAsyncRunsForToolCall ||
		prev.onCancelAsyncTool !== next.onCancelAsyncTool
	) {
		return false
	}
	const a = prev.block
	const b = next.block
	if (a.kind !== b.kind) return false
	if (a.kind === 'part' && b.kind === 'part') {
		return a.entry.index === b.entry.index && a.entry.part === b.entry.part
	}
	if (a.kind === 'files' && b.kind === 'files') {
		return a.id === b.id && arePartEntriesEqual(a.entries, b.entries)
	}
	if (a.kind === 'activity' && b.kind === 'activity') {
		return (
			prev.totalParts === next.totalParts &&
			a.id === b.id &&
			arePartEntriesEqual(a.entries, b.entries)
		)
	}
	return false
}

export const ChatMessageSources = memo(function ChatMessageSources({
	messageId,
	sourceParts,
}: {
	messageId: string
	sourceParts: readonly MessageSourcePart[]
}) {
	const items = useMemo(
		() =>
			sourceParts.map((part) => {
				const url = part.type === 'source-url' ? part.url : undefined
				const title = part.title ?? url ?? 'Source'
				return {
					citeKey: `${messageId}-cite-${part.sourceId || url}`,
					sourceKey: `${messageId}-source-${part.sourceId || url || title}`,
					url,
					title,
					sources: url ? [url] : null,
				}
			}),
		[messageId, sourceParts],
	)
	if (items.length === 0) return null
	return (
		<div className="mt-2 space-y-2">
			<div className="flex flex-wrap items-center gap-1">
				{items.map((item) => {
					if (!item.url || !item.sources) return null
					return (
						<InlineCitation key={item.citeKey}>
							<InlineCitationCard>
								<InlineCitationCardTrigger sources={item.sources} />
								<InlineCitationCardBody>
									<div className="p-3">
										<InlineCitationSource title={item.title} url={item.url} />
									</div>
								</InlineCitationCardBody>
							</InlineCitationCard>
						</InlineCitation>
					)
				})}
			</div>
			<Sources className="mb-0">
				<SourcesTrigger count={items.length} />
				<SourcesContent>
					{items.map((item) => (
						<Source key={item.sourceKey} href={item.url} title={item.title} />
					))}
				</SourcesContent>
			</Sources>
		</div>
	)
})

export const ChatMessageBlock = memo(function ChatMessageBlock({
	block,
	messageId,
	role,
	totalParts,
	streaming,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: ChatMessageBlockProps) {
	if (block.kind === 'activity') {
		return (
			<ChatActivityBlock
				messageId={messageId}
				totalParts={totalParts}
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
				messageId={messageId}
				entries={block.entries}
				alignEnd={role === 'user'}
			/>
		)
	}
	const { part } = block.entry
	if (part.type === 'text') {
		return role === 'user' ? (
			<p className="whitespace-pre-wrap break-words">{part.text}</p>
		) : (
			<MessageResponse isAnimating={streaming}>{part.text}</MessageResponse>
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
}, areMessageBlockPropsEqual)
