// Workflow run progress bar, live elapsed duration leaf, and ArtifactPreview-powered step output card.
import { isRunActive, type WorkflowStepRunView } from '@hare/definition'
import { CheckIcon, CopyIcon, SearchIcon, XIcon } from 'lucide-react'
import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDuration } from '@/lib/activity'
import {
	summarizeWorkflowRunSteps,
	type WorkflowRunFilterStatus,
	type WorkflowRunSummaryLike,
} from '@/lib/multi-agent-ux'
import { getSecondTickerSnapshot, subscribeSecondTicker } from '@/lib/tool-call-summary'
import { cn } from '@/lib/utils'
import { formatRunDuration } from '@/lib/workflow-runs'

export interface WorkflowRunStatusCounts {
	all: number
	active: number
	completed: number
	failed: number
}

/** Single-pass status bucket counts for workflow run filter pills. */
export function countWorkflowRunsByStatus(
	runs: readonly Pick<WorkflowRunSummaryLike, 'status'>[],
): WorkflowRunStatusCounts {
	let active = 0
	let completed = 0
	let failed = 0
	for (const run of runs) {
		if (isRunActive(run.status)) {
			active += 1
		} else if (run.status === 'completed') {
			completed += 1
		} else if (run.status === 'failed' || run.status === 'cancelled') {
			failed += 1
		}
	}
	return {
		all: runs.length,
		active,
		completed,
		failed,
	}
}

const noopSubscribe = () => () => undefined

/**
 * Isolated 1 Hz elapsed duration leaf for active workflow runs & running steps.
 * Subscribes to the shared second ticker ONLY while `active && endedAt === null` so completed
 * runs incur zero timers and parent cards never re-render on ticks.
 */
export const LiveRunDuration = memo(function LiveRunDuration({
	startedAt,
	endedAt,
	active,
	prefix,
	className,
}: {
	startedAt: number | null
	endedAt: number | null
	active: boolean
	prefix?: string
	className?: string
}) {
	const ticking = active && startedAt !== null && endedAt === null
	// Deterministic server snapshot (0 elapsed at `startedAt`) avoids hydration mismatches.
	const getServerSnapshot = useCallback(() => startedAt ?? 0, [startedAt])
	const now = useSyncExternalStore(
		ticking ? subscribeSecondTicker : noopSubscribe,
		getSecondTickerSnapshot,
		getServerSnapshot,
	)

	const text =
		endedAt !== null
			? formatRunDuration(startedAt, endedAt)
			: ticking
				? formatDuration(Math.max(0, now - startedAt))
				: null

	if (!text) return null
	return (
		<span className={cn('tabular-nums', className)} data-live-duration={ticking ? 'true' : 'false'}>
			{prefix}
			{text}
		</span>
	)
})

const RUN_FILTER_OPTIONS: ReadonlyArray<{ value: WorkflowRunFilterStatus; label: string }> = [
	{ value: 'all', label: 'All' },
	{ value: 'active', label: 'Active' },
	{ value: 'completed', label: 'Completed' },
	{ value: 'failed', label: 'Failed' },
]

/** Status pill filters (with optional live counts) and search input for the workflow runs sidebar. */
export const WorkflowRunFilterBar = memo(function WorkflowRunFilterBar({
	statusFilter,
	searchQuery,
	showSearch,
	counts,
	onStatusFilterChange,
	onSearchQueryChange,
}: {
	statusFilter: WorkflowRunFilterStatus
	searchQuery: string
	showSearch: boolean
	counts?: WorkflowRunStatusCounts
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
				{RUN_FILTER_OPTIONS.map((option) => {
					const count = counts?.[option.value]
					return (
						<Button
							key={option.value}
							type="button"
							size="xs"
							variant={statusFilter === option.value ? 'default' : 'outline'}
							aria-pressed={statusFilter === option.value}
							onClick={() => onStatusFilterChange(option.value)}
						>
							{count !== undefined ? `${option.label} (${count})` : option.label}
						</Button>
					)
				})}
			</div>
			{showSearch && (
				<div className="flex items-center gap-1.5">
					<div className="relative flex-1">
						<SearchIcon
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
						/>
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
							<XIcon aria-hidden="true" className="size-3.5" />
						</Button>
					)}
				</div>
			)}
		</div>
	)
})

/** Visual step completion bar and live state counters for a workflow run, exported for SSR testing. */
export const WorkflowRunProgressBar = memo(function WorkflowRunProgressBar({
	steps,
}: {
	steps: readonly WorkflowStepRunView[]
}) {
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
})

/** Structured workflow step output rendered through ArtifactPreview with copy action. */
export const WorkflowStepOutputCard = memo(function WorkflowStepOutputCard({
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
})
