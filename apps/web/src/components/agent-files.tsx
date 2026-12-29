// Uploaded files manager for an agent: lists, searches, previews, uploads (click or drag-drop), downloads, and deletes thread attachments.
import { CHAT_FILE_ACCEPT, formatAttachmentSize } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	CheckIcon,
	CopyIcon,
	DownloadIcon,
	EyeIcon,
	FileIcon,
	Loader2Icon,
	SearchIcon,
	Trash2Icon,
	UploadIcon,
	XIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ArtifactPreview } from '@/components/artifact-preview'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { FieldDescription, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { filterAgentFiles, getFilePreviewCapability } from '@/lib/artifact-preview'
import {
	agentFilesQuery,
	deleteAgentFile,
	fileDownloadUrl,
	sortAgentFilesNewestFirst,
	totalAgentFilesBytes,
	type UploadedChatFile,
	uploadChatFile,
} from '@/lib/files'
import { cn } from '@/lib/utils'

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

function AgentFilePreviewDialog({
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
	const [copied, setCopied] = useState(false)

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
		void navigator.clipboard
			.writeText(textQuery.data)
			.then(() => {
				setCopied(true)
				setTimeout(() => setCopied(false), 1500)
			})
			.catch(() => {
				toast.error('Could not copy file contents.')
			})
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
					copied={copied}
					onSearchQueryChange={setSearchQuery}
					onCopyContent={handleCopyContent}
					onRetry={() => void textQuery.refetch()}
				/>
			</DialogContent>
		</Dialog>
	)
}

export function AgentFiles({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const fileInputRef = useRef<HTMLInputElement>(null)
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const query = useQuery(agentFilesQuery(orgId, agentId))
	const [copiedId, setCopiedId] = useState<string | null>(null)
	const [filterQuery, setFilterQuery] = useState('')
	const [dragActive, setDragActive] = useState(false)
	const [previewTarget, setPreviewTarget] = useState<{
		file: UploadedChatFile
		mode: 'image' | 'text'
	} | null>(null)

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
		}
	}, [])

	const upload = useMutation({
		mutationFn: (file: File) => uploadChatFile({ orgId, agentId, file }),
		onSuccess: (created) => {
			queryClient.setQueryData<UploadedChatFile[]>(
				agentFilesQuery(orgId, agentId).queryKey,
				(current = []) => [created, ...current.filter((item) => item.id !== created.id)],
			)
			toast.success(`Uploaded "${created.filename}".`)
		},
		onError: (error) => toast.error(error.message),
	})

	const remove = useMutation({
		mutationFn: (file: UploadedChatFile) => deleteAgentFile({ orgId, agentId, fileId: file.id }),
		onSuccess: (_result, file) => {
			queryClient.setQueryData<UploadedChatFile[]>(
				agentFilesQuery(orgId, agentId).queryKey,
				(current = []) => current.filter((item) => item.id !== file.id),
			)
			setPreviewTarget((cur) => (cur?.file.id === file.id ? null : cur))
			toast.success(`Deleted "${file.filename}".`)
		},
		onError: (error) => toast.error(error.message),
	})

	const copyWorkspacePath = async (file: UploadedChatFile) => {
		try {
			await navigator.clipboard.writeText(file.workspacePath)
			setCopiedId(file.id)
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
			copyTimerRef.current = setTimeout(() => {
				copyTimerRef.current = null
				setCopiedId((cur) => (cur === file.id ? null : cur))
			}, 1500)
		} catch {
			toast.error('Could not copy workspace path.')
		}
	}

	const files = useMemo(() => sortAgentFilesNewestFirst(query.data ?? []), [query.data])
	const filteredFiles = useMemo(() => filterAgentFiles(files, filterQuery), [files, filterQuery])
	const totalBytes = useMemo(() => totalAgentFilesBytes(files), [files])

	return (
		<FieldSet
			className={cn(
				'rounded-lg transition-colors',
				dragActive && 'ring-2 ring-primary/50 ring-offset-2',
			)}
			onDragOver={(event) => {
				event.preventDefault()
				if (!dragActive) setDragActive(true)
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
					setDragActive(false)
				}
			}}
			onDrop={(event) => {
				event.preventDefault()
				setDragActive(false)
				const dropped = event.dataTransfer.files?.[0]
				if (dropped && !upload.isPending) upload.mutate(dropped)
			}}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<FieldLegend className="mb-0">Uploaded files</FieldLegend>
				<div className="flex items-center gap-2">
					{files.length > 0 && (
						<Badge variant="secondary">
							{files.length} {files.length === 1 ? 'file' : 'files'} ·{' '}
							{formatAttachmentSize(totalBytes)}
						</Badge>
					)}
					<input
						ref={fileInputRef}
						type="file"
						accept={CHAT_FILE_ACCEPT}
						className="hidden"
						aria-label="Upload file to agent workspace"
						onChange={(event) => {
							const file = event.target.files?.[0]
							event.target.value = ''
							if (file) upload.mutate(file)
						}}
					/>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={upload.isPending}
						onClick={() => fileInputRef.current?.click()}
					>
						{upload.isPending ? <Spinner /> : <UploadIcon />}
						Upload file
					</Button>
				</div>
			</div>
			<FieldDescription>
				Attachments uploaded in your thread with this agent are mounted under{' '}
				<span className="font-mono">/workspace/uploads/</span>. Files belong to your account on this
				agent. Drag and drop a file here or click Upload file.
			</FieldDescription>

			{files.length > 1 && (
				<div className="flex items-center gap-2">
					<div className="relative flex-1">
						<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<Input
							value={filterQuery}
							onChange={(e) => setFilterQuery(e.target.value)}
							placeholder="Filter files by name, type, or workspace path…"
							className="h-8 pl-8 text-xs"
							aria-label="Filter uploaded files"
						/>
					</div>
					{filterQuery && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="h-8 px-2 text-xs"
							onClick={() => setFilterQuery('')}
						>
							<XIcon className="mr-1 size-3.5" />
							Clear
						</Button>
					)}
				</div>
			)}

			{query.isPending ? (
				<div className="flex items-center gap-2 text-muted-foreground text-sm">
					<Spinner />
					Loading uploaded files…
				</div>
			) : query.isError ? (
				<LoadError title="Could not load uploaded files" query={query} />
			) : files.length === 0 ? (
				<div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-4 text-muted-foreground text-xs">
					<FileIcon className="size-4 shrink-0" />
					<span>No uploaded files yet. Attach a file in chat or drop one here to upload.</span>
				</div>
			) : filteredFiles.length === 0 ? (
				<div className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-4 text-muted-foreground text-xs">
					<span>No files matching &ldquo;{filterQuery}&rdquo;.</span>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 text-xs"
						onClick={() => setFilterQuery('')}
					>
						Clear filter
					</Button>
				</div>
			) : (
				<ul className="divide-y rounded-lg border">
					{filteredFiles.map((file) => {
						const capability = getFilePreviewCapability(file)
						return (
							<li
								key={file.id}
								className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
							>
								<div className="min-w-0 flex-1 space-y-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="truncate font-medium">{file.filename}</span>
										<Badge variant="outline" className="text-[11px]">
											{file.mediaType}
										</Badge>
										<span className="text-muted-foreground text-xs">
											{formatAttachmentSize(file.size)}
										</span>
									</div>
									<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
										<span className="truncate font-mono">{file.workspacePath}</span>
										<LocalDateTime value={file.createdAt} />
									</div>
								</div>
								<div className="flex shrink-0 items-center gap-1">
									{capability.previewable && capability.mode && (
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											aria-label={`Preview ${file.filename}`}
											title={`Preview ${file.filename}`}
											onClick={() =>
												setPreviewTarget({ file, mode: capability.mode as 'image' | 'text' })
											}
										>
											<EyeIcon className="size-3.5" />
										</Button>
									)}
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={`Copy workspace path for ${file.filename}`}
										onClick={() => void copyWorkspacePath(file)}
									>
										{copiedId === file.id ? (
											<CheckIcon className="size-3.5" />
										) : (
											<CopyIcon className="size-3.5" />
										)}
									</Button>
									<Button
										asChild
										variant="ghost"
										size="icon-sm"
										aria-label={`Download ${file.filename}`}
									>
										<a
											href={fileDownloadUrl(file.url)}
											download={file.filename}
											aria-label={`Download ${file.filename}`}
										>
											<DownloadIcon className="size-3.5" />
										</a>
									</Button>
									<ConfirmButton
										label="Delete"
										icon={<Trash2Icon className="size-3.5" />}
										variant="outline"
										size="sm"
										title={`Delete "${file.filename}"?`}
										description="This removes the file from your thread storage and workspace."
										pending={remove.isPending && remove.variables?.id === file.id}
										onConfirm={() => remove.mutate(file)}
									/>
								</div>
							</li>
						)
					})}
				</ul>
			)}

			{previewTarget && (
				<AgentFilePreviewDialog
					key={previewTarget.file.id}
					file={previewTarget.file}
					mode={previewTarget.mode}
					open
					onOpenChange={(next) => {
						if (!next) setPreviewTarget(null)
					}}
				/>
			)}
		</FieldSet>
	)
}
