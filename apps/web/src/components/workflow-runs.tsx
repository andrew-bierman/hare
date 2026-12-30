// An agent's workflow runs: watch runs & steps, answer approvals, and cancel active runs.
import {
	isRunActive,
	type WorkflowRunStatus,
	type WorkflowRunSummary,
	type WorkflowStepRunView,
} from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, CopyIcon } from 'lucide-react'
import { memo, useCallback, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { MessageResponse } from '@/components/ai-elements/message'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { RunForm, useRunUpdate } from '@/components/workflow-run-form'
import {
	countWorkflowRunsByStatus,
	LiveRunDuration,
	WorkflowRunFilterBar,
	WorkflowRunProgressBar,
	WorkflowStepOutputCard,
} from '@/components/workflow-run-observability'
import { useHareDb, useWorkflowRunsLive } from '@/lib/db'
import { formatMicroUsd } from '@/lib/format'
import { filterWorkflowRuns, type WorkflowRunFilterStatus } from '@/lib/multi-agent-ux'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import {
	type AgentRef,
	answerApproval,
	cancelWorkflowRun,
	formatStepOutput,
	isAwaitingApproval,
	messageOf,
	RUN_STATUS_LABEL,
	stepStatusLabel,
	TRIGGER_LABEL,
	workflowRunQuery,
	workflowRunsKey,
	workflowRunsQuery,
} from '@/lib/workflow-runs'

export { RunForm }

function RunStatus({ status }: { status: WorkflowRunStatus }) {
	const variant =
		status === 'failed' ? 'destructive' : isRunActive(status) ? 'default' : 'secondary'
	return (
		<Badge variant={variant}>
			{(status === 'running' || status === 'queued') && <Spinner aria-hidden="true" />}
			{RUN_STATUS_LABEL[status]}
		</Badge>
	)
}

const RunListRow = memo(function RunListRow({
	agentId,
	run,
	isCurrent,
	onPrefetch,
}: {
	agentId: string
	run: WorkflowRunSummary
	isCurrent: boolean
	onPrefetch: (runId: string) => void
}) {
	return (
		<li>
			<Link
				to="/workflows/$agentId"
				params={{ agentId }}
				search={{ run: run.runId }}
				aria-current={isCurrent ? 'true' : undefined}
				onMouseEnter={() => onPrefetch(run.runId)}
				onFocus={() => onPrefetch(run.runId)}
				className="flex items-center gap-3 rounded-lg px-3 py-2 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current]:bg-muted"
			>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate font-medium text-sm">{run.workflow}</span>
					<span className="text-muted-foreground text-xs">
						<LocalDateTime value={run.createdAt} />
					</span>
				</span>
				<RunStatus status={run.status} />
			</Link>
		</li>
	)
})

export function RunList({ agent, openRunId }: { agent: AgentRef; openRunId: string | undefined }) {
	const queryClient = useQueryClient()
	const runs = useQuery(workflowRunsQuery(agent))
	const liveRuns = useWorkflowRunsLive(agent)
	const [statusFilter, setStatusFilter] = useState<WorkflowRunFilterStatus>('all')
	const [searchQuery, setSearchQuery] = useState('')
	const { data, isPending, isError } = runs
	const items = useMemo(() => liveRuns.data ?? data?.runs ?? [], [liveRuns.data, data?.runs])
	const counts = useMemo(() => countWorkflowRunsByStatus(items), [items])
	const filteredItems = useMemo(
		() => filterWorkflowRuns(items, { status: statusFilter, query: searchQuery }),
		[items, statusFilter, searchQuery],
	)
	const prefetchRun = useCallback(
		(runId: string) => {
			void queryClient.prefetchQuery(workflowRunQuery({ ...agent, runId }))
		},
		[queryClient, agent],
	)
	if (isPending) return <Skeleton className="h-24 w-full" />
	if (isError && !data) return <LoadError title="Could not load runs" query={runs} />
	if (items.length === 0)
		return <p className="text-muted-foreground text-sm">Your runs will be listed here.</p>
	const hasActiveFilter = statusFilter !== 'all' || searchQuery.trim().length > 0
	return (
		<div className="flex flex-col gap-2">
			<WorkflowRunFilterBar
				statusFilter={statusFilter}
				searchQuery={searchQuery}
				showSearch={items.length > 2}
				counts={counts}
				onStatusFilterChange={setStatusFilter}
				onSearchQueryChange={setSearchQuery}
			/>
			{filteredItems.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-sm">
					<span>No runs match this filter.</span>
					{hasActiveFilter && (
						<Button
							type="button"
							size="xs"
							variant="outline"
							onClick={() => {
								setStatusFilter('all')
								setSearchQuery('')
							}}
						>
							Clear filters
						</Button>
					)}
				</div>
			) : (
				<ul className="flex flex-col gap-1" aria-label="Runs">
					{filteredItems.map((run) => (
						<RunListRow
							key={run.runId}
							agentId={agent.agentId}
							run={run}
							isCurrent={run.runId === openRunId}
							onPrefetch={prefetchRun}
						/>
					))}
				</ul>
			)}
		</div>
	)
}

