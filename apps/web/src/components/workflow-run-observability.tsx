// Workflow run progress bar and ArtifactPreview-powered structured step output card.
import type { WorkflowStepRunView } from '@hare/definition'
import { CheckIcon, CopyIcon, SearchIcon, XIcon } from 'lucide-react'
import { useMemo } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { summarizeWorkflowRunSteps, type WorkflowRunFilterStatus } from '@/lib/multi-agent-ux'
import { cn } from '@/lib/utils'

const RUN_FILTER_OPTIONS: ReadonlyArray<{ value: WorkflowRunFilterStatus; label: string }> = [
	{ value: 'all', label: 'All' },
	{ value: 'active', label: 'Active' },
	{ value: 'completed', label: 'Completed' },
	{ value: 'failed', label: 'Failed' },
]

/** Status pill filters and optional search input for the workflow runs sidebar. */
export function WorkflowRunFilterBar({
	statusFilter,
	searchQuery,
	showSearch,
	onStatusFilterChange,
	onSearchQueryChange,
}: {
	statusFilter: WorkflowRunFilterStatus
	searchQuery: string
	showSearch: boolean
	onStatusFilterChange: (next: WorkflowRunFilterStatus) => void
	onSearchQueryChange: (next: string) => void
}) {
	return (
		<div className="flex flex-col gap-2">
			<div
				className="flex flex-wrap items-center gap-1"
				role="group"
				aria-label="Filter runs by status"
			>
				{RUN_FILTER_OPTIONS.map((option) => (
					<Button
						key={option.value}
						type="button"
						size="xs"
						variant={statusFilter === option.value ? 'default' : 'outline'}
						aria-pressed={statusFilter === option.value}
						onClick={() => onStatusFilterChange(option.value)}
					>
						{option.label}
					</Button>
				))}
			</div>
			{showSearch && (
				<div className="flex items-center gap-1.5">
					<div className="relative flex-1">
						<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<Input
							value={searchQuery}
							onChange={(e) => onSearchQueryChange(e.target.value)}
							placeholder="Filter runs…"
							aria-label="Filter workflow runs"
							className="h-8 pl-8 text-xs"
						/>
					</div>
					{searchQuery && (
						<Button
							type="button"
							size="icon-xs"
							variant="ghost"
							aria-label="Clear run search"
							onClick={() => onSearchQueryChange('')}
						>
							<XIcon className="size-3.5" />
						</Button>
					)}
				</div>
			)}
		</div>
	)
}

/** Visual step completion bar and live state counters for a workflow run, exported for SSR testing. */
export function WorkflowRunProgressBar({ steps }: { steps: readonly WorkflowStepRunView[] }) {
	const progress = useMemo(() => summarizeWorkflowRunSteps(steps), [steps])
	if (progress.total === 0) return null
	const doneCount = progress.completed + progress.skipped

	return (
		<div
			className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-xs"
			data-workflow-run-progress
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="font-medium text-foreground tabular-nums">
					{doneCount} of {progress.total} {progress.total === 1 ? 'step' : 'steps'} complete (
					{progress.progressPct}%)
				</span>
				<div className="flex flex-wrap items-center gap-1.5">
					{progress.running > 0 && (
						<Badge variant="default" className="text-[10px] tabular-nums">
							{progress.running} running
						</Badge>
					)}
					{progress.waitingApproval > 0 && (
						<Badge
							variant="outline"
							className="border-amber-500/50 text-[10px] text-amber-700 tabular-nums dark:text-amber-300"
						>
							{progress.waitingApproval} awaiting approval
						</Badge>
					)}
					{progress.failed > 0 && (
						<Badge variant="destructive" className="text-[10px] tabular-nums">
							{progress.failed} failed
						</Badge>
					)}
					{progress.skipped > 0 && (
						<Badge variant="secondary" className="text-[10px] tabular-nums">
							{progress.skipped} skipped
						</Badge>
					)}
				</div>
			</div>
			<div
				className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
				role="progressbar"
				aria-label="Workflow step completion"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={progress.progressPct}
			>
				<div
					className={cn(
						'h-full rounded-full transition-all duration-300',
						progress.failed > 0 ? 'bg-destructive' : 'bg-primary',
					)}
					style={{ width: `${progress.progressPct}%` }}
				/>
			</div>
		</div>
	)
}

/** Structured workflow step output rendered through ArtifactPreview with copy action. */
export function WorkflowStepOutputCard({
	stepId,
	outputJson,
	copied,
	onCopy,
}: {
	stepId: string
	outputJson: string
	copied: boolean
	onCopy: () => void
}) {
	return (
		<div className="overflow-hidden rounded-md border bg-muted/40">
			<div className="flex items-center justify-between border-b px-2.5 py-1 text-muted-foreground text-xs">
				<span>Structured output</span>
				<Button type="button" variant="ghost" size="xs" onClick={onCopy}>
					{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
					{copied ? 'Copied' : 'Copy JSON'}
				</Button>
			</div>
			<ArtifactPreview
				content={outputJson}
				contentType="json"
				toolName={`step-${stepId}`}
				className="max-h-72"
			/>
		</div>
	)
}
