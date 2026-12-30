import type { useAgentChat } from '@cloudflare/think/react'
import {
	CHAT_FILE_ACCEPT,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
} from '@hare/kit/browser'
import type { UIMessage } from 'ai'
import { ClockIcon, HistoryIcon, RotateCcwIcon, SquareIcon, XIcon } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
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
	PromptInput,
	PromptInputButton,
	PromptInputCommand,
	PromptInputCommandGroup,
	PromptInputCommandItem,
	PromptInputCommandList,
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
import { SpeechInput } from '@/components/ai-elements/speech-input'
import { ComposerAttachButton, ComposerAttachmentsHeader } from '@/components/chat-attachments'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { joinTranscript } from '@/lib/browser-speech'
import { formatSlashMenuHeading, summarizeComposerDraft } from '@/lib/chat-composer-ux'
import { messageText } from '@/lib/chat-view'
import { uploadFilePart } from '@/lib/files'
import {
	INITIAL_PROMPT_HISTORY_CURSOR,
	isCaretOnFirstLine,
	isCaretOnLastLine,
	type PromptHistoryCursor,
	readPromptHistory,
	recordPromptHistory,
	stepPromptHistory,
} from '@/lib/prompt-history'

export const ChatQueuedMessages = memo(function ChatQueuedMessages({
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
})

/**
 * Saved skills matching a leading `/`. Focus stays in the message box, which owns the arrow keys, so the
 * highlighted row is controlled from there and hovering reports back.
 */
export const ChatSlashMenu = memo(function ChatSlashMenu({
	matches,
	activeIndex,
	onActiveIndexChange,
	onSelect,
}: {
	matches: ReadonlyArray<{ slug: string; command: string; title: string; description: string }>
	activeIndex: number
	onActiveIndexChange: (index: number) => void
	onSelect: (slug: string) => void
}) {
	if (matches.length === 0) return null
	return (
		<PromptInputCommand
			label="Saved skills"
			shouldFilter={false}
			value={matches[activeIndex]?.slug ?? ''}
			onValueChange={(slug) => {
				const index = matches.findIndex((skill) => skill.slug === slug)
				if (index >= 0) onActiveIndexChange(index)
			}}
			className="h-auto border shadow-sm"
			// Keeps the caret in the message box when a row is clicked.
			onMouseDown={(e) => e.preventDefault()}
		>
			<PromptInputCommandList label="Saved skills" className="max-h-48">
				<PromptInputCommandGroup heading={formatSlashMenuHeading(matches.length)}>
					{matches.map((skill) => (
						<PromptInputCommandItem key={skill.slug} value={skill.slug} onSelect={onSelect}>
							<span className="shrink-0 font-mono text-xs">{skill.command}</span>
							<span className="shrink-0 font-medium text-xs">{skill.title}</span>
							<span className="min-w-0 truncate text-muted-foreground text-xs">
								{skill.description}
							</span>
						</PromptInputCommandItem>
					))}
				</PromptInputCommandGroup>
			</PromptInputCommandList>
			<div
				className="hidden items-center justify-between gap-2 border-t bg-muted/25 px-3 py-1 text-[11px] text-muted-foreground sm:flex"
				data-slash-menu-hints
			>
				<span className="inline-flex items-center gap-1">
					<Kbd>↑</Kbd>
					<Kbd>↓</Kbd>
					<span>navigate</span>
				</span>
				<span className="inline-flex items-center gap-2">
					<span className="inline-flex items-center gap-1">
						<Kbd>Tab</Kbd>
						<span>insert</span>
					</span>
					<span className="inline-flex items-center gap-1">
						<Kbd>Esc</Kbd>
						<span>dismiss</span>
					</span>
				</span>
			</div>
		</PromptInputCommand>
	)
})

export function ChatComposer({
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
	const [historyState, setHistoryState] = useState<{
		agentId: string
		entries: string[]
		cursor: PromptHistoryCursor
	}>(() => ({
		agentId,
		entries: [],
		cursor: INITIAL_PROMPT_HISTORY_CURSOR,
	}))

	useEffect(() => {
		setHistoryState({
			agentId,
			entries: readPromptHistory(agentId),
			cursor: INITIAL_PROMPT_HISTORY_CURSOR,
		})
	}, [agentId])

	const activeHistory =
		historyState.agentId === agentId
			? historyState
			: { agentId, entries: [], cursor: INITIAL_PROMPT_HISTORY_CURSOR }
	const draftStats = useMemo(() => summarizeComposerDraft(input), [input])

	const restoreHistoryDraft = () => {
		if (activeHistory.cursor.index === null) return
		const draft = activeHistory.cursor.savedDraft
		setHistoryState((prev) => ({ ...prev, cursor: INITIAL_PROMPT_HISTORY_CURSOR }))
		setInput(draft)
	}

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

		if (
			slashMatches.length === 0 &&
			!e.metaKey &&
			!e.ctrlKey &&
			!e.altKey &&
			!e.shiftKey &&
			(e.key === 'ArrowUp' || e.key === 'ArrowDown')
		) {
			const textarea = e.currentTarget
			const direction = e.key === 'ArrowUp' ? 'older' : 'newer'
			const atBoundary =
				direction === 'older'
					? isCaretOnFirstLine(textarea.value, textarea.selectionStart, textarea.selectionEnd)
					: activeHistory.cursor.index !== null &&
						isCaretOnLastLine(textarea.value, textarea.selectionStart, textarea.selectionEnd)
			if (atBoundary) {
				const step = stepPromptHistory(
					activeHistory.entries,
					activeHistory.cursor,
					input,
					direction,
				)
				if (step) {
					e.preventDefault()
					setHistoryState((prev) => ({ ...prev, cursor: step.cursor }))
					setInput(step.nextValue)
					setSlashDismissedInput(null)
					setSlashIndex(0)
					requestAnimationFrame(() => {
						const end = step.nextValue.length
						textarea.setSelectionRange(end, end)
					})
					return
				}
			}
		}

		if (e.key === 'Escape') {
			if (activeHistory.cursor.index !== null && !busy) {
				e.preventDefault()
				restoreHistoryDraft()
				return
			}
			if (busy) {
				e.preventDefault()
				stop()
			}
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
				const recordSent = () => {
					if (!trimmed) {
						setHistoryState((prev) => ({ ...prev, cursor: INITIAL_PROMPT_HISTORY_CURSOR }))
						return
					}
					const nextEntries = recordPromptHistory(agentId, trimmed)
					setHistoryState({
						agentId,
						entries: nextEntries,
						cursor: INITIAL_PROMPT_HISTORY_CURSOR,
					})
				}
				if (files.length === 0) {
					// Sending stays open mid-reply: the agent queues the message behind it (L6).
					void sendMessage({ text: trimmed })
					recordSent()
					clearInput()
					return
				}
				setIsUploading(true)
				try {
					const uploaded = await Promise.all(
						files.map((part) => uploadFilePart({ orgId, agentId, part })),
					)
					void sendMessage(trimmed ? { text: trimmed, files: uploaded } : { files: uploaded })
					recordSent()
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
			{activeHistory.cursor.index !== null && (
				<div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1 text-muted-foreground text-xs">
					<span className="inline-flex items-center gap-1.5">
						<HistoryIcon className="size-3.5" aria-hidden="true" />
						<span>
							Prompt history {activeHistory.entries.length - activeHistory.cursor.index} of{' '}
							{activeHistory.entries.length}
						</span>
					</span>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="h-5 px-1.5 text-xs"
						onClick={restoreHistoryDraft}
					>
						<RotateCcwIcon className="size-3" aria-hidden="true" />
						Restore draft
					</Button>
				</div>
			)}
			<PromptInputTextarea
				value={input}
				onChange={(e) => {
					setInput(e.target.value)
					setSlashDismissedInput(null)
					setSlashIndex(0)
					if (activeHistory.cursor.index !== null) {
						setHistoryState((prev) => ({ ...prev, cursor: INITIAL_PROMPT_HISTORY_CURSOR }))
					}
				}}
				onKeyDown={handleKeyDown}
				placeholder={`Message ${agentName}`}
				aria-label="Message"
			/>
			<PromptInputFooter className="justify-between">
				<PromptInputTools>
					<ComposerAttachButton disabled={isUploading} />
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
					{draftStats.showIndicator && (
						<span
							className="hidden text-[11px] text-muted-foreground tabular-nums sm:inline"
							data-composer-draft-stats
						>
							~{draftStats.estimatedTokens.toLocaleString()} tok · {draftStats.lines}{' '}
							{draftStats.lines === 1 ? 'line' : 'lines'}
						</span>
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