interface BulkStepToggle {
	open: boolean
	version: number
}

const stepHasBody = (step: WorkflowStepRunView): boolean =>
	Boolean(
		step.error ||
		(step.output !== null && step.output !== undefined) ||
		(step.text && !isAwaitingApproval(step)),
	)

export function RunDetail({ agent, runId }: { agent: AgentRef; runId: string }) {
	const db = useHareDb()
	const query = useQuery(workflowRunQuery({ ...agent, runId }))
	const { data: run, isPending, error, refetch } = query
	const update = useRunUpdate(agent)
	const { copied: copiedField, copy } = useCopyFeedback<'input' | 'error'>()
	const [bulkToggle, setBulkToggle] = useState<BulkStepToggle>({ open: true, version: 0 })
	const cancel = useMutation({
		mutationFn: async () => {
			const runsCollection = db.workflowRuns(agent)
			if (runsCollection.has(runId)) {
				await runsCollection
					.update(runId, (draft) => {
						draft.status = 'cancelled'
					})
					.when('settled')
				return (await refetch()).data ?? { ...run!, status: 'cancelled' as const }
			}
			return cancelWorkflowRun({ ...agent, runId })
		},
		onSuccess: update,
		onError: async (failure) => {
			toast.error(messageOf(failure))
			await refetch()
		},
	})
	if (isPending) return <Skeleton className="h-64 w-full" />
	if (!run) {
		if (!/not found/i.test(messageOf(error)))
			return <LoadError title="Could not load this run" query={query} />
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>Run not found</EmptyTitle>
					<EmptyDescription>
						It may be too old to be kept, or belong to someone else.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		)
	}
	const expandableCount = run.steps.reduce((acc, step) => acc + (stepHasBody(step) ? 1 : 0), 0)
	return (
		<Card role="region" aria-label={`Run of ${run.workflow}`}>
			<CardHeader>
				<div className="flex flex-wrap items-center gap-2">
					<CardTitle className="min-w-0 break-words">{run.workflow}</CardTitle>
					<RunStatus status={run.status} />
					{isRunActive(run.status) && (
						<div className="ml-auto">
							<ConfirmButton
								label="Cancel run"
								variant="outline"
								size="sm"
								title={`Cancel this run of ${run.workflow}?`}
								description="Its steps stop now. What it has done or spent so far stays."
								pending={cancel.isPending}
								onConfirm={() => cancel.mutate()}
							/>
						</div>
					)}
				</div>
				<CardDescription>
					{TRIGGER_LABEL[run.trigger]} · <LocalDateTime value={run.createdAt} /> ·{' '}
					{formatMicroUsd(run.costMicroUsd)}
					<LiveRunDuration
						startedAt={run.createdAt}
						endedAt={run.endedAt}
						active={isRunActive(run.status)}
						prefix=" · "
					/>
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				<WorkflowRunProgressBar steps={run.steps} />
				{run.steps.filter(isAwaitingApproval).map((step) => (
					<Approval key={step.id} agent={agent} runId={runId} step={step} />
				))}
				{run.error && (
					<div className="flex items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
						<p role="alert" className="min-w-0 flex-1 break-words text-destructive text-sm">
							{run.error}
						</p>
						<Button
							type="button"
							size="xs"
							variant="ghost"
							className="shrink-0"
							onClick={() => void copy(run.error ?? '', { key: 'error' })}
						>
							{copiedField === 'error' ? (
								<CheckIcon aria-hidden="true" />
							) : (
								<CopyIcon aria-hidden="true" />
							)}
							{copiedField === 'error' ? 'Copied' : 'Copy error'}
						</Button>
					</div>
				)}
				{run.input && (
					<section className="flex flex-col gap-1" aria-label="Run input">
						<div className="flex items-center justify-between gap-2">
							<h3 className="font-medium text-sm">Input</h3>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() => void copy(run.input, { key: 'input' })}
							>
								{copiedField === 'input' ? (
									<CheckIcon aria-hidden="true" />
								) : (
									<CopyIcon aria-hidden="true" />
								)}
								{copiedField === 'input' ? 'Copied' : 'Copy input'}
							</Button>
						</div>
						<p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
							{run.input}
						</p>
					</section>
				)}
				<p role="status" className="sr-only">
					{run.steps.map((step) => `${step.id}: ${stepStatusLabel(step)}`).join(', ')}
				</p>
				<div className="flex flex-col gap-3">
					{expandableCount >= 2 && (
						<div className="flex items-center justify-between gap-2">
							<h3 className="font-medium text-sm">Steps ({run.steps.length})</h3>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() =>
									setBulkToggle((prev) => ({
										open: !prev.open,
										version: prev.version + 1,
									}))
								}
							>
								{bulkToggle.open ? (
									<ChevronsDownUpIcon aria-hidden="true" />
								) : (
									<ChevronsUpDownIcon aria-hidden="true" />
								)}
								{bulkToggle.open ? 'Collapse all' : 'Expand all'}
							</Button>
						</div>
					)}
					<ol className="flex flex-col gap-4" aria-label="Steps">
						{run.steps.map((step, index) => (
							<RunStep key={step.id} step={step} index={index} bulkToggle={bulkToggle} />
						))}
					</ol>
				</div>
			</CardContent>
		</Card>
	)
}

