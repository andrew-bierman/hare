// Chat attachment UI: composer attach button, staged preview strip, drag-drop overlay,
// image thumbnail lightbox, and downloadable file cards built on AI Elements `Attachments`.
import type { FileUIPart } from 'ai'
import {
	DownloadIcon,
	ExternalLinkIcon,
	EyeIcon,
	FileCodeIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	ImageIcon,
	PaperclipIcon,
	UploadIcon,
} from 'lucide-react'
import { useState } from 'react'
import {
	Attachment,
	AttachmentInfo,
	AttachmentPreview,
	AttachmentRemove,
	Attachments,
	getAttachmentLabel,
} from '@/components/ai-elements/attachments'
import {
	AudioPlayer,
	AudioPlayerControlBar,
	AudioPlayerDurationDisplay,
	AudioPlayerElement,
	AudioPlayerMuteButton,
	AudioPlayerPlayButton,
	AudioPlayerTimeDisplay,
	AudioPlayerTimeRange,
} from '@/components/ai-elements/audio-player'
import {
	PromptInputButton,
	PromptInputHeader,
	usePromptInputAttachments,
} from '@/components/ai-elements/prompt-input'
import { ChatAttachmentPreviewDialog } from '@/components/chat-attachment-preview-dialog'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { getFilePreviewCapability } from '@/lib/artifact-preview'
import { attachmentDisplayKind, type MessagePartEntry } from '@/lib/chat-view'
import { fileDownloadUrl } from '@/lib/files'
import { cn } from '@/lib/utils'

function fileIconFor(mediaType: string | undefined, filename?: string) {
	switch (attachmentDisplayKind(mediaType, filename)) {
		case 'image':
			return <ImageIcon className="size-4 text-muted-foreground" />
		case 'spreadsheet':
			return <FileSpreadsheetIcon className="size-4 text-muted-foreground" />
		case 'code':
			return <FileCodeIcon className="size-4 text-muted-foreground" />
		case 'pdf':
		case 'document':
			return <FileTextIcon className="size-4 text-muted-foreground" />
		default:
			return <PaperclipIcon className="size-4 text-muted-foreground" />
	}
}

/** One-click paperclip button in the composer toolbar that opens the native file picker. */
export function ComposerAttachButton({ disabled }: { disabled?: boolean }) {
	const attachments = usePromptInputAttachments()
	return (
		<PromptInputButton
			tooltip="Attach files"
			aria-label="Attach files"
			className="touch-target"
			disabled={disabled}
			onClick={() => attachments.openFileDialog()}
		>
			<PaperclipIcon className="size-4" />
		</PromptInputButton>
	)
}

/** Staged attachments shown inside the composer before sending. */
export function ComposerAttachmentsHeader({ disabled }: { disabled?: boolean }) {
	const attachments = usePromptInputAttachments()
	if (attachments.files.length === 0) return null
	return (
		<PromptInputHeader>
			<Attachments variant="inline" className="min-w-0 max-w-full">
				{attachments.files.map((attachment) => (
					<Attachment
						key={attachment.id}
						className="min-w-0 max-w-full"
						data={attachment}
						onRemove={disabled ? undefined : () => attachments.remove(attachment.id)}
					>
						<AttachmentPreview
							fallbackIcon={fileIconFor(attachment.mediaType, attachment.filename)}
						/>
						<AttachmentInfo />
						<AttachmentRemove className="shrink-0" disabled={disabled} />
					</Attachment>
				))}
			</Attachments>
		</PromptInputHeader>
	)
}

/** Visual dropzone overlay shown while dragging files over the chat pane. */
export function ChatDropOverlay({ visible }: { visible: boolean }) {
	if (!visible) return null
	return (
		<div
			aria-hidden="true"
			className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-primary/60 border-dashed bg-background/85 p-6 text-center backdrop-blur-xs"
		>
			<div className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
				<UploadIcon className="size-5" />
			</div>
			<p className="font-medium text-sm">Drop files to attach</p>
			<p className="text-muted-foreground text-xs">
				Images, PDFs, audio, or text/code/JSON/CSV files up to 10 MB
			</p>
		</div>
	)
}

function ImageAttachmentCard({
	part,
	onPreview,
}: {
	part: FileUIPart
	onPreview: (part: FileUIPart) => void
}) {
	const [failed, setFailed] = useState(false)
	const label = part.filename ?? 'Image'
	const downloadHref = fileDownloadUrl(part.url)

	return (
		<div className="group relative max-w-64 overflow-hidden rounded-lg border bg-background">
			{failed || !part.url ? (
				<div className="flex h-28 w-44 flex-col items-center justify-center gap-1 bg-muted/40 p-3 text-muted-foreground text-xs">
					<ImageIcon className="size-5" />
					<span className="max-w-full truncate" title={label}>
						{label}
					</span>
				</div>
			) : (
				<button
					type="button"
					onClick={() => onPreview(part)}
					className="block cursor-zoom-in overflow-hidden bg-muted/20 focus-visible:outline-2 focus-visible:outline-ring"
					aria-label={`Preview ${label}`}
				>
					<img
						src={part.url}
						alt={label}
						loading="lazy"
						onError={() => setFailed(true)}
						className="max-h-56 max-w-64 object-cover transition-transform duration-150 group-hover:scale-[1.02]"
					/>
				</button>
			)}
			<div className="flex items-center justify-between gap-2 border-t bg-background/95 px-2.5 py-1.5 text-xs">
				<span className="min-w-0 flex-1 truncate font-medium" title={label}>
					{label}
				</span>
				{part.url && (
					<a
						href={downloadHref}
						download={label}
						aria-label={`Download ${label}`}
						className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</a>
				)}
			</div>
		</div>
	)
}

