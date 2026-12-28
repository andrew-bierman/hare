// One step of a workflow: what it does, which steps it waits for, and its less used options.
import { useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import {
	ArrowDownIcon,
	ArrowUpIcon,
	BotIcon,
	ClockIcon,
	Trash2Icon,
	UserCheckIcon,
} from 'lucide-react'
import { useId, useRef } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Toggle } from '@/components/ui/toggle'
import { agentsQuery } from '@/lib/agent-queries'
import {
	possibleNeeds,
	renameStep,
	stepsBefore,
	toStepId,
	type Workflow,
	type WorkflowStep,
	type WorkflowStepType,
} from '@/lib/workflow-edit'
import { problemNames } from '@/lib/settings-groups'
import { ConditionFields } from './workflow-condition-fields'
import {
	MoreOptions,
	revalidate,
	type StepName,
	TextControl,
	useProblem,
	type WorkflowFieldProps,
} from './workflow-controls'

export const STEP_TYPES = {
	agent: { label: 'Agent', add: 'Ask an agent', icon: BotIcon },
	approval: { label: 'Approval', add: 'Wait for approval', icon: UserCheckIcon },
	sleep: { label: 'Wait', add: 'Wait a while', icon: ClockIcon },
} as const satisfies Record<WorkflowStepType, { label: string; add: string; icon: typeof BotIcon }>

const OWN_AGENT = 'this-agent'

export function StepCard({
	form,
	disabled,
	agentId,
	workflow,
	workflowName,
	step,
	index,
	onChange,
	onMove,
	onRemove,
}: WorkflowFieldProps & {
	agentId: string
	workflow: Workflow
	workflowName: `workflows[${number}]`
	step: WorkflowStep
	index: number
	onChange: (workflow: Workflow) => void
	onMove: (by: -1 | 1) => void
	onRemove: () => void
}) {
	const name = `${workflowName}.steps[${index}]` as const
	const { label, icon: Icon } = STEP_TYPES[step.type]
	const title = step.id || `Step ${index + 1}`
	// What other steps call this one, which stays behind while the name is empty or taken.
	const referencedAs = useRef(step.id)
	const idProblem = useProblem(form, `${name}.id`)
	const onScreen = [`${name}.id`, `${name}.prompt`, `${name}.message`, `${name}.minutes`]
	const advancedProblem = useStore(form.store, (s) =>
		problemNames(s.fieldMeta).some(
			(n) => n.startsWith(`${name}.`) && !onScreen.includes(n) && !n.startsWith(`${name}.needs`),
		),
	)
	const before = stepsBefore({ workflow, index })
	const uses = [
		'{{input}}',
		...before.filter((s) => s.type !== 'sleep').map((s) => `{{steps.${s.id}.text}}`),
	]
	return (
		<div className="rounded-lg bg-muted/40 p-3" role="group" aria-label={`Step ${title}`}>
			<div className="mb-3 flex items-center gap-1">
				<Badge variant="secondary">
					<Icon />
					{label}
				</Badge>
				<span className="ml-auto" />
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={`Move ${title} up`}
					disabled={disabled || index === 0}
					onClick={() => onMove(-1)}
				>
					<ArrowUpIcon />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={`Move ${title} down`}
					disabled={disabled || index === workflow.steps.length - 1}
					onClick={() => onMove(1)}
				>
					<ArrowDownIcon />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={`Remove ${title}`}
					disabled={disabled}
					onClick={onRemove}
				>
					<Trash2Icon />
				</Button>
			</div>
			<FieldGroup>
				<TextControl
					label="Step name"
					value={step.id}
					problem={idProblem}
					onChange={(text) => {
						const renamed = renameStep({
							workflow,
							index,
							from: referencedAs.current,
							to: toStepId(text),
						})
						referencedAs.current = renamed.referencedAs
						onChange(renamed.workflow)
					}}
				/>
				{step.type === 'agent' && (
					<form.AppField name={`${name}.prompt`}>
						{(f) => (
							<f.TextField label="Prompt" multiline rows={4} hint={<TemplateHint uses={uses} />} />
						)}
					</form.AppField>
				)}
				{step.type === 'approval' && (
					<form.AppField name={`${name}.message`}>
						{(f) => (
							<f.TextField
								label="Question to approve"
								multiline
								rows={3}
								hint={<TemplateHint uses={uses} />}
							/>
						)}
					</form.AppField>
				)}
				{step.type === 'sleep' && (
					<form.AppField name={`${name}.minutes`}>
						{(f) => <f.NumberField label="Minutes to wait" min={1} max={10_080} />}
					</form.AppField>
				)}
				<RunsAfter
					form={form}
					disabled={disabled}
					name={name}
					step={step}
					workflow={workflow}
					index={index}
					onChange={onChange}
				/>
				<MoreOptions label={`Advanced options for ${title}`} hasProblem={advancedProblem}>
					<form.AppField name={`${name}.join`}>
						{(f) => (
							<f.SelectField
								label="When it runs after several steps"
								options={[
									{ value: 'all', label: 'Run once all of them complete' },
									{ value: 'any', label: 'Run if at least one completes' },
								]}
							/>
						)}
					</form.AppField>
					{step.type === 'agent' && (
						<AgentOptions
							form={form}
							disabled={disabled}
							name={name}
							step={step}
							agentId={agentId}
						/>
					)}
					{step.type === 'approval' && (
						<form.AppField name={`${name}.timeoutHours`}>
							{(f) => (
								<f.NumberField
									label="Hours to wait for an answer"
									hint="The run fails when nobody answers in time."
									min={1}
									max={168}
								/>
							)}
						</form.AppField>
					)}
					<ConditionFields
						form={form}
						disabled={disabled}
						name={name}
						step={step}
						before={before}
					/>
				</MoreOptions>
			</FieldGroup>
		</div>
	)
}

