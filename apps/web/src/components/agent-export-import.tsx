import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
	CheckIcon,
	CopyIcon,
	FileJsonIcon,
	FileUpIcon,
	TriangleAlertIcon,
	XIcon,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { agentsQuery } from '@/lib/agent-queries'
import {
	classifyImportNotice,
	formatImportFileBytes,
	summarizeImportPreview,
} from '@/lib/agent-setup-import-ux'
import { type JsonTokenKind, tokenizeJsonLine } from '@/lib/artifact-preview'
import {
	exportAgentQuery,
	importAgentRequest,
	loadImportPreview,
	previewImportRequest,
} from '@/lib/export-import'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

export type ImportAgentPreview = {
	definition: unknown
	notices: Array<Record<string, unknown>>
	capabilities: string[]
	preview: {
		name: string
		model: { id: string; fallbackId: string; reasoningEffort: string }
		voice: { enabled: boolean; ttsModel: string; sttModel: string; speaker: string }
		tools: string[]
		mcpServers: Array<{ name: string; url: string; approval: string }>
		capabilities: string[]
	}
}

const JSON_TOKEN_CLASSES: Record<JsonTokenKind, string> = {
	key: 'text-sky-700 dark:text-sky-300',
	string: 'text-emerald-700 dark:text-emerald-300',
	number: 'text-amber-800 dark:text-amber-300',
	boolean: 'text-purple-700 dark:text-purple-300',
	null: 'text-purple-700 italic dark:text-purple-300',
	punctuation: 'text-muted-foreground',
	plain: '',
}

function HighlightedJsonPre({ json }: { json: string }) {
	const lines = useMemo(() => json.split('\n'), [json])
	return (
		<pre className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-xs leading-relaxed">
			{lines.map((line, index) => {
				const tokens = tokenizeJsonLine(line)
				let offset = 0
				return (
					<span key={`json-${index + 1}`} className="block whitespace-pre">
						{tokens.length === 0
							? ' '
							: tokens.map((tok) => {
									const key = `${index + 1}-${offset}-${tok.kind}`
									offset += tok.text.length
									return (
										<span key={key} className={JSON_TOKEN_CLASSES[tok.kind]}>
											{tok.text}
										</span>
									)
								})}
					</span>
				)
			})}
		</pre>
	)
}

function downloadJson(filename: string, value: unknown) {
	const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
	const url = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = url
	link.download = filename
	link.click()
	URL.revokeObjectURL(url)
}

function slug(name: string) {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'agent'
	)
}

export function useExportAgent(orgId: string, agentId: string) {
	const queryClient = useQueryClient()
	const [isPending, setIsPending] = useState(false)

	const prefetchExport = useCallback(() => {
		if (!orgId || !agentId) return
		void queryClient.prefetchQuery(exportAgentQuery(orgId, agentId))
	}, [queryClient, orgId, agentId])

	const exportAgent = useCallback(() => {
		if (!orgId || !agentId || isPending) return
		setIsPending(true)
		void queryClient
			.fetchQuery(exportAgentQuery(orgId, agentId))
			.then((data) => {
				downloadJson(`${slug(data.preview.name)}.hare-agent.json`, data)
				toast.success(`Exported ${data.preview.name}`)
			})
			.catch((error: unknown) => {
				toast.error(error instanceof Error ? error.message : 'Could not export agent')
			})
			.finally(() => setIsPending(false))
	}, [queryClient, orgId, agentId, isPending])

	return {
		exportAgent,
		prefetchExport,
		isPending,
	}
}

