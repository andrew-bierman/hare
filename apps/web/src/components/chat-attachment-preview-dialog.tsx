// On-demand rich ArtifactPreview dialog for inline text, code, JSON, and diff chat attachments.
import { useQuery } from '@tanstack/react-query'
import type { FileUIPart } from 'ai'
import { CheckIcon, CopyIcon, DownloadIcon, Loader2Icon, SearchIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { fileDownloadUrl } from '@/lib/files'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

/** Presentational text/code/diff attachment preview body, exported for direct SSR/unit testing. */
export function ChatAttachmentPreviewView({
	filename,
	mediaType,
	downloadHref,
	content,
	loading,
	error,
	searchQuery,
	copied,
	onSearchQueryChange,
	onCopyContent,
	onRetry,
}: {
	filename: string
	mediaType?: string
	downloadHref: string
	content?: string
	loading: boolean
	error?: string
	searchQuery: string
	copied: boolean
	onSearchQueryChange: (next: string) => void
	onCopyContent: () => void
	onRetry: () => void
}) {
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3" data-chat-attachment-preview>
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-0 flex-1">
					<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={searchQuery}
						onChange={(e) => onSearchQueryChange(e.target.value)}
						placeholder="Highlight text in attachment…"
						className="h-8 pl-8 text-xs"
						aria-label={`Search within ${filename}`}
					/>
				</div>
				{searchQuery && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="h-8 px-2 text-xs"
						onClick={() => onSearchQueryChange('')}
					>
						<XIcon className="mr-1 size-3.5" />
						Clear
					</Button>
				)}
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-8 px-2.5 text-xs"
					disabled={!content}
					onClick={onCopyContent}
				>
					{copied ? (
						<>
							<CheckIcon className="mr-1 size-3.5" />
							Copied
						</>
					) : (
						<>
							<CopyIcon className="mr-1 size-3.5" />
							Copy file
						</>
					)}
				</Button>
				<Button asChild size="sm" variant="outline" className="h-8 px-2.5 text-xs">
					<a href={downloadHref} download={filename}>
						<DownloadIcon className="mr-1 size-3.5" />
						Download
					</a>
				</Button>
			</div>

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-muted/40">
				{loading ? (
					<div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
						<Loader2Icon className="size-3.5 animate-spin" />
						<span>Loading attachment preview…</span>
					</div>
				) : error ? (
					<div className="flex items-center justify-between gap-2 p-4 text-xs text-destructive">
						<span>Could not load attachment preview: {error}</span>
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="h-7 text-xs"
							onClick={onRetry}
						>
							Retry
						</Button>
					</div>
				) : (
					<ArtifactPreview
						content={content ?? ''}
						filename={filename}
						mediaType={mediaType}
						highlightQuery={searchQuery}
						emptyLabel="(empty attachment)"
						className="min-h-0 flex-1"
					/>
				)}
			</div>
		</div>
	)
}

export function ChatAttachmentPreviewDialog({
	part,
	open,
	onOpenChange,
}: {
	part: FileUIPart
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const [searchQuery, setSearchQuery] = useState('')
	const { copied, copy } = useCopyFeedback()
	const filename = part.filename ?? 'attachment.txt'
	const downloadHref = fileDownloadUrl(part.url)

	const textQuery = useQuery({
		queryKey: ['chat-attachment-preview', part.url],
		enabled: open && Boolean(part.url),
		staleTime: 60_000,
		queryFn: async () => {
			const response = await fetch(part.url, { credentials: 'same-origin' })
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`)
			}
			return response.text()
		},
	})

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle className="flex flex-wrap items-center gap-2 text-base">
						<span className="truncate">{filename}</span>
						{part.mediaType && (
							<Badge variant="outline" className="text-[11px] font-normal">
								{part.mediaType}
							</Badge>
						)}
					</DialogTitle>
					<DialogDescription className="sr-only">
						Inline preview of chat attachment {filename}
					</DialogDescription>
				</DialogHeader>
				<ChatAttachmentPreviewView
					filename={filename}
					mediaType={part.mediaType}
					downloadHref={downloadHref}
					content={textQuery.data}
					loading={textQuery.isPending}
					error={
						textQuery.error instanceof Error
							? textQuery.error.message
							: textQuery.error
								? String(textQuery.error)
								: undefined
					}
					searchQuery={searchQuery}
					copied={copied === true}
					onSearchQueryChange={setSearchQuery}
					onCopyContent={() => {
						if (!textQuery.data) return
						void copy(textQuery.data, { errorMessage: 'Could not copy attachment contents.' })
					}}
					onRetry={() => void textQuery.refetch()}
				/>
			</DialogContent>
		</Dialog>
	)
}
