import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DownloadIcon, FileUpIcon } from 'lucide-react'
import { useRef, useState } from 'react'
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
import { exportAgentQuery, importAgentRequest, previewImportRequest } from '@/lib/export-import'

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
	const query = useQuery(exportAgentQuery(orgId, agentId))
	const exportAgent = () => {
		if (!query.data) return
		downloadJson(`${slug(query.data.preview.name)}.hare-agent.json`, query.data)
		toast.success(`Exported ${query.data.preview.name}`)
	}
	return {
		exportAgent,
		isPending: query.isPending,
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
	const { exportAgent, isPending } = useExportAgent(orgId, agentId)
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			disabled={disabled || isPending}
			onClick={exportAgent}
		>
			{isPending ? <Spinner /> : <DownloadIcon />}
			Export
		</Button>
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
	const [parsed, setParsed] = useState<unknown>(null)
	const [preview, setPreview] = useState<Preview | null>(null)
	const [error, setError] = useState<string | null>(null)
	const fileRef = useRef<HTMLInputElement>(null)
	const queryClient = useQueryClient()

	const previewMutation = useMutation({
		mutationFn: (definition: unknown) => previewImportRequest(orgId, definition),
		onSuccess: (data) => {
			setPreview(data as unknown as Preview)
			setError(null)
		},
		onError: (err) => setError(err.message),
	})
	const importMutation = useMutation({
		mutationFn: (definition: unknown) => importAgentRequest(orgId, definition),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: agentsQuery(orgId).queryKey })
			toast.success(`Imported ${preview?.preview.name ?? 'agent'} as a new agent`)
			setOpen(false)
			setPreview(null)
			setParsed(null)
			setFileName('')
		},
		onError: (err) => setError(err.message),
	})

	const onFile = async (file: File | undefined) => {
		if (!file) return
		setError(null)
		setPreview(null)
		setFileName(file.name)
		try {
			const text = await file.text()
			const json: unknown = JSON.parse(text)
			setParsed(json)
			previewMutation.mutate(json)
		} catch {
			setError('That file is not valid JSON.')
		}
	}

	const close = () => {
		setOpen(false)
		setPreview(null)
		setParsed(null)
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
					{preview && (
						<div className="flex flex-col gap-3 text-sm">
							<p className="font-medium">{preview.preview.name}</p>
							<p>
								Model: {preview.preview.model.id}
								{preview.preview.model.fallbackId !== preview.preview.model.id &&
									` (fallback: ${preview.preview.model.fallbackId})`}
							</p>
							{preview.preview.voice.enabled && (
								<p>
									Voice: {preview.preview.voice.ttsModel} / {preview.preview.voice.sttModel}
								</p>
							)}
							{preview.preview.tools.length > 0 && <p>Tools: {preview.preview.tools.join(', ')}</p>}
							{preview.preview.mcpServers.length > 0 && (
								<div>
									<p className="font-medium">MCP servers</p>
									<ul className="list-disc pl-5">
										{preview.preview.mcpServers.map((server) => (
											<li key={server.name}>
												{server.name} — {server.url} ({server.approval})
											</li>
										))}
									</ul>
								</div>
							)}
							{preview.notices.length > 0 && (
								<ul className="list-disc pl-5">
									{preview.notices.map((notice, index) => (
										<li key={index}>
											{notice.kind === 'model-swapped'
												? `${String(notice.field)}: ${String(notice.from)} is not offered here, using ${String(notice.to)} instead.`
												: notice.kind === 'setting-reset'
													? `${String(notice.field)}: ${String(notice.from)} is not available on this model, using ${String(notice.to)} instead.`
													: notice.kind === 'subagents-dropped'
														? `${String(notice.count)} sub-agent link(s) will be dropped — they belong to another organization.`
														: notice.kind === 'workflow-agents-dropped'
															? `${String(notice.count)} workflow step(s) will run on the imported agent — the agents they name belong to another organization.`
															: JSON.stringify(notice)}
										</li>
									))}
								</ul>
							)}
						</div>
					)}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={close}>
						Cancel
					</Button>
					<Button
						type="button"
						disabled={!preview || importMutation.isPending}
						onClick={() => parsed !== null && importMutation.mutate(parsed)}
					>
						{importMutation.isPending ? <Spinner /> : null}
						Import as new agent
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
