// Whether a step runs, decided by an earlier step's result.
import { WORKFLOW_CONDITION_OPS } from '@hare/definition'
import { useId, useState } from 'react'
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
import { revalidate } from '@/lib/workflow-controls'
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
