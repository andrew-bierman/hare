// Preview dialog and pure preview body for uploaded agent files (images and rich text artifacts).
import { formatAttachmentSize } from '@hare/kit/browser'
import { useQuery } from '@tanstack/react-query'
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
import { fileDownloadUrl, type UploadedChatFile } from '@/lib/files'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

/** Pure preview body for an uploaded agent file, exported so its markup can be tested directly. */
export function AgentFilePreviewView({
	file,
	mode,
	content,
	loading,
	error,
	searchQuery,
	copied,
	onSearchQueryChange,
	onCopyContent,
	onRetry,
}: {
	file: UploadedChatFile
	mode: 'image' | 'text'
	content?: string
	loading: boolean
	error?: string
	searchQuery: string
	copied: boolean
	onSearchQueryChange: (next: string) => void
	onCopyContent: () => void
	onRetry: () => void
}) {
	if (mode === 'image') {
		return (
			<div className="flex min-h-0 flex-1 flex-col gap-3">
				<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md border bg-muted/40 p-4">
					<img
						src={file.url}
						alt={file.filename}
						className="max-h-[60vh] max-w-full rounded object-contain"
					/>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
					<span className="truncate font-mono">{file.workspacePath}</span>
					<Button asChild size="sm" variant="outline" className="h-7 text-xs">
						<a href={fileDownloadUrl(file.url)} download={file.filename}>
							<DownloadIcon className="mr-1 size-3.5" />
							Download
						</a>
					</Button>
				</div>
			</div>
		)
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-0 flex-1">
					<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={searchQuery}
						onChange={(e) => onSearchQueryChange(e.target.value)}
						placeholder="Highlight text in file…"
						className="h-8 pl-8 text-xs"
						aria-label={`Search within ${file.filename}`}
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
					<a href={fileDownloadUrl(file.url)} download={file.filename}>
						<DownloadIcon className="mr-1 size-3.5" />
						Download
					</a>
				</Button>
			</div>

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-muted/40">
				{loading ? (
					<div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
						<Loader2Icon className="size-3.5 animate-spin" />
						<span>Loading file preview…</span>
					</div>
				) : error ? (
					<div className="flex items-center justify-between gap-2 p-4 text-xs text-destructive">
						<span>Could not load file preview: {error}</span>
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
						filename={file.filename}
						mediaType={file.mediaType}
						highlightQuery={searchQuery}
						emptyLabel="(empty file)"
						className="min-h-0 flex-1"
					/>
				)}
			</div>
		</div>
	)
}

export function AgentFilePreviewDialog({
	file,
	mode,
	open,
	onOpenChange,
}: {
	file: UploadedChatFile
	mode: 'image' | 'text'
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const [searchQuery, setSearchQuery] = useState('')
	const { copied, copy } = useCopyFeedback()

	const textQuery = useQuery({
		queryKey: ['agent-file-preview', file.id, file.url],
		enabled: open && mode === 'text',
		staleTime: 60_000,
		queryFn: async () => {
			const response = await fetch(file.url, { credentials: 'same-origin' })
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`)
			}
			return response.text()
		},
	})

	const handleCopyContent = () => {
		if (!textQuery.data) return
		void copy(textQuery.data, { errorMessage: 'Could not copy file contents.' })
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle className="flex flex-wrap items-center gap-2 text-base">
						<span className="truncate">{file.filename}</span>
						<Badge variant="outline" className="text-[11px] font-normal">
							{file.mediaType}
						</Badge>
						<Badge variant="secondary" className="text-[11px] font-normal">
							{formatAttachmentSize(file.size)}
						</Badge>
					</DialogTitle>
					<DialogDescription className="truncate font-mono text-xs">
						{file.workspacePath}
					</DialogDescription>
				</DialogHeader>
				<AgentFilePreviewView
					file={file}
					mode={mode}
					content={textQuery.data}
					loading={mode === 'text' && textQuery.isPending}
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
					onCopyContent={handleCopyContent}
					onRetry={() => void textQuery.refetch()}
				/>
			</DialogContent>
		</Dialog>
	)
}
