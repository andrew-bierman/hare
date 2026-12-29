import type { useAgentChat } from '@cloudflare/think/react'
import {
	CHAT_FILE_ACCEPT,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
} from '@hare/kit/browser'
import type { UIMessage } from 'ai'
import { cn } from 'cn'
import { ClockIcon, SquareIcon, XIcon } from 'lucide-react'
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
import { ThreadSearchTrigger } from '@/components/thread-search-dialog'
import { Kbd } from '@/components/ui/kbd'
import { joinTranscript } from '@/lib/browser-speech'
import { messageText } from '@/lib/chat-view'
import { uploadFilePart } from '@/lib/files'

export function ChatQueuedMessages({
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

export function ChatSlashMenu({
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
