// An agent's workflow runs: start one, watch its steps, answer its approvals and cancel it.
import {
	isRunActive,
	WORKFLOW_LIMITS,
	type WorkflowRunStatus,
	type WorkflowRunView,
	type WorkflowStepRunView,
} from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckIcon, CopyIcon, PlayIcon } from 'lucide-react'
import { memo, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useCopyToClipboard } from 'usehooks-ts'
import { MessageResponse } from '@/components/ai-elements/message'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { formatMicroUsd } from '@/lib/format'
import {
	type AgentRef,
	answerApproval,
	cancelWorkflowRun,
	formatRunDuration,
	formatStepOutput,
	isAwaitingApproval,
	messageOf,
	RUN_STATUS_LABEL,
	startWorkflowRun,
	stepStatusLabel,
	TRIGGER_LABEL,
	workflowRunQuery,
	workflowRunsKey,
	workflowRunsQuery,
} from '@/lib/workflow-runs'
import { useHareDb, useWorkflowRunsLive } from '@/lib/db'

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

/** Shows a run the server just returned at once, and refreshes the list beside it. */
function useRunUpdate(agent: AgentRef) {
	const queryClient = useQueryClient()
	return async (run: WorkflowRunView) => {
		const { queryKey } = workflowRunQuery({ ...agent, runId: run.runId })
		// A poll sent before this answer would otherwise put the old state back when it lands.
		await queryClient.cancelQueries({ queryKey })
		queryClient.setQueryData(queryKey, run)
		return queryClient.invalidateQueries({ queryKey: workflowRunsQuery(agent).queryKey })
	}
}

export function RunForm({
	agent,
	workflows,
	onStarted,
}: {
	agent: AgentRef
	workflows: ReadonlyArray<{ name: string; description: string }>
	onStarted: (runId: string) => void
}) {
	const id = useId()
	const [chosen, setChosen] = useState(workflows[0]?.name ?? '')
	const workflow = workflows.find((w) => w.name === chosen) ?? workflows[0]
	const [input, setInput] = useState('')
	// One key per filled-in form: a double press, or a retry after a lost answer, starts one run.
	const key = useRef<string | null>(null)
	const queryClient = useQueryClient()
	const update = useRunUpdate(agent)
	const start = useMutation({
		mutationFn: () => {
			key.current ??= crypto.randomUUID()
			return startWorkflowRun({
				...agent,
				workflow: workflow?.name ?? '',
				input,
				idempotencyKey: key.current,
			})
		},
		onSuccess: async (run) => {
			key.current = null
			setInput('')
			onStarted(run.runId)
			await update(run)
			await queryClient.invalidateQueries({ queryKey: workflowRunsQuery(agent).queryKey })
		},
	})
	const changed = () => {
		key.current = null
		start.reset()
	}
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault()
				if (!start.isPending) start.mutate()
			}}
		>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor={`${id}-workflow`}>Workflow</FieldLabel>
					<Select
						value={workflow?.name}
						disabled={start.isPending}
						onValueChange={(name) => {
							setChosen(name)
							changed()
						}}
					>
						<SelectTrigger id={`${id}-workflow`} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{workflows.map(({ name }) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{workflow?.description && (
						<p className="break-words text-muted-foreground text-sm">{workflow.description}</p>
					)}
				</Field>
				<Field data-invalid={start.isError}>
					<FieldLabel htmlFor={`${id}-input`}>Input</FieldLabel>
					<Textarea
						id={`${id}-input`}
						value={input}
						readOnly={start.isPending}
						rows={3}
						maxLength={WORKFLOW_LIMITS.inputChars}
						placeholder="What the run should work on"
						aria-describedby={start.isError ? `${id}-error` : undefined}
						onChange={(e) => {
							setInput(e.target.value)
							changed()
						}}
					/>
					{start.isError && (
						<FieldError id={`${id}-error`} errors={[{ message: messageOf(start.error) }]} />
					)}
				</Field>
				<Button type="submit" className="self-start" disabled={start.isPending || !workflow}>
					{start.isPending ? <Spinner /> : <PlayIcon />}
					Run
				</Button>
			</FieldGroup>
		</form>
	)
}

type RunStatusFilter = 'all' | 'active' | 'failed'