/** Renders a contiguous group of `file` parts in a chat message (thumbnails, audio, file cards). */
export function MessageFileAttachments({
	messageId,
	entries,
	alignEnd,
}: {
	messageId: string
	entries: readonly MessagePartEntry[]
	alignEnd: boolean
}) {
	const [previewImage, setPreviewImage] = useState<FileUIPart | null>(null)
	const [previewTextFile, setPreviewTextFile] = useState<FileUIPart | null>(null)
	const fileEntries = entries.filter(
		(entry): entry is { part: FileUIPart; index: number } => entry.part.type === 'file',
	)
	const images = fileEntries.filter(
		({ part }) => attachmentDisplayKind(part.mediaType, part.filename) === 'image',
	)
	const audio = fileEntries.filter(
		({ part }) => attachmentDisplayKind(part.mediaType, part.filename) === 'audio',
	)
	const files = fileEntries.filter(({ part }) => {
		const kind = attachmentDisplayKind(part.mediaType, part.filename)
		return kind !== 'image' && kind !== 'audio'
	})

	return (
		<div className={cn('flex min-w-0 max-w-full flex-col gap-2', alignEnd && 'items-end')}>
			{images.length > 0 && (
				<div className={cn('flex flex-wrap gap-2', alignEnd && 'justify-end')}>
					{images.map(({ part, index }) => (
						<ImageAttachmentCard
							key={`${messageId}-img-${index}`}
							part={part}
							onPreview={setPreviewImage}
						/>
					))}
				</div>
			)}

			{audio.map(({ part, index }) =>
				part.url ? (
					<AudioPlayer key={`${messageId}-audio-${index}`} className="max-w-sm">
						<AudioPlayerElement src={part.url} />
						<AudioPlayerControlBar>
							<AudioPlayerPlayButton />
							<AudioPlayerTimeDisplay />
							<AudioPlayerTimeRange />
							<AudioPlayerDurationDisplay />
							<AudioPlayerMuteButton />
						</AudioPlayerControlBar>
					</AudioPlayer>
				) : null,
			)}

			{files.length > 0 && (
				<Attachments variant="inline" className={cn('max-w-full', alignEnd && 'justify-end')}>
					{files.map(({ part, index }) => {
						const key = `${messageId}-file-${index}`
						const data = { ...part, id: key }
						const label = getAttachmentLabel(data)
						const kind = attachmentDisplayKind(part.mediaType, part.filename)
						const downloadHref = fileDownloadUrl(part.url)
						const canPreviewText =
							Boolean(part.url) &&
							getFilePreviewCapability({
								mediaType: part.mediaType ?? '',
								filename: part.filename ?? label,
								size: 0,
							}).mode === 'text'
						return (
							<Attachment
								key={key}
								data={data}
								className="h-auto min-w-0 max-w-[min(20rem,100%)] py-1.5 pr-1.5 pl-2.5"
							>
								<AttachmentPreview fallbackIcon={fileIconFor(part.mediaType, part.filename)} />
								<AttachmentInfo showMediaType />
								<div className="flex shrink-0 items-center gap-0.5">
									{canPreviewText && (
										<Button
											type="button"
											size="icon-xs"
											variant="ghost"
											aria-label={`Preview ${label}`}
											title={`Preview ${label}`}
											onClick={() => setPreviewTextFile(part)}
										>
											<EyeIcon className="size-3.5" />
										</Button>
									)}
									{kind === 'pdf' && part.url && (
										<Button asChild size="icon-xs" variant="ghost">
											<a
												href={part.url}
												target="_blank"
												rel="noreferrer"
												aria-label={`Open ${label}`}
												title="Open in new tab"
											>
												<ExternalLinkIcon className="size-3.5" />
											</a>
										</Button>
									)}
									{part.url && (
										<Button asChild size="icon-xs" variant="ghost">
											<a
												href={downloadHref}
												download={part.filename ?? label}
												aria-label={`Download ${label}`}
												title="Download"
											>
												<DownloadIcon className="size-3.5" />
											</a>
										</Button>
									)}
								</div>
							</Attachment>
						)
					})}
				</Attachments>
			)}

			<Dialog
				open={previewImage !== null}
				onOpenChange={(open) => {
					if (!open) setPreviewImage(null)
				}}
			>
				<DialogContent className="sm:max-w-3xl">
					<DialogHeader>
						<DialogTitle className="truncate pr-8">
							{previewImage?.filename ?? 'Image preview'}
						</DialogTitle>
						<DialogDescription className="sr-only">Full-size image attachment</DialogDescription>
					</DialogHeader>
					{previewImage?.url && (
						<div className="flex flex-col items-center gap-3">
							<img
								src={previewImage.url}
								alt={previewImage.filename ?? 'Attachment'}
								className="max-h-[70vh] w-auto rounded-lg object-contain"
							/>
							<div className="flex w-full justify-end">
								<Button asChild size="sm" variant="outline">
									<a
										href={fileDownloadUrl(previewImage.url)}
										download={previewImage.filename ?? 'image'}
									>
										<DownloadIcon /> Download
									</a>
								</Button>
							</div>
						</div>
					)}
				</DialogContent>
			</Dialog>
			{previewTextFile && (
				<ChatAttachmentPreviewDialog
					key={previewTextFile.url}
					part={previewTextFile}
					open
					onOpenChange={(next) => {
						if (!next) setPreviewTextFile(null)
					}}
				/>
			)}
		</div>
	)
}
