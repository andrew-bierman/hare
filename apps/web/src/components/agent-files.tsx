// Uploaded files manager for an agent: lists, categorizes, sorts, searches, previews, uploads
// (click or drag-drop), downloads, and deletes thread attachments.
import { CHAT_FILE_ACCEPT, formatAttachmentSize } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	CheckIcon,
	CopyIcon,
	DownloadIcon,
	EyeIcon,
	FileIcon,
	SearchIcon,
	Trash2Icon,
	UploadIcon,
	XIcon,
} from 'lucide-react'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AgentFilePreviewDialog } from '@/components/agent-file-preview'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldDescription, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import {
	type AgentFileCategory,
	type AgentFileSort,
	filterAndSortAgentFiles,
	summarizeAgentFileCategories,
} from '@/lib/artifact-inspector'
import { getFilePreviewCapability } from '@/lib/artifact-preview'
import {
	agentFilesQuery,
	deleteAgentFile,
	fileDownloadUrl,
	sortAgentFilesNewestFirst,
	totalAgentFilesBytes,
	type UploadedChatFile,
	uploadChatFile,
} from '@/lib/files'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

export { AgentFilePreviewView } from '@/components/agent-file-preview'

const CATEGORY_LABELS: Record<AgentFileCategory, string> = {
	all: 'All',
	image: 'Images',
	code: 'Code & data',
	document: 'Docs',
}

const AgentFileRow = memo(function AgentFileRow({
	file,
	isCopied,
	isDeleting,
	onPreview,
	onCopyPath,
	onDelete,
}: {
	file: UploadedChatFile
	isCopied: boolean
	isDeleting: boolean
	onPreview: (file: UploadedChatFile, mode: 'image' | 'text') => void
	onCopyPath: (file: UploadedChatFile) => void
	onDelete: (file: UploadedChatFile) => void
}) {
	const capability = useMemo(() => getFilePreviewCapability(file), [file])
	return (
		<li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
			<div className="min-w-0 flex-1 basis-56 space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="truncate font-medium" title={file.filename}>
						{file.filename}
					</span>
					<Badge variant="outline" className="text-[11px]">
						{file.mediaType}
					</Badge>
					<span className="text-muted-foreground text-xs tabular-nums">
						{formatAttachmentSize(file.size)}
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
					<span className="truncate font-mono" title={file.workspacePath}>
						{file.workspacePath}
					</span>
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
						onClick={() => onPreview(file, capability.mode as 'image' | 'text')}
					>
						<EyeIcon className="size-3.5" />
					</Button>
				)}
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={`Copy workspace path for ${file.filename}`}
					onClick={() => onCopyPath(file)}
				>
					{isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
				</Button>
				<Button asChild variant="ghost" size="icon-sm" aria-label={`Download ${file.filename}`}>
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
					ariaLabel={`Delete ${file.filename}`}
					icon={<Trash2Icon className="size-3.5" />}
					variant="outline"
					size="sm"
					title={`Delete "${file.filename}"?`}
					description="This removes the file from your thread storage and workspace."
					pending={isDeleting}
					onConfirm={() => onDelete(file)}
				/>
			</div>
		</li>
	)
})

