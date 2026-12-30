// TanStack Form composition for the settings forms: labelled shadcn Field controls that show their hint and
// validation message. Ported from Tern `src/client/settings/form.tsx`.
import { createFormHook, createFormHookContexts } from '@tanstack/react-form'
import { memo, useId, useMemo } from 'react'
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { scaledNumberInput } from '@/lib/settings-number'

const { fieldContext, formContext, useFieldContext } = createFormHookContexts()

const EMPTY_FIELD_ERRORS: Array<{ message?: string }> = []

function useFieldState<T>() {
	const field = useFieldContext<T>()
	const invalid = !field.state.meta.isValid
	const rawErrors = field.state.meta.errors
	const errors = useMemo(
		() =>
			rawErrors.length === 0
				? EMPTY_FIELD_ERRORS
				: (rawErrors.map((e) => (typeof e === 'string' ? { message: e } : e)) as Array<{
						message?: string
					}>),
		[rawErrors],
	)
	return { field, invalid, errors }
}

/** The id of a control's error message. `data-problem` marks the control a failed save focuses. */
const errorId = (id: string) => `${id}-error`

interface Labelled {
	label: string
	hint?: React.ReactNode
}

function TextField({
	label,
	hint,
	multiline,
	...input
}: Labelled & {
	multiline?: boolean
	placeholder?: string
	rows?: number
	className?: string
	autoCapitalize?: 'none'
	autoCorrect?: 'off'
	spellCheck?: boolean
}) {
	const { field, invalid, errors } = useFieldState<string>()
	const id = useId()
	const props = {
		id,
		value: field.state.value,
		'aria-invalid': invalid,
		'aria-describedby': invalid ? errorId(id) : undefined,
		'data-problem': invalid || undefined,
		onBlur: field.handleBlur,
		...input,
	}
	return (
		<Field data-invalid={invalid}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			{multiline ? (
				<Textarea {...props} onChange={(e) => field.handleChange(e.target.value)} />
			) : (
				<Input {...props} onChange={(e) => field.handleChange(e.target.value)} />
			)}
			{hint && <FieldDescription>{hint}</FieldDescription>}
			{invalid && <FieldError id={errorId(id)} errors={errors} />}
		</Field>
	)
}

/**
 * A whole number; `scale` shows it in larger units (1000 shows milliseconds as seconds). `min`, `max`,
 * and `step` are in stored units, so the browser stepper gets the same bounds as the schema.
 */
function NumberField({
	label,
	hint,
	warning,
	scale = 1,
	step,
	min,
	max,
	inputMode = 'numeric',
}: Labelled & {
	warning?: string | null
	scale?: number
	step?: number
	min?: number
	max?: number
	/** `decimal` for a field that takes fractions: the iPhone `numeric` keypad has no decimal key. */
	inputMode?: 'numeric' | 'decimal'
}) {
	const { field, invalid, errors } = useFieldState<number>()
	const id = useId()
	const bounds = useMemo(
		() => scaledNumberInput({ min, max, step, scale }),
		[max, min, scale, step],
	)
	return (
		<Field data-invalid={invalid}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input
				id={id}
				type="number"
				inputMode={inputMode}
				{...bounds}
				value={
					field.state.value === undefined || Number.isNaN(field.state.value)
						? ''
						: field.state.value / scale
				}
				aria-invalid={invalid}
				aria-describedby={invalid ? errorId(id) : undefined}
				data-problem={invalid || undefined}
				onBlur={field.handleBlur}
				onWheel={(e) => e.currentTarget.blur()}
				onChange={(e) =>
					field.handleChange(e.target.value === '' ? Number.NaN : Number(e.target.value) * scale)
				}
			/>
			{hint && <FieldDescription>{hint}</FieldDescription>}
			{warning && (
				<p className="text-amber-700 text-sm dark:text-amber-400" role="status">
					{warning}
				</p>
			)}
			{invalid && <FieldError id={errorId(id)} errors={errors} />}
		</Field>
	)
}

export interface SwitchFieldViewProps extends Labelled {
	id: string
	checked: boolean
	onCheckedChange?: (checked: boolean) => void
	disabled?: boolean
	invalid?: boolean
	errors?: Array<{ message?: string }>
}

/** Presentational switch field, exported so its rendered markup can be tested without a form. */
export const SwitchFieldView = memo(function SwitchFieldView({
	id,
	label,
	hint,
	checked,
	onCheckedChange,
	disabled,
	invalid = false,
	errors,
}: SwitchFieldViewProps) {
	return (
		<Field data-invalid={invalid} orientation="horizontal">
			<FieldContent>
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				{hint && <FieldDescription>{hint}</FieldDescription>}
				{invalid && errors && errors.length > 0 && <FieldError id={errorId(id)} errors={errors} />}
			</FieldContent>
			<Switch
				id={id}
				checked={checked}
				onCheckedChange={onCheckedChange}
				disabled={disabled}
				aria-invalid={invalid}
				aria-describedby={invalid ? errorId(id) : undefined}
				data-problem={invalid || undefined}
			/>
		</Field>
	)
})

function SwitchField({ label, hint }: Labelled) {
	const { field, invalid, errors } = useFieldState<boolean>()
	const id = useId()
	return (
		<SwitchFieldView
			id={id}
			label={label}
			hint={hint}
			checked={field.state.value}
			onCheckedChange={field.handleChange}
			invalid={invalid}
			errors={errors}
		/>
	)
}

function SelectField({
	label,
	hint,
	options,
}: Labelled & { options: ReadonlyArray<{ value: string; label: string }> }) {
	const { field, invalid, errors } = useFieldState<string>()
	const id = useId()
	const items = useMemo(
		() =>
			options.map((o) => (
				<SelectItem key={o.value} value={o.value}>
					{o.label}
				</SelectItem>
			)),
		[options],
	)
	return (
		<Field data-invalid={invalid}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Select value={field.state.value} onValueChange={field.handleChange}>
				<SelectTrigger
					id={id}
					className="w-full"
					aria-invalid={invalid}
					aria-describedby={invalid ? errorId(id) : undefined}
					data-problem={invalid || undefined}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>{items}</SelectContent>
			</Select>
			{hint && <FieldDescription>{hint}</FieldDescription>}
			{invalid && <FieldError id={errorId(id)} errors={errors} />}
		</Field>
	)
}

export const { useAppForm } = createFormHook({
	fieldContext,
	formContext,
	fieldComponents: { TextField, NumberField, SwitchField, SelectField },
	formComponents: {},
})