export function RunList({ agent, openRunId }: { agent: AgentRef; openRunId: string | undefined }) {
	const queryClient = useQueryClient()
	const runs = useQuery(workflowRunsQuery(agent))
	const liveRuns = useWorkflowRunsLive(agent)
	const [statusFilter, setStatusFilter] = useState<RunStatusFilter>('all')
	const { data, isPending, isError } = runs
	const items = useMemo(() => liveRuns.data ?? data?.runs ?? [], [liveRuns.data, data?.runs])
	const filteredItems = useMemo(() => {
		if (statusFilter === 'all') return items
		if (statusFilter === 'active') return items.filter((r) => isRunActive(r.status))
		return items.filter((r) => r.status === 'failed')
	}, [items, statusFilter])
	const prefetchRun = (runId: string) => {
		void queryClient.prefetchQuery(workflowRunQuery({ ...agent, runId }))
	}
	if (isPending) return <Skeleton className="h-24 w-full" />
	if (isError && !data) return <LoadError title="Could not load runs" query={runs} />
	if (items.length === 0)
		return <p className="text-muted-foreground text-sm">Your runs will be listed here.</p>
	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-1" role="group" aria-label="Filter runs by status">
				{(['all', 'active', 'failed'] as const).map((filter) => (
					<Button
						key={filter}
						type="button"
						size="xs"
						variant={statusFilter === filter ? 'default' : 'outline'}
						aria-pressed={statusFilter === filter}
						onClick={() => setStatusFilter(filter)}
					>
						{filter === 'all' ? 'All' : filter === 'active' ? 'Active' : 'Failed'}
					</Button>
				))}
			</div>
			{filteredItems.length === 0 ? (
				<p className="text-muted-foreground text-sm">No runs match this filter.</p>
			) : (
				<ul className="flex flex-col gap-1" aria-label="Runs">
					{filteredItems.map((run) => (
						<li key={run.runId}>
							<Link
								to="/workflows/$agentId"
								params={{ agentId: agent.agentId }}
								search={{ run: run.runId }}
								aria-current={run.runId === openRunId ? 'true' : undefined}
								onMouseEnter={() => prefetchRun(run.runId)}
								onFocus={() => prefetchRun(run.runId)}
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
					))}
				</ul>
			)}
		</div>
	)
}

export function RunDetail({ agent, runId }: { agent: AgentRef; runId: string }) {
	const db = useHareDb()
	const query = useQuery(workflowRunQuery({ ...agent, runId }))
	const { data: run, isPending, error, refetch } = query
	const update = useRunUpdate(agent)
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
					{(() => {
						const duration = formatRunDuration(run.createdAt, run.endedAt)
						return duration ? ` · ${duration}` : null
					})()}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				{run.steps.filter(isAwaitingApproval).map((step) => (
					<Approval key={step.id} agent={agent} runId={runId} step={step} />
				))}
				{run.error && (
					<p role="alert" className="break-words text-destructive text-sm">
						{run.error}
					</p>
				)}
				{run.input && (
					<section className="flex flex-col gap-1" aria-label="Run input">
						<h3 className="font-medium text-sm">Input</h3>
						<p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
							{run.input}
						</p>
					</section>
				)}
				<p role="status" className="sr-only">
					{run.steps.map((step) => `${step.id}: ${stepStatusLabel(step)}`).join(', ')}
				</p>
				<ol className="flex flex-col gap-4" aria-label="Steps">
					{run.steps.map((step) => (
						<RunStep key={step.id} step={step} />
					))}
				</ol>
			</CardContent>
		</Card>
	)
}

const RunStep = memo(function RunStep({ step }: { step: WorkflowStepRunView }) {
	const [, copy] = useCopyToClipboard()
	const [copied, setCopied] = useState(false)
	const outputJson = useMemo(() => formatStepOutput(step.output), [step.output])
	const duration = formatRunDuration(step.startedAt, step.endedAt)
	const hasBody = Boolean(
		step.error || outputJson !== null || (step.text && !isAwaitingApproval(step)),
	)
	const summary = (
		<>
			<span className="break-all font-medium text-sm">{step.id}</span>
			<Badge variant={step.status === 'failed' ? 'destructive' : 'outline'}>
				{step.status === 'running' && <Spinner aria-hidden="true" />}
				{stepStatusLabel(step)}
			</Badge>
			{duration && <span className="text-muted-foreground text-xs tabular-nums">{duration}</span>}
			{step.costMicroUsd > 0 && (
				<span className="text-muted-foreground text-xs">{formatMicroUsd(step.costMicroUsd)}</span>
			)}
		</>
	)
	const handleCopy = (value: string) => {
		void copy(value).then((ok) => {
			if (!ok) return
			setCopied(true)
			window.setTimeout(() => setCopied(false), 1500)
		})
	}
	return (
		<li aria-label={`Step ${step.id}`}>
			{hasBody ? (
				<Task defaultOpen>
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
								<div className="rounded-md border bg-muted/40">
									<div className="flex items-center justify-between border-b px-2.5 py-1 text-muted-foreground text-xs">
										<span>Structured output</span>
										<Button
											type="button"
											variant="ghost"
											size="xs"
											onClick={() => handleCopy(outputJson)}
										>
											{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
											{copied ? 'Copied' : 'Copy JSON'}
										</Button>
									</div>
									<pre className="max-h-64 overflow-auto p-2.5 font-mono text-xs">{outputJson}</pre>
								</div>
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
