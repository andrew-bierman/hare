import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, CopyIcon, DownloadIcon, FileUpIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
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
	exportAgentQuery,
	importAgentRequest,
	loadImportPreview,
	previewImportRequest,
} from '@/lib/export-import'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

type Preview = {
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

export function ExportAgentButton({
	orgId,
	agentId,
	disabled,
}: {
	orgId: string
	agentId: string
	disabled?: boolean
}) {
	const { exportAgent, prefetchExport, isPending } = useExportAgent(orgId, agentId)
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			disabled={disabled || isPending}
			onMouseEnter={prefetchExport}
			onFocus={prefetchExport}
			onClick={exportAgent}
		>
			{isPending ? <Spinner /> : <DownloadIcon />}
			Export
		</Button>
	)
}

function formatImportNotice(notice: Preview['notices'][number]): string {
	switch (notice.kind) {
		case 'model-swapped':
			return `${String(notice.field)}: ${String(notice.from)} is not offered here, using ${String(notice.to)} instead.`
		case 'setting-reset':
			return `${String(notice.field)}: ${String(notice.from)} is not available on this model, using ${String(notice.to)} instead.`
		case 'subagents-dropped':
			return `${String(notice.count)} sub-agent link(s) will be dropped — they belong to another organization.`
		case 'workflow-agents-dropped':
			return `${String(notice.count)} workflow step(s) will run on the imported agent — the agents they name belong to another organization.`
		default:
			return JSON.stringify(notice)
	}
}

function ImportPreviewSummary({ preview }: { preview: Preview }) {
	const { model, voice, tools, mcpServers, name } = preview.preview
	const [showJson, setShowJson] = useState(false)
	const { copied, copy } = useCopyFeedback()
	const formattedJson = useMemo(
		() => (showJson ? JSON.stringify(preview.definition, null, 2) : ''),
		[showJson, preview.definition],
	)
	return (
		<div className="flex flex-col gap-3 text-sm">
			<p className="font-medium">{name}</p>
			<p>
				Model: {model.id}
				{model.fallbackId !== model.id && ` (fallback: ${model.fallbackId})`}
			</p>
			{voice.enabled && (
				<p>
					Voice: {voice.ttsModel} / {voice.sttModel}
				</p>
			)}
			{tools.length > 0 && <p>Tools: {tools.join(', ')}</p>}
			{mcpServers.length > 0 && (
				<div>
					<p className="font-medium">MCP servers</p>
					<ul className="list-disc pl-5">
						{mcpServers.map((server) => (
							<li key={server.name}>
								{server.name} — {server.url} ({server.approval})
							</li>
						))}
					</ul>
				</div>
			)}
			{preview.notices.length > 0 && (
				<ul className="list-disc pl-5">
					{preview.notices.map((notice) => {
						const text = formatImportNotice(notice)
						return <li key={text}>{text}</li>
					})}
				</ul>
			)}
			<div className="flex flex-col gap-2">
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => setShowJson((open) => !open)}
					>
						{showJson ? 'Hide JSON' : 'Inspect JSON'}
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
				{showJson && (
					<pre className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-xs">
						{formattedJson}
					</pre>
				)}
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
	const [fileName, setFileName] = useState('')
	const parsedRef = useRef<unknown>(null)
	const [preview, setPreview] = useState<Preview | null>(null)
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
			setFileName('')
		},
		onError: (err) => setError(err.message),
	})

	const onFile = async (file: File | undefined) => {
		if (!file) return
		const requestId = ++previewRequestId.current
		setError(null)
		setPreview(null)
		parsedRef.current = null
		setFileName(file.name)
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
		previewRequestId.current += 1
		setOpen(false)
		setPreview(null)
		parsedRef.current = null
		setFileName('')
		setError(null)
		if (fileRef.current) fileRef.current.value = ''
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
				<div className="flex flex-col gap-4">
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
							Choose a .json file exported from Hare. The preview below shows what it will enable
							before anything is created.
						</FieldDescription>
					</Field>
					{fileName && !preview && !error && (
						<p className="text-sm text-muted-foreground">Selected: {fileName}</p>
					)}
					{error && <p className="text-sm text-destructive">{error}</p>}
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
