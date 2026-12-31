// The agent's workflows: each a card with its steps in order, edited in the settings form and checked by the
// definition's own schema. Editing the list itself lives in `lib/workflow-edit.ts`.
import { WORKFLOW_LIMITS } from '@hare/definition'
import { useStore } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import { ChevronDownIcon, PlayIcon, PlusIcon, SearchIcon, Trash2Icon } from 'lucide-react'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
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
import { SettingsSection } from '@/components/settings-groups'
import { problemNames } from '@/lib/settings-groups'
import { firstMessage, revalidate, STEP_TYPES } from '@/lib/workflow-controls'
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
	return {
		keys,
		add: () => {
			const key = next.current++
			setKeys([...keys, key])
			return key
		},
		remove: (index: number) => setKeys(keys.filter((_, i) => i !== index)),
		move: (index: number, by: -1 | 1) => {
			const moved = [...keys]
			moved.splice(index + by, 0, ...moved.splice(index, 1))
			setKeys(moved)
		},
	}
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
	const rows = useRowKeys(workflows.length)
	const [added, setAdded] = useState<number | null>(null)
	const [search, setSearch] = useState('')
	const listProblem = useStore(form.store, (s) => firstMessage(s.fieldMeta.workflows?.errors ?? []))

	const visibleWorkflows = useMemo(() => {
		const q = search.trim().toLowerCase()
		return workflows
			.map((workflow, index) => ({ workflow, index, key: rows.keys[index] }))
			.filter(({ workflow }) => {
				if (!q) return true
				return (
					workflow.name.toLowerCase().includes(q) ||
					(workflow.description?.toLowerCase().includes(q) ?? false)
				)
			})
	}, [workflows, rows.keys, search])

	const handleRemoveWorkflow = useCallback(
		(index: number) => {
			rows.remove(index)
			const current = form.state.values.workflows
			form.setFieldValue(
				'workflows',
				current.filter((_, at) => at !== index),
			)
			revalidate(form)
		},
		[form, rows],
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
			{workflows.length > 2 && (
				<div className="relative max-w-xs">
					<SearchIcon
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						placeholder="Filter workflows by name or description…"
						aria-label="Filter workflows"
						className="pl-8"
					/>
				</div>
			)}
			{visibleWorkflows.length === 0 && workflows.length > 0 ? (
				<FieldDescription>No workflows match this filter.</FieldDescription>
			) : (
				visibleWorkflows.map(({ workflow, index, key }) => (
					<WorkflowCard
						key={key}
						form={form}
						disabled={disabled}
						agentId={agentId}
						workflow={workflow}
						index={index}
						startOpen={key === added || workflows.length === 1}
						onRemove={handleRemoveWorkflow}
					/>
				))
			)}
			{listProblem && <FieldError errors={[{ message: listProblem }]} />}
			<Field orientation="horizontal">
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							variant="outline"
							disabled={disabled || !canAddWorkflow(workflows)}
						>
							<PlusIcon />
							Add workflow
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						{WORKFLOW_STARTERS.map((starter) => (
							<DropdownMenuItem
								key={starter.id}
								onSelect={() => {
									setAdded(rows.add())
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
				{!canAddWorkflow(workflows) && (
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
	startOpen,
	onRemove,
}: WorkflowFieldProps & {
	agentId: string
	workflow: Workflow
	index: number
	startOpen: boolean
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
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="truncate font-medium text-sm" title={title}>
						{title}
					</span>
					<span className="text-muted-foreground text-sm">
						{count} {count === 1 ? 'step' : 'steps'}
						{workflow.triggers.webhook && ' · starts from the webhook'}
					</span>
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
