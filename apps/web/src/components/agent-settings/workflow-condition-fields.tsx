// Whether a step runs, decided by an earlier step's result.
import { WORKFLOW_CONDITION_OPS } from '@hare/definition'
import { GitBranchIcon } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Field, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import {
	conditionValueText,
	parseConditionValue,
	type WorkflowCondition,
	type WorkflowStep,
} from '@/lib/workflow-edit'
import { SwitchFieldView } from '../settings-fields'
import { formatWorkflowConditionSummary, revalidate } from '@/lib/workflow-controls'
import {
	type StepName,
	TextControl,
	useProblem,
	type WorkflowFieldProps,
} from './workflow-controls'

const CONDITION_LABEL: Record<WorkflowCondition['op'], string> = {
	equals: 'is',
	not_equals: 'is not',
	contains: 'contains',
	exists: 'has a value',
}

export function ConditionFields({
	form,
	disabled,
	name,
	step,
	before,
}: WorkflowFieldProps & { name: StepName; step: WorkflowStep; before: WorkflowStep[] }) {
	const id = useId()
	const { when } = step
	const pathProblem = useProblem(form, `${name}.when.path`)
	const valueProblem = useProblem(form, `${name}.when.value`)
	const first = before.at(-1)
	const setWhen = (next: WorkflowCondition | undefined) => {
		form.setFieldValue(`${name}.when`, next)
		revalidate(form)
	}
	const stepIds = [...new Set([...before.map((s) => s.id), ...(when ? [when.step] : [])])]
	const summary = useMemo(() => (when ? formatWorkflowConditionSummary(when) : null), [when])
	return (
		<>
			<SwitchFieldView
				id={id}
				label="Only run on a condition"
				hint={
					first || when
						? 'Otherwise the step is skipped.'
						: 'Choose a step for this one to run after first.'
				}
				checked={when !== undefined}
				disabled={disabled || (!first && !when)}
				onCheckedChange={(on) =>
					setWhen(on && first ? { step: first.id, op: 'contains', value: '' } : undefined)
				}
			/>
			{when && (
				<>
					{summary && (
						<div
							className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs"
							data-workflow-condition-preview
						>
							<GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
							<span className="text-muted-foreground">Runs only when</span>
							<code className="max-w-full break-all rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
								{summary.target}
							</code>
							<span className="text-muted-foreground">{summary.verb}</span>
							{summary.valueDisplay !== null && (
								<>
									<code className="max-w-full break-all rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
										{summary.valueDisplay}
									</code>
									{summary.valueKind && when.path !== undefined && (
										<Badge variant="outline" className="h-4 px-1 font-normal text-[10px]">
											{summary.valueKind}
										</Badge>
									)}
								</>
							)}
						</div>
					)}
					<form.AppField name={`${name}.when.step`}>
						{(f) => (
							<f.SelectField
								label="Result of"
								options={stepIds.map((value) => ({ value, label: value }))}
							/>
						)}
					</form.AppField>
					<TextControl
						label="Field in structured output (optional)"
						hint="Such as items.0.id. Leave it empty to compare the reply's text."
						value={when.path ?? ''}
						problem={pathProblem}
						onChange={(text) => {
							const { path: _, ...rest } = when
							const path = text === '' ? undefined : text
							const shown = conditionValueText(when)
							setWhen({
								...rest,
								...(path !== undefined && { path }),
								...(when.value !== undefined && {
									value: parseConditionValue({ path, text: shown }),
								}),
							})
						}}
					/>
					<Field>
						<FieldLabel htmlFor={`${id}-op`}>Condition</FieldLabel>
						<Select
							value={when.op}
							disabled={disabled}
							onValueChange={(op) => {
								const { value, ...rest } = when
								const next = { ...rest, op: op as WorkflowCondition['op'] }
								// `null` is a value to compare with, not a missing one.
								setWhen(
									op === 'exists' ? next : { ...next, value: value === undefined ? '' : value },
								)
							}}
						>
							<SelectTrigger id={`${id}-op`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{WORKFLOW_CONDITION_OPS.map((op) => (
									<SelectItem key={op} value={op}>
										{CONDITION_LABEL[op]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
					{when.op !== 'exists' && (
						<ConditionValue when={when} problem={valueProblem} onChange={setWhen} />
					)}
				</>
			)}
		</>
	)
}

/** Keeps what was typed, since `5.` and `"5` are on the way to a value but not one yet. */
function ConditionValue({
	when,
	problem,
	onChange,
}: {
	when: WorkflowCondition
	problem: string | null
	onChange: (when: WorkflowCondition) => void
}) {
	const [typed, setTyped] = useState<string | null>(null)
	return (
		<TextControl
			label="Value"
			hint={
				when.path === undefined
					? undefined
					: 'Numbers, true, false and null match as such; put quotes around one to match text.'
			}
			value={typed ?? conditionValueText(when)}
			problem={problem}
			onChange={(text) => {
				setTyped(text)
				onChange({ ...when, value: parseConditionValue({ path: when.path, text }) })
			}}
			onBlur={() => setTyped(null)}
		/>
	)
}
