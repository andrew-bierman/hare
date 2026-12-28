// Controls shared by the workflow, step and condition fields.
import { useStore } from '@tanstack/react-form'
import { ChevronDownIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { problemMessage } from '@/lib/settings-groups'
import type { SettingsForm } from './settings-form'

export interface WorkflowFieldProps {
	form: SettingsForm
	disabled: boolean
}

export type StepName = `workflows[${number}].steps[${number}]`

/** The first message at or inside a field, for controls the form's own field components do not cover. */
export const useProblem = (form: SettingsForm, name: string) =>
	useStore(form.store, (s) => problemMessage({ fieldMeta: s.fieldMeta, name }))

export function firstMessage(errors: readonly unknown[]): string | null {
	const [first] = errors
	return typeof first === 'string' ? first : null
}

/**
 * Checks the form again after writing a value no mounted field owns, such as a whole workflow: the form itself
 * only does that for fields. Problems then appear and clear as they do while typing.
 */
export const revalidate = (form: SettingsForm) => void form.validate('change')

/** A text box for a value the form does not hold as plain text. */
export function TextControl({
	label,
	hint,
	value,
	problem,
	onChange,
	onBlur,
}: {
	label: string
	hint?: React.ReactNode
	value: string
	problem: string | null
	onChange: (text: string) => void
	onBlur?: () => void
}) {
	const id = useId()
	return (
		<Field data-invalid={!!problem}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input
				id={id}
				value={value}
				autoCapitalize="none"
				autoCorrect="off"
				spellCheck={false}
				aria-invalid={!!problem}
				aria-describedby={problem ? `${id}-error` : undefined}
				data-problem={problem ? true : undefined}
				onChange={(e) => onChange(e.target.value)}
				onBlur={onBlur}
			/>
			{hint && <FieldDescription>{hint}</FieldDescription>}
			{problem && <FieldError id={`${id}-error`} errors={[{ message: problem }]} />}
		</Field>
	)
}

/** Open state of a group that a problem inside opens. It stays open once fixed, so the field being typed in stays. */
export function useOpenWithProblem(options: { startOpen: boolean; hasProblem: boolean }) {
	const [open, setOpen] = useState(options.startOpen)
	if (options.hasProblem && !open) setOpen(true)
	return [open, setOpen] as const
}

/** Less used options, opened when one of them needs fixing. */
export function MoreOptions({
	label,
	hasProblem,
	children,
}: {
	label: string
	hasProblem: boolean
	children: React.ReactNode
}) {
	const [open, setOpen] = useOpenWithProblem({ startOpen: false, hasProblem })
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<CollapsibleTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="group/more -ml-2.5"
					aria-label={label}
				>
					Advanced
					<ChevronDownIcon className="transition-transform group-data-[state=open]/more:rotate-180" />
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="pt-3">
				<FieldGroup>{children}</FieldGroup>
			</CollapsibleContent>
		</Collapsible>
	)
}