export function AgentFiles({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const fileInputRef = useRef<HTMLInputElement>(null)
	const query = useQuery(agentFilesQuery(orgId, agentId))
	const { copied: copiedId, copy } = useCopyFeedback<string>()
	const [filterQuery, setFilterQuery] = useState('')
	const [category, setCategory] = useState<AgentFileCategory>('all')
	const [sort, setSort] = useState<AgentFileSort>('newest')
	const [dragActive, setDragActive] = useState(false)
	const [previewTarget, setPreviewTarget] = useState<{
		file: UploadedChatFile
		mode: 'image' | 'text'
	} | null>(null)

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

	const handleCopyPath = useCallback(
		(file: UploadedChatFile) => {
			void copy(file.workspacePath, {
				key: file.id,
				errorMessage: 'Could not copy workspace path.',
			})
		},
		[copy],
	)

	const handlePreview = useCallback((file: UploadedChatFile, mode: 'image' | 'text') => {
		setPreviewTarget({ file, mode })
	}, [])

	const handleDelete = useCallback((file: UploadedChatFile) => remove.mutate(file), [remove])

	const files = useMemo(() => sortAgentFilesNewestFirst(query.data ?? []), [query.data])
	const categoryCounts = useMemo(() => summarizeAgentFileCategories(files), [files])
	const distinctCategories = useMemo(
		() =>
			(['image', 'code', 'document'] as const).filter((kind) => categoryCounts[kind] > 0).length,
		[categoryCounts],
	)
	const filteredFiles = useMemo(
		() => filterAndSortAgentFiles(files, { query: filterQuery, category, sort }),
		[files, filterQuery, category, sort],
	)
	const totalBytes = useMemo(() => totalAgentFilesBytes(files), [files])
	const hasActiveFilters = filterQuery.trim() !== '' || category !== 'all'

	return (
		<FieldSet
			className={cn(
				'rounded-lg transition-colors',
				dragActive && 'bg-primary/[0.03] ring-2 ring-primary/50 ring-offset-2',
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
						<Badge variant="secondary" className="tabular-nums">
							{hasActiveFilters
								? `${filteredFiles.length} of ${files.length} files`
								: `${files.length} ${files.length === 1 ? 'file' : 'files'}`}{' '}
							· {formatAttachmentSize(totalBytes)}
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

			{dragActive && (
				<div className="rounded-md border border-dashed border-primary/60 bg-primary/5 px-3 py-2 text-center font-medium text-primary text-xs">
					Drop file to upload to /workspace/uploads/
				</div>
			)}

			{files.length > 1 && (
				<div className="space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						<div className="relative min-w-44 flex-1">
							<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={filterQuery}
								onChange={(e) => setFilterQuery(e.target.value)}
								placeholder="Filter files by name, type, or workspace path…"
								className="h-8 pl-8 text-xs"
								aria-label="Filter uploaded files"
							/>
						</div>
						<Select value={sort} onValueChange={(next) => setSort(next as AgentFileSort)}>
							<SelectTrigger
								size="sm"
								className="h-8 w-32 text-xs"
								aria-label="Sort uploaded files"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="newest">Newest</SelectItem>
								<SelectItem value="largest">Largest</SelectItem>
								<SelectItem value="name">Name (A–Z)</SelectItem>
							</SelectContent>
						</Select>
						{hasActiveFilters && (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="h-8 px-2 text-xs"
								onClick={() => {
									setFilterQuery('')
									setCategory('all')
								}}
							>
								<XIcon className="mr-1 size-3.5" />
								Clear
							</Button>
						)}
					</div>
					{distinctCategories > 1 && (
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Filter files by category"
						>
							{(['all', 'image', 'code', 'document'] as const).map((kind) => {
								const count = categoryCounts[kind]
								if (kind !== 'all' && count === 0) return null
								return (
									<Button
										key={kind}
										type="button"
										size="xs"
										variant={category === kind ? 'default' : 'outline'}
										aria-pressed={category === kind}
										onClick={() => setCategory(kind)}
									>
										{CATEGORY_LABELS[kind]} ({count})
									</Button>
								)
							})}
						</div>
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
					<span>
						No files match
						{filterQuery.trim() ? ` "${filterQuery}"` : ` ${CATEGORY_LABELS[category]}`}.
					</span>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 text-xs"
						onClick={() => {
							setFilterQuery('')
							setCategory('all')
						}}
					>
						Clear filter
					</Button>
				</div>
			) : (
				<ul className="divide-y rounded-lg border">
					{filteredFiles.map((file) => (
						<AgentFileRow
							key={file.id}
							file={file}
							isCopied={copiedId === file.id}
							isDeleting={remove.isPending && remove.variables?.id === file.id}
							onPreview={handlePreview}
							onCopyPath={handleCopyPath}
							onDelete={handleDelete}
						/>
					))}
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
