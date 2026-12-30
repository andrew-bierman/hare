// Uploaded files manager for an agent: lists, searches, previews, uploads (click or drag-drop), downloads, and deletes thread attachments.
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
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
	AgentFilePreviewDialog,
	AgentFilePreviewView,
} from '@/components/agent-file-preview-dialog'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

export { AgentFilePreviewView }

export function AgentFiles({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const fileInputRef = useRef<HTMLInputElement>(null)
	const query = useQuery(agentFilesQuery(orgId, agentId))
	const { copied: copiedId, copy } = useCopyFeedback<string>()
	const [search, setSearch] = useState('')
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

	const copyWorkspacePath = (file: UploadedChatFile) => {
		void copy(file.workspacePath, {
			key: file.id,
			errorMessage: 'Could not copy workspace path.',
		})
	}

	const files = useMemo(() => sortAgentFilesNewestFirst(query.data ?? []), [query.data])
	const totalBytes = useMemo(() => totalAgentFilesBytes(files), [files])
	const filteredFiles = useMemo(() => filterAgentFiles(files, search), [files, search])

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
			) : (
				<div className="space-y-3">
					{files.length > 1 && (
						<div className="flex items-center gap-2">
							<div className="relative max-w-xs flex-1">
								<SearchIcon
									aria-hidden="true"
									className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
								/>
								<Input
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder="Filter files by name, type, or path…"
									aria-label="Filter uploaded files"
									className="pl-8"
								/>
							</div>
							{search && (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									className="h-8 px-2 text-xs"
									onClick={() => setSearch('')}
								>
									<XIcon className="mr-1 size-3.5" />
									Clear
								</Button>
							)}
						</div>
					)}
					{filteredFiles.length === 0 ? (
						<div className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-4 text-muted-foreground text-xs">
							<span>No uploaded files match this filter.</span>
							<Button
								type="button"
								size="sm"
								variant="outline"
								className="h-7 text-xs"
								onClick={() => setSearch('')}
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
												onClick={() => copyWorkspacePath(file)}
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
				</div>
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