function TemplateHint({ uses }: { uses: string[] }) {
	return (
		<>
			You can use{' '}
			{uses.map((use, i) => (
				<span key={use}>
					{i > 0 && ', '}
					<code className="break-all text-xs">{use}</code>
				</span>
			))}
			.
		</>
	)
}

/** Which steps must finish first, as toggles. A need that no longer fits stays listed, with why. */
function RunsAfter({
	form,
	disabled,
	name,
	step,
	workflow,
	index,
	onChange,
}: WorkflowFieldProps & {
	name: StepName
	step: WorkflowStep
	workflow: Workflow
	index: number
	onChange: (workflow: Workflow) => void
}) {
	const errorId = useId()
	const problem = useProblem(form, `${name}.needs`)
	const choices = [
		...new Set([
			...possibleNeeds({ workflow, index })
				.map((s) => s.id)
				.filter((id) => id !== ''),
			...step.needs,
		]),
	]
	if (choices.length === 0) return null
	const needsSet = new Set(step.needs)
	const setNeeds = (needs: string[]) =>
		onChange({
			...workflow,
			steps: workflow.steps.map((s, i) => (i === index ? { ...s, needs } : s)),
		})
	return (
		<FieldSet data-invalid={!!problem}>
			<FieldLegend variant="label">Runs after</FieldLegend>
			<div className="flex flex-wrap gap-2">
				{choices.map((id, i) => (
					<Toggle
						key={id}
						variant="outline"
						size="sm"
						disabled={disabled}
						pressed={needsSet.has(id)}
						aria-describedby={problem ? errorId : undefined}
						data-problem={problem && i === 0 ? true : undefined}
						onPressedChange={(on) =>
							setNeeds(on ? [...step.needs, id] : step.needs.filter((need) => need !== id))
						}
					>
						{id}
					</Toggle>
				))}
			</div>
			{step.needs.length === 0 && (
				<FieldDescription>Starts as soon as the run does.</FieldDescription>
			)}
			{problem && <FieldError id={errorId} errors={[{ message: problem }]} />}
		</FieldSet>
	)
}

function AgentOptions({
	form,
	disabled,
	name,
	step,
	agentId,
}: WorkflowFieldProps & {
	name: StepName
	step: Extract<WorkflowStep, { type: 'agent' }>
	agentId: string
}) {
	const { session } = useRouteContext({ from: '/_app' })
	const { data } = useQuery(agentsQuery(session.session.activeOrganizationId ?? ''))
	const others = (data?.agents ?? []).filter((a) => a.id !== agentId)
	const known = step.agentId === undefined || others.some((a) => a.id === step.agentId)
	const options = [
		{ value: OWN_AGENT, label: 'This agent' },
		...others.map((a) => ({ value: a.id, label: a.name })),
		...(known ? [] : [{ value: step.agentId ?? '', label: step.agentId ?? '' }]),
	]
	const id = useId()
	const problem = useProblem(form, `${name}.agentId`)
	return (
		<>
			<Field data-invalid={!!problem}>
				<FieldLabel htmlFor={id}>Agent</FieldLabel>
				<Select
					value={step.agentId ?? OWN_AGENT}
					disabled={disabled}
					onValueChange={(next) => {
						form.setFieldValue(`${name}.agentId`, next === OWN_AGENT ? undefined : next)
						revalidate(form)
					}}
				>
					<SelectTrigger
						id={id}
						className="w-full"
						aria-invalid={!!problem}
						data-problem={problem ? true : undefined}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{options.map((o) => (
							<SelectItem key={o.value} value={o.value}>
								{o.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{problem && <FieldError errors={[{ message: problem }]} />}
			</Field>
			<form.AppField name={`${name}.onError`}>
				{(f) => (
					<f.SelectField
						label="If this step fails"
						options={[
							{ value: 'fail', label: 'Stop the run' },
							{ value: 'continue', label: 'Skip it and carry on' },
						]}
					/>
				)}
			</form.AppField>
			<form.AppField name={`${name}.retries`}>
				{(f) => <f.NumberField label="Retries" min={0} max={5} />}
			</form.AppField>
			<form.AppField name={`${name}.timeoutMinutes`}>
				{(f) => <f.NumberField label="Time limit (minutes)" min={1} max={30} />}
			</form.AppField>
		</>
	)
}