const RunStep = memo(function RunStep({
	step,
	index,
	bulkToggle,
}: {
	step: WorkflowStepRunView
	index: number
	bulkToggle: BulkStepToggle
}) {
	const { copied, copy } = useCopyFeedback()
	const [openState, setOpenState] = useState<{ open: boolean; version: number }>({
		open: bulkToggle.open,
		version: bulkToggle.version,
	})
	const isOpen = openState.version === bulkToggle.version ? openState.open : bulkToggle.open
	const outputJson = useMemo(() => formatStepOutput(step.output), [step.output])
	const hasBody = Boolean(
		step.error || outputJson !== null || (step.text && !isAwaitingApproval(step)),
	)
	const summary = (
		<>
			<span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[11px] text-muted-foreground tabular-nums">
				{index + 1}
			</span>
			<span className="break-all font-medium text-sm">{step.id}</span>
			<Badge variant={step.status === 'failed' ? 'destructive' : 'outline'}>
				{step.status === 'running' && <Spinner aria-hidden="true" />}
				{stepStatusLabel(step)}
			</Badge>
			<LiveRunDuration
				startedAt={step.startedAt}
				endedAt={step.endedAt}
				active={step.status === 'running'}
				className="text-muted-foreground text-xs"
			/>
			{step.costMicroUsd > 0 && (
				<span className="text-muted-foreground text-xs tabular-nums">
					{formatMicroUsd(step.costMicroUsd)}
				</span>
			)}
		</>
	)
	const handleCopy = (value: string) => {
		void copy(value)
	}
	return (
		<li aria-label={`Step ${step.id}`}>
			{hasBody ? (
				<Task
					open={isOpen}
					onOpenChange={(nextOpen) => setOpenState({ open: nextOpen, version: bulkToggle.version })}
				>
					<TaskTrigger title={step.id}>
						<button
							type="button"
							className="flex min-w-0 cursor-pointer flex-wrap items-center gap-2 text-left"
						>
							{summary}
						</button>
					</TaskTrigger>
					<TaskContent className="mt-2">
						{step.error && (
							<TaskItem className="break-words text-destructive text-sm">{step.error}</TaskItem>
						)}
						{step.text && !isAwaitingApproval(step) && (
							<TaskItem className="min-w-0 break-words text-sm text-foreground">
								<MessageResponse>{step.text}</MessageResponse>
							</TaskItem>
						)}
						{outputJson !== null && (
							<TaskItem className="min-w-0">
								<WorkflowStepOutputCard
									stepId={step.id}
									outputJson={outputJson}
									copied={copied === true}
									onCopy={() => handleCopy(outputJson)}
								/>
							</TaskItem>
						)}
					</TaskContent>
				</Task>
			) : (
				<div className="flex min-w-0 flex-wrap items-center gap-2">{summary}</div>
			)}
		</li>
	)
})

function Approval({
	agent,
	runId,
	step,
}: {
	agent: AgentRef
	runId: string
	step: WorkflowStepRunView
}) {
	const id = useId()
	const [reason, setReason] = useState('')
	const queryClient = useQueryClient()
	const update = useRunUpdate(agent)
	const answer = useMutation({
		mutationFn: (approved: boolean) =>
			answerApproval({ ...agent, runId, stepId: step.id, approved, reason }),
		onSuccess: update,
		// Most likely it was answered somewhere else, so say so and show the run as it is now.
		onError: async (error) => {
			toast.error(messageOf(error))
			await queryClient.invalidateQueries({ queryKey: workflowRunsKey(agent) })
		},
	})
	return (
		<section
			className="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-4"
			aria-label={`Approval ${step.id}`}
		>
			<h3 className="font-medium text-sm">Your approval is needed</h3>
			{step.text && (
				<div className="min-w-0 break-words text-sm">
					<MessageResponse>{step.text}</MessageResponse>
				</div>
			)}
			<Field>
				<FieldLabel htmlFor={id}>Reason (optional)</FieldLabel>
				<Textarea
					id={id}
					rows={2}
					maxLength={1_000}
					value={reason}
					onChange={(e) => setReason(e.target.value)}
				/>
			</Field>
			<div className="flex gap-2">
				<Button
					aria-busy={answer.isPending}
					disabled={answer.isPending}
					onClick={() => answer.mutate(true)}
				>
					Approve
				</Button>
				<Button
					variant="outline"
					aria-busy={answer.isPending}
					disabled={answer.isPending}
					onClick={() => answer.mutate(false)}
				>
					Reject
				</Button>
			</div>
		</section>
	)
}