/** Structured pre-import review card, exported for direct SSR/unit testing. */
export function ImportPreviewSummary({ preview }: { preview: ImportAgentPreview }) {
	const { model, voice, tools, mcpServers, name } = preview.preview
	const [showJson, setShowJson] = useState(false)
	const { copied, copy } = useCopyFeedback()
	const stats = useMemo(() => summarizeImportPreview(preview), [preview])
	const notices = useMemo(
		() => preview.notices.map((notice) => classifyImportNotice(notice)),
		[preview.notices],
	)
	const formattedJson = useMemo(
		() => (showJson ? JSON.stringify(preview.definition, null, 2) : ''),
		[showJson, preview.definition],
	)

	return (
		<div
			className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3 text-sm"
			data-import-preview-summary
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="font-medium">{name}</p>
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant="outline" className="text-[11px] tabular-nums">
						{stats.toolCount} {stats.toolCount === 1 ? 'tool' : 'tools'}
					</Badge>
					{stats.mcpServerCount > 0 && (
						<Badge variant="outline" className="text-[11px] tabular-nums">
							{stats.mcpServerCount} MCP {stats.mcpServerCount === 1 ? 'server' : 'servers'}
						</Badge>
					)}
					{stats.hasVoice && (
						<Badge variant="secondary" className="text-[11px]">
							Voice
						</Badge>
					)}
					{stats.warningCount > 0 && (
						<Badge
							variant="outline"
							className="border-amber-500/40 text-[11px] text-amber-800 tabular-nums dark:text-amber-300"
						>
							{stats.warningCount} {stats.warningCount === 1 ? 'change' : 'changes'}
						</Badge>
					)}
				</div>
			</div>

			<div className="space-y-1 text-xs">
				<p>
					<span className="text-muted-foreground">Model:</span>{' '}
					<span className="font-mono">{model.id}</span>
					{stats.hasModelFallback && (
						<span className="text-muted-foreground">
							{' '}
							(fallback: <span className="font-mono">{model.fallbackId}</span>)
						</span>
					)}
				</p>
				{voice.enabled && (
					<p>
						<span className="text-muted-foreground">Voice:</span>{' '}
						<span className="font-mono">
							{voice.ttsModel} / {voice.sttModel}
						</span>
					</p>
				)}
			</div>

			{tools.length > 0 && (
				<div className="flex flex-wrap items-center gap-1">
					<span className="mr-1 text-muted-foreground text-xs">Tools:</span>
					{tools.map((tool) => (
						<Badge key={tool} variant="secondary" className="font-mono text-[10px]">
							{tool}
						</Badge>
					))}
				</div>
			)}

			{mcpServers.length > 0 && (
				<div className="space-y-1.5">
					<p className="font-medium text-xs">MCP servers</p>
					<ul className="space-y-1">
						{mcpServers.map((server) => (
							<li
								key={server.name}
								className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs"
							>
								<span className="min-w-0 truncate">
									<span className="font-medium font-mono">{server.name}</span>
									<span className="text-muted-foreground"> — {server.url}</span>
								</span>
								<Badge variant="outline" className="shrink-0 text-[10px]">
									{server.approval}
								</Badge>
							</li>
						))}
					</ul>
				</div>
			)}

			{notices.length > 0 && (
				<ul className="space-y-1.5" data-import-preview-notices>
					{notices.map((notice) => (
						<li
							key={`${notice.badge}:${notice.text}`}
							className={cn(
								'flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs',
								notice.severity === 'warning'
									? 'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200'
									: 'bg-background text-muted-foreground',
							)}
						>
							{notice.severity === 'warning' && (
								<TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
							)}
							<div className="min-w-0 space-y-0.5">
								<span className="font-medium">{notice.badge}:</span> <span>{notice.text}</span>
							</div>
						</li>
					))}
				</ul>
			)}

			<div className="flex flex-col gap-2">
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => setShowJson((prev) => !prev)}
					>
						<FileJsonIcon className="size-3" aria-hidden="true" />
						{showJson ? 'Hide JSON' : 'Show JSON'}
					</Button>
					{showJson && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() =>
								void copy(formattedJson, { errorMessage: 'Could not copy JSON to clipboard.' })
							}
						>
							{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
							{copied ? 'Copied' : 'Copy JSON'}
						</Button>
					)}
				</div>
				{showJson && <HighlightedJsonPre json={formattedJson} />}
			</div>
		</div>
	)
}

