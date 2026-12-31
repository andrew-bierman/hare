// A member's own memory with an agent, read and replaced through HareChat's getMemory/setMemory callables.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { cn } from 'cn'
import { CopyIcon, DownloadIcon, EyeIcon, MoreHorizontalIcon, PencilIcon } from 'lucide-react'
import { type KeyboardEvent, Suspense, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { MessageResponse } from '@/components/ai-elements/message'
import { LoadError } from '@/components/load-error'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { DEFAULT_MEMORY_MAX_TOKENS, memoryBudgetState } from '@/lib/memory-budget'
import {
	buildMemoryFilename,
	countMemoryWords,
	draftAfterSave,
	isMemorySaveShortcut,
	type MemoryEditorMode,
	memoryModeAfterChange,
	memoryModeAfterRevert,
	shouldShowMemoryPreview,
} from '@/lib/memory-webhooks-ux'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

const MEMORY_PREVIEW_DISALLOWED_ELEMENTS = ['img'] as const

function triggerMarkdownDownload(content: string, filename: string) {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return
	const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
	const objectUrl = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = objectUrl
	link.download = filename
	document.body.appendChild(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

export function AgentMemory({
	agentId,
	userId,
	enabled,
	maxTokens = DEFAULT_MEMORY_MAX_TOKENS,
}: {
	agentId: string
	userId: string
	enabled: boolean
	maxTokens?: number
}) {
	const queryClient = useQueryClient()
	const loading = <Skeleton className="h-40 w-full" />
	return (
		<FieldSet>
			<FieldLegend>Your memory</FieldLegend>
			<FieldDescription>
				What this agent keeps about you across conversations. Only you see it. Edits reach the agent
				with your next message.
			</FieldDescription>
			{!enabled ? (
				<FieldDescription>Memory is off for this agent.</FieldDescription>
			) : (
				<SectionErrorBoundary
					title="Could not load memory"
					onReset={() =>
						void queryClient.invalidateQueries({ queryKey: ['connect-token', agentId] })
					}
				>
					<ClientOnly fallback={loading}>
						<Suspense fallback={loading}>
							<HareAgentProvider agentId={agentId} userId={userId}>
								<MemoryEditor agentId={agentId} maxTokens={maxTokens} />
							</HareAgentProvider>
						</Suspense>
					</ClientOnly>
				</SectionErrorBoundary>
			)}
		</FieldSet>
	)
}

/** Presentational personal-memory editor, exported for direct SSR/unit testing. */
export function MemoryEditorView({
	agentId,
	value,
	dirty,
	saving,
	maxTokens,
	defaultMode = 'edit',
	onChange,
	onSave,
	onRevert,
	onClear,
}: {
	agentId: string
	value: string
	dirty: boolean
	saving: boolean
	maxTokens: number
	defaultMode?: MemoryEditorMode
	onChange: (next: string) => void
	onSave: () => void
	onRevert: () => void
	onClear: () => void
}) {
	const id = useId()
	const [mode, setMode] = useState<MemoryEditorMode>(defaultMode)
	const effectiveMode = shouldShowMemoryPreview(mode, value) ? 'preview' : 'edit'
	const { copy } = useCopyFeedback()
	const budget = useMemo(() => memoryBudgetState(value, maxTokens), [value, maxTokens])
	const lineCount = useMemo(() => (value.length === 0 ? 0 : value.split('\n').length), [value])
	const wordCount = useMemo(() => countMemoryWords(value), [value])
	const filename = useMemo(() => buildMemoryFilename(agentId), [agentId])
	const handleChange = (next: string) => {
		setMode(memoryModeAfterChange())
		onChange(next)
	}
	const handleRevert = () => {
		setMode(memoryModeAfterRevert())
		onRevert()
	}
	const handleClear = () => {
		setMode(memoryModeAfterRevert())
		onClear()
	}
	// Scope Cmd/Ctrl+S to the memory editor so it works in Edit and Preview without submitting AgentSettingsForm.
	const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.defaultPrevented) return
		if (isMemorySaveShortcut(e)) {
			e.preventDefault()
			e.stopPropagation()
			if (dirty && !saving) onSave()
		}
	}

	const barWidth = `${Math.min(100, budget.percent)}%`
	const statusTone =
		budget.status === 'over'
			? 'text-destructive'
			: budget.status === 'near'
				? 'text-amber-800 dark:text-amber-400'
				: 'text-muted-foreground'
	const barTone =
		budget.status === 'over'
			? 'bg-destructive'
			: budget.status === 'near'
				? 'bg-amber-500'
				: 'bg-primary'

	return (
		<FieldGroup data-agent-memory-editor onKeyDown={handleKeyDown}>
			<Field>
				<div className="mb-1.5 flex items-center justify-between gap-2">
					{effectiveMode === 'edit' && (
						<FieldLabel htmlFor={id} className="sr-only">
							Memory
						</FieldLabel>
					)}
					<div
						className="inline-flex rounded-md border bg-background p-0.5"
						role="group"
						aria-label="Memory editor view"
					>
						<button
							type="button"
							aria-pressed={effectiveMode === 'edit'}
							onClick={() => setMode('edit')}
							className={cn(
								'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 font-medium text-xs transition-colors',
								effectiveMode === 'edit'
									? 'bg-secondary text-secondary-foreground'
									: 'text-muted-foreground hover:text-foreground',
							)}
						>
							<PencilIcon className="size-3" aria-hidden="true" />
							Edit
						</button>
						<button
							type="button"
							aria-pressed={effectiveMode === 'preview'}
							disabled={value.length === 0}
							onClick={() => setMode('preview')}
							className={cn(
								'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 font-medium text-xs transition-colors disabled:opacity-50',
								effectiveMode === 'preview'
									? 'bg-secondary text-secondary-foreground'
									: 'text-muted-foreground hover:text-foreground',
							)}
						>
							<EyeIcon className="size-3" aria-hidden="true" />
							Preview
						</button>
					</div>
				</div>
				{effectiveMode === 'preview' ? (
					<div
						tabIndex={-1}
						aria-label="Memory preview"
						className="min-h-40 rounded-md border bg-muted/20 p-3 text-sm focus:outline-none"
						data-agent-memory-preview
					>
						<MessageResponse disallowedElements={MEMORY_PREVIEW_DISALLOWED_ELEMENTS}>
							{value}
						</MessageResponse>
					</div>
				) : (
					<Textarea
						id={id}
						rows={10}
						value={value}
						placeholder="Nothing yet."
						onChange={(e) => handleChange(e.target.value)}
					/>
				)}
				<div className="mt-2 flex flex-col gap-1.5">
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
						<span className={cn('tabular-nums', statusTone)}>
							~{budget.estimatedTokens.toLocaleString()} / {budget.maxTokens.toLocaleString()}{' '}
							tokens ({budget.percent}%)
						</span>
						<span className="text-muted-foreground tabular-nums">
							{value.length.toLocaleString()} chars · {wordCount.toLocaleString()}{' '}
							{wordCount === 1 ? 'word' : 'words'} · {lineCount.toLocaleString()}{' '}
							{lineCount === 1 ? 'line' : 'lines'}
							{dirty ? ' · Unsaved' : ''}
						</span>
					</div>
					<div
						className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
						role="progressbar"
						aria-label="Memory token budget"
						aria-valuemin={0}
						aria-valuemax={budget.maxTokens}
						aria-valuenow={Math.min(budget.estimatedTokens, budget.maxTokens)}
					>
						<div className={cn('h-full transition-all', barTone)} style={{ width: barWidth }} />
					</div>
					{budget.status === 'over' && (
						<FieldDescription className="text-destructive">
							Over budget by ~{budget.overByTokens.toLocaleString()} tokens; trim memory so it fits
							within the agent&apos;s {budget.maxTokens.toLocaleString()}-token limit.
						</FieldDescription>
					)}
				</div>
			</Field>
			<Field orientation="horizontal" className="flex-wrap">
				<Button
					type="button"
					variant="outline"
					disabled={!dirty || saving}
					title="Save memory (⌘S)"
					onClick={onSave}
				>
					{saving && <Spinner />}
					Save memory
				</Button>
				<Button type="button" variant="ghost" disabled={!dirty || saving} onClick={handleRevert}>
					Revert
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="More memory actions"
							disabled={value.length === 0 && !dirty}
						>
							<MoreHorizontalIcon />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuItem
							disabled={value.length === 0}
							onSelect={() => {
								void copy(value, {
									errorMessage: 'Could not copy memory to clipboard.',
								}).then((ok) => {
									if (ok) toast.success('Memory copied')
								})
							}}
						>
							<CopyIcon aria-hidden="true" />
							Copy
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={value.length === 0}
							onSelect={() => triggerMarkdownDownload(value, filename)}
						>
							<DownloadIcon aria-hidden="true" />
							Download
						</DropdownMenuItem>
						<DropdownMenuItem disabled={value.length === 0 || saving} onSelect={handleClear}>
							Clear
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</Field>
		</FieldGroup>
	)
}

function MemoryEditor({ agentId, maxTokens }: { agentId: string; maxTokens: number }) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = useQuery(callQuery(hare, 'getMemory'))
	const [draft, setDraft] = useState<string | null>(null)
	const save = useMutation({
		mutationFn: (text: string) => hare.agent.stub.setMemory(text),
		onSuccess: (text) => {
			queryClient.setQueryData(callQuery(hare, 'getMemory').queryKey, text)
			// Keep any text typed while this save was in flight.
			setDraft((prev) => draftAfterSave(prev, text))
			toast.success('Memory saved')
		},
		onError: (error) => toast.error(error.message),
	})
	const saved = query.data ?? ''
	const value = draft ?? saved
	const dirty = draft !== null && draft !== saved
	if (query.isPending) return <Skeleton className="h-40 w-full" />
	if (query.isError) {
		return <LoadError title="Could not load memory" query={query} />
	}
	return (
		<MemoryEditorView
			agentId={agentId}
			value={value}
			dirty={dirty}
			saving={save.isPending}
			maxTokens={maxTokens}
			onChange={setDraft}
			onSave={() => save.mutate(value)}
			onRevert={() => setDraft(null)}
			onClear={() => setDraft('')}
		/>
	)
}
