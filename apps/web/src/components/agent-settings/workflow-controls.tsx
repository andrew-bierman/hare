// Controls shared by the workflow, step and condition fields.
import { useStore } from '@tanstack/react-form'
import { ChevronDownIcon } from 'lucide-react'
import { memo, useId, useMemo, useState } from 'react'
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

/** A text box for a value the form does not hold as plain text. */
export const TextControl = memo(function TextControl({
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
	const errors = useMemo(() => (problem ? [{ message: problem }] : undefined), [problem])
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
			{errors && <FieldError id={`${id}-error`} errors={errors} />}
		</Field>
	)
})

/** Open state of a group that a problem inside opens. It stays open once fixed, so the field being typed in stays. */
export function useOpenWithProblem(options: { startOpen: boolean; hasProblem: boolean }) {
	const [open, setOpen] = useState(options.startOpen)
	if (options.hasProblem && !open) setOpen(true)
	return [open, setOpen] as const
}

/** Less used options, opened when one of them needs fixing. */
export const MoreOptions = memo(function MoreOptions({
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
})