export function ImportAgentDialog({
	orgId,
	open: controlledOpen,
	onOpenChange: controlledOnOpenChange,
	hideTrigger = false,
}: {
	orgId: string
	open?: boolean
	onOpenChange?: (open: boolean) => void
	hideTrigger?: boolean
}) {
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
	const open = controlledOpen ?? uncontrolledOpen
	const setOpen = controlledOnOpenChange ?? setUncontrolledOpen
	const [selectedFile, setSelectedFile] = useState<{ name: string; size: number } | null>(null)
	const [dragging, setDragging] = useState(false)
	const parsedRef = useRef<unknown>(null)
	const [preview, setPreview] = useState<ImportAgentPreview | null>(null)
	const [error, setError] = useState<string | null>(null)
	const fileRef = useRef<HTMLInputElement>(null)
	const previewRequestId = useRef(0)
	const queryClient = useQueryClient()

	useEffect(
		() => () => {
			previewRequestId.current += 1
		},
		[],
	)

	const previewMutation = useMutation({
		mutationFn: (definition: unknown) => previewImportRequest(orgId, definition),
	})
	const importMutation = useMutation({
		mutationFn: (definition: unknown) => importAgentRequest(orgId, definition),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: agentsQuery(orgId).queryKey })
			toast.success(`Imported ${preview?.preview.name ?? 'agent'} as a new agent`)
			setOpen(false)
			setPreview(null)
			parsedRef.current = null
			setSelectedFile(null)
		},
		onError: (err) => setError(err.message),
	})

	const clearSelection = () => {
		previewRequestId.current += 1
		setPreview(null)
		parsedRef.current = null
		setSelectedFile(null)
		setError(null)
		setDragging(false)
		if (fileRef.current) fileRef.current.value = ''
	}

	const onFile = async (file: File | undefined) => {
		if (!file) return
		const requestId = ++previewRequestId.current
		setError(null)
		setPreview(null)
		parsedRef.current = null
		setSelectedFile({ name: file.name, size: file.size })
		const outcome = await loadImportPreview({
			readText: () => file.text(),
			requestPreview: (definition) => previewMutation.mutateAsync(definition),
			isCurrent: () => previewRequestId.current === requestId,
		})
		if (!outcome) return
		if (outcome.ok) {
			parsedRef.current = outcome.parsed
			setPreview(outcome.preview)
			setError(null)
		} else {
			setError(outcome.message)
		}
	}

	const close = () => {
		clearSelection()
		setOpen(false)
	}

	return (
		<Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
			{hideTrigger ? null : (
				<DialogTrigger asChild>
					<Button type="button" variant="outline" size="sm">
						<FileUpIcon />
						Import agent
					</Button>
				</DialogTrigger>
			)}
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Import agent</DialogTitle>
					<DialogDescription>
						Import creates a new agent in this organization. It never overwrites an existing one.
					</DialogDescription>
				</DialogHeader>
				<div
					className={cn(
						'flex flex-col gap-4 rounded-lg transition-colors',
						dragging && 'bg-primary/5 ring-2 ring-primary/40 ring-offset-2',
					)}
					onDragOver={(event) => {
						event.preventDefault()
						if (!dragging) setDragging(true)
					}}
					onDragLeave={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
							setDragging(false)
						}
					}}
					onDrop={(event) => {
						event.preventDefault()
						setDragging(false)
						const file = event.dataTransfer.files?.[0]
						if (file) void onFile(file)
					}}
				>
					<Field>
						<FieldLabel htmlFor="import-agent-file">Export file</FieldLabel>
						<Input
							id="import-agent-file"
							type="file"
							accept="application/json,.json"
							ref={fileRef}
							onChange={(event) => void onFile(event.target.files?.[0])}
						/>
						<FieldDescription>
							Choose or drop a .json file exported from Hare. The preview below shows what it will
							enable before anything is created.
						</FieldDescription>
					</Field>
					{selectedFile && (
						<div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs">
							<span className="min-w-0 truncate text-muted-foreground">
								<span className="font-mono text-foreground">{selectedFile.name}</span> ·{' '}
								<span className="tabular-nums">{formatImportFileBytes(selectedFile.size)}</span>
							</span>
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-6 px-1.5"
								onClick={clearSelection}
							>
								<XIcon className="size-3" aria-hidden="true" />
								Clear
							</Button>
						</div>
					)}
					{previewMutation.isPending && !preview && !error && (
						<div className="flex items-center gap-2 text-muted-foreground text-sm">
							<Spinner />
							<span>Validating export…</span>
						</div>
					)}
					{error && (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					)}
					{preview && <ImportPreviewSummary preview={preview} />}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={close}>
						Cancel
					</Button>
					<Button
						type="button"
						disabled={!preview || importMutation.isPending}
						onClick={() => parsedRef.current !== null && importMutation.mutate(parsedRef.current)}
					>
						{importMutation.isPending ? <Spinner /> : null}
						Import as new agent
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
