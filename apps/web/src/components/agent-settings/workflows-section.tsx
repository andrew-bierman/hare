// The agent's workflows: each a card with its steps in order, edited in the settings form and checked by the
// definition's own schema. Editing the list itself lives in `lib/workflow-edit.ts`.
import { WORKFLOW_LIMITS } from '@hare/definition'
import { useStore } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import {
	ArrowRightIcon,
	ChevronDownIcon,
	CopyIcon,
	PlayIcon,
	PlusIcon,
	SearchIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react'
import { Fragment, memo, useCallback, useMemo, useRef, useState } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldError, FieldGroup, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { problemNames } from '@/lib/settings-groups'
import { firstMessage, revalidate, STEP_TYPES } from '@/lib/workflow-controls'
import {
	addStep,
	canAddStep,
	canAddWorkflow,
	moveStep,
	removeStep,
	starterWorkflow,
	toWorkflowName,
	WORKFLOW_STARTERS,
	type Workflow,
	type WorkflowStepType,
} from '@/lib/workflow-edit'
import {
	duplicateWorkflowDraft,
	summarizeWorkflowPipeline,
	summarizeWorkflowsFleet,
} from '@/lib/workflows-builder-ux'
import {
	MoreOptions,
	TextControl,
	useOpenWithProblem,
	useProblem,
	type WorkflowFieldProps,
} from './workflow-controls'
import { StepCard } from './workflow-step-card'

/** Stable React keys for rows that move, so an open group and the focus go along with their row. */
function useRowKeys(count: number) {
	const next = useRef(count)
	const [keys, setKeys] = useState(() => Array.from({ length: count }, (_, i) => i))
	const add = useCallback(() => {
		const key = next.current++
		setKeys((current) => [...current, key])
		return key
	}, [])
	const remove = useCallback((index: number) => {
		setKeys((current) => current.filter((_, i) => i !== index))
	}, [])
	const move = useCallback((index: number, by: -1 | 1) => {
		setKeys((current) => {
			const moved = [...current]
			moved.splice(index + by, 0, ...moved.splice(index, 1))
			return moved
		})
	}, [])
	return { keys, add, remove, move }
}

const STEP_PILL_TONE: Record<WorkflowStepType, string> = {
	agent: 'bg-muted text-foreground',
	approval: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
	sleep: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
}

export function WorkflowsSection({
	form,
	disabled,
	agentId,
	hasSavedWorkflows,
}: WorkflowFieldProps & {
	agentId: string
	/** Only a saved workflow can run. */
	hasSavedWorkflows: boolean
}) {
	const workflows = useStore(form.store, (s) => s.values.workflows)
	const { keys: rowKeys, add: addRowKey, remove: removeRowKey } = useRowKeys(workflows.length)
	const [added, setAdded] = useState<number | null>(null)
	const [search, setSearch] = useState('')
	const listProblem = useStore(form.store, (s) => firstMessage(s.fieldMeta.workflows?.errors ?? []))

	const fleetSummary = useMemo(() => summarizeWorkflowsFleet(workflows), [workflows])
	const canAddMore = canAddWorkflow(workflows)

	const visibleWorkflows = useMemo(() => {
		const q = search.trim().toLowerCase()
		return workflows
			.map((workflow, index) => ({ workflow, index, key: rowKeys[index] }))
			.filter(({ workflow }) => {
				if (!q) return true
				return (
					workflow.name.toLowerCase().includes(q) ||
					(workflow.description?.toLowerCase().includes(q) ?? false) ||
					workflow.steps.some((step) => step.id.toLowerCase().includes(q))
				)
			})
	}, [workflows, rowKeys, search])

	const handleRemoveWorkflow = useCallback(
		(index: number) => {
			removeRowKey(index)
			const current = form.state.values.workflows
			form.setFieldValue(
				'workflows',
				current.filter((_, at) => at !== index),
			)
			revalidate(form)
		},
		[form, removeRowKey],
	)

	const handleDuplicateWorkflow = useCallback(
		(index: number) => {
			const current = form.state.values.workflows
			const source = current[index]
			if (!source || !canAddWorkflow(current)) return
			setAdded(addRowKey())
			form.setFieldValue('workflows', [...current, duplicateWorkflowDraft(source, current)])
			revalidate(form)
		},
		[form, addRowKey],
	)

	return (
		<SettingsSection
			title="Workflows"
			description="Steps that run in order, by themselves: agent turns, waits, and approvals from you."
			footer={
				hasSavedWorkflows && (
					<Button asChild variant="outline" size="sm" className="self-start">
						<Link to="/workflows/$agentId" params={{ agentId }}>
							<PlayIcon />
							Run workflows
						</Link>
					</Button>
				)
			}
		>
			{fleetSummary.total > 0 && (
				<div className="flex flex-wrap items-center gap-1.5 text-xs" data-workflows-fleet-summary>
					<Badge variant="outline" className="font-mono text-[11px] tabular-nums">
						{fleetSummary.total} / {fleetSummary.max} workflows
					</Badge>
					<Badge variant="secondary" className="text-[11px] tabular-nums">
						{fleetSummary.totalSteps} {fleetSummary.totalSteps === 1 ? 'step' : 'steps'}
					</Badge>
					{fleetSummary.webhookCount > 0 && (
						<Badge variant="outline" className="text-[11px]">
							Webhook trigger active
						</Badge>
					)}
					{fleetSummary.approvalWorkflowCount > 0 && (
						<Badge
							variant="outline"
							className="border-amber-500/40 text-[11px] text-amber-700 dark:text-amber-300"
						>
							{fleetSummary.approvalWorkflowCount} approval-gated
						</Badge>
					)}
				</div>
			)}
			{workflows.length > 2 && (
				<div className="flex max-w-sm items-center gap-1.5">
					<div className="relative flex-1">
						<SearchIcon
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							value={search}
							onChange={(e) => setSearch(e.target.value)}
							placeholder="Filter workflows by name, description, or step…"
							aria-label="Filter workflows"
							className="pl-8"
						/>
					</div>
					{search && (
						<Button
							type="button"
							size="icon-xs"
							variant="ghost"
							aria-label="Clear workflow filter"
							onClick={() => setSearch('')}
						>
							<XIcon aria-hidden="true" className="size-3.5" />
						</Button>
					)}
				</div>
			)}
			{visibleWorkflows.length === 0 && workflows.length > 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<FieldDescription>No workflows match this filter.</FieldDescription>
					<Button type="button" size="xs" variant="outline" onClick={() => setSearch('')}>
						Clear filter
					</Button>
				</div>
			) : (
				visibleWorkflows.map(({ workflow, index, key }) => (
					<WorkflowCard
						key={key}
						form={form}
						disabled={disabled}
						agentId={agentId}
						workflow={workflow}
						index={index}
						canDuplicate={canAddMore}
						startOpen={key === added || workflows.length === 1}
						onDuplicate={handleDuplicateWorkflow}
						onRemove={handleRemoveWorkflow}
					/>
				))
			)}
			{listProblem && <FieldError errors={[{ message: listProblem }]} />}
			<Field orientation="horizontal">
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button type="button" variant="outline" disabled={disabled || !canAddMore}>
							<PlusIcon />
							Add workflow
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						{WORKFLOW_STARTERS.map((starter) => (
							<DropdownMenuItem
								key={starter.id}
								onSelect={() => {
									setAdded(addRowKey())
									form.setFieldValue('workflows', [
										...workflows,
										starterWorkflow({ starter: starter.id, workflows }),
									])
								}}
							>
								{starter.label}
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				{!canAddMore && (
					<FieldDescription>
						An agent can have {WORKFLOW_LIMITS.workflowsPerAgent} workflows.
					</FieldDescription>
				)}
			</Field>
		</SettingsSection>
	)
}

const WorkflowCard = memo(function WorkflowCard({
	form,
	disabled,
	agentId,
	workflow,
	index,
	canDuplicate,
	startOpen,
	onDuplicate,
	onRemove,
}: WorkflowFieldProps & {
	agentId: string
	workflow: Workflow
	index: number
	canDuplicate: boolean
	startOpen: boolean
	onDuplicate: (index: number) => void
	onRemove: (index: number) => void
}) {
	const name = `workflows[${index}]` as const
	const rows = useRowKeys(workflow.steps.length)
	const addRef = useRef<HTMLButtonElement>(null)
	const hasProblem = useProblem(form, name) !== null
	const [open, setOpen] = useOpenWithProblem({ startOpen, hasProblem })
	const advancedProblem = useStore(form.store, (s) =>
		problemNames(s.fieldMeta).some(
			(n) => n === `${name}.description` || n === `${name}.maxConcurrency`,
		),
	)
	const stepsProblem = useStore(form.store, (s) =>
		firstMessage(s.fieldMeta[`${name}.steps`]?.errors ?? []),
	)
	const pipeline = useMemo(() => summarizeWorkflowPipeline(workflow), [workflow])
	const update = (next: Workflow) => {
		form.setFieldValue(name, next)
		revalidate(form)
	}
	const title = workflow.name || 'Untitled workflow'
	const count = workflow.steps.length
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			className="rounded-lg border"
			role="group"
			aria-label={`Workflow ${title}`}
		>
			<CollapsibleTrigger className="group/trigger flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50">
				<span className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="truncate font-medium text-sm">{title}</span>
					<span className="text-muted-foreground text-sm">
						{count} {count === 1 ? 'step' : 'steps'}
						{workflow.triggers.webhook && ' · starts from the webhook'}
					</span>
					{pipeline.visibleSteps.length > 0 && (
						<span className="flex flex-wrap items-center gap-1 pt-0.5">
							{pipeline.visibleSteps.map((step, stepIdx) => (
								<Fragment key={`${step.id}-${stepIdx}`}>
									{stepIdx > 0 && (
										<ArrowRightIcon
											aria-hidden="true"
											className="size-3 shrink-0 text-muted-foreground/70"
										/>
									)}
									<span
										className={`max-w-28 truncate rounded px-1.5 py-0.5 font-mono text-[10px] ${STEP_PILL_TONE[step.type]}`}
									>
										{step.id}
									</span>
								</Fragment>
							))}
							{pipeline.hiddenCount > 0 && (
								<span className="font-mono text-[10px] text-muted-foreground">
									+{pipeline.hiddenCount} more
								</span>
							)}
						</span>
					)}
				</span>
				{hasProblem && <Badge variant="destructive">Needs fixing</Badge>}
				<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent className="border-t p-3 sm:p-4">
				<FieldSet disabled={disabled} aria-label={`${title} settings`}>
					<FieldGroup>
						<form.Field name={`${name}.name`}>
							{(field) => (
								<TextControl
									label="Workflow name"
									hint="Lowercase letters, numbers and dashes. Scheduled tasks use this name."
									value={field.state.value}
									problem={firstMessage(field.state.meta.errors)}
									onChange={(text) => field.handleChange(toWorkflowName(text))}
									onBlur={field.handleBlur}
								/>
							)}
						</form.Field>
						<form.AppField name={`${name}.triggers.webhook`}>
							{(f) => (
								<f.SwitchField
									label="Start from the webhook"
									hint="Each signed event starts a run, with the event as its input, instead of a chat message."
								/>
							)}
						</form.AppField>
						<ol className="flex flex-col gap-4" aria-label="Steps">
							{workflow.steps.map((step, i) => (
								<li key={rows.keys[i]}>
									<StepCard
										form={form}
										disabled={disabled}
										agentId={agentId}
										workflow={workflow}
										workflowName={name}
										step={step}
										index={i}
										onChange={update}
										onMove={(by) => {
											rows.move(i, by)
											update(moveStep({ workflow, index: i, by }))
										}}
										onRemove={() => {
											rows.remove(i)
											update(removeStep({ workflow, index: i }))
											addRef.current?.focus()
										}}
									/>
								</li>
							))}
						</ol>
						{stepsProblem && <FieldError errors={[{ message: stepsProblem }]} />}
						<Field orientation="horizontal">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										ref={addRef}
										type="button"
										variant="outline"
										size="sm"
										disabled={disabled || !canAddStep(workflow)}
									>
										<PlusIcon />
										Add step
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start">
									{(Object.keys(STEP_TYPES) as WorkflowStepType[]).map((type) => {
										const { add, icon: Icon } = STEP_TYPES[type]
										return (
											<DropdownMenuItem
												key={type}
												onSelect={() => {
													rows.add()
													form.setFieldValue(name, addStep({ workflow, type }))
													// An empty new step is not a mistake yet, but it may have fixed one.
													if (!form.state.isValid) revalidate(form)
												}}
											>
												<Icon />
												{add}
											</DropdownMenuItem>
										)
									})}
								</DropdownMenuContent>
							</DropdownMenu>
							{!canAddStep(workflow) && (
								<FieldDescription>
									A workflow can have {WORKFLOW_LIMITS.steps} steps.
								</FieldDescription>
							)}
						</Field>
						<MoreOptions label={`Advanced options for ${title}`} hasProblem={advancedProblem}>
							<form.AppField name={`${name}.description`}>
								{(f) => <f.TextField label="Description" />}
							</form.AppField>
							<form.AppField name={`${name}.maxConcurrency`}>
								{(f) => (
									<f.NumberField
										label="Steps at once"
										hint="How many steps may run at the same time."
										min={1}
										max={WORKFLOW_LIMITS.concurrency}
									/>
								)}
							</form.AppField>
						</MoreOptions>
						<Field orientation="horizontal">
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={disabled || !canDuplicate}
								onClick={() => onDuplicate(index)}
							>
								<CopyIcon aria-hidden="true" />
								Duplicate workflow
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="text-destructive"
								disabled={disabled}
								onClick={() => onRemove(index)}
							>
								<Trash2Icon />
								Remove workflow
							</Button>
						</Field>
					</FieldGroup>
				</FieldSet>
			</CollapsibleContent>
		</Collapsible>
	)
})
