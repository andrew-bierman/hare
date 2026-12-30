// Stop sequences and the options only one model provider takes.
import { type AgentDefinition, ModelProviderOptions } from '@hare/definition'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { memo, useCallback, useMemo } from 'react'
import { SwitchFieldView } from '@/components/settings-fields'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	ANTHROPIC_THINKING_BUDGET_MAX,
	ANTHROPIC_THINKING_BUDGET_MIN,
	blurStopSequenceEntry,
	GOOGLE_THINKING_BUDGET_MAX,
	GOOGLE_THINKING_BUDGET_MIN,
	MAX_STOP_SEQUENCES,
	OPENAI_TEXT_VERBOSITY_LEVELS,
	PROVIDER_OPTIONS_FIELD_NAME,
	PROVIDER_OPTIONS_HINT,
	providerOptionsFieldErrors,
	providerOptionsVendor,
	STOP_SEQUENCES_HINT,
	stopSequenceProblem,
} from '@/lib/agent-sampling'
import { ANTHROPIC_THINKING_PRESETS, GOOGLE_THINKING_PRESETS } from '@/lib/authoring-ux'
import { useListKeys } from '@/lib/list-keys'

export interface StopSequencesFieldViewProps {
	idPrefix: string
	value: readonly string[]
	disabled?: boolean
	errors?: Array<{ message?: string }>
	onChange: (next: string[]) => void
}

/** Presentational Stop sequences control, exported so its rendered markup can be tested without a form. */
export const StopSequencesFieldView = memo(function StopSequencesFieldView({
	idPrefix,
	value,
	disabled = false,
	errors,
	onChange,
}: StopSequencesFieldViewProps) {
	const rowKeys = useListKeys(value.length)
	const problems = useMemo(() => value.map((sequence) => stopSequenceProblem(sequence)), [value])

	function replaceEntry(index: number, next: string) {
		const copy = [...value]
		copy[index] = next
		onChange(copy)
	}

	function removeEntry(index: number) {
		rowKeys.removeAt(index)
		onChange(value.filter((_, i) => i !== index))
	}

	function blurEntry(index: number, raw: string) {
		const next = blurStopSequenceEntry(value, index, raw)
		if (next.length < value.length) rowKeys.removeAt(index)
		const changed = next.length !== value.length || next.some((entry, i) => entry !== value[i])
		if (changed) onChange(next)
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<FieldLabel htmlFor={value.length > 0 ? `${idPrefix}-0` : undefined}>
					Stop sequences
				</FieldLabel>
				<span className="font-mono text-muted-foreground text-xs tabular-nums">
					{value.length} / {MAX_STOP_SEQUENCES}
				</span>
			</div>
			<FieldDescription>{STOP_SEQUENCES_HINT}</FieldDescription>
			{value.map((sequence, i) => {
				const problem = problems[i]
				const id = `${idPrefix}-${i}`
				return (
					<Field key={rowKeys.keyAt(i)} data-invalid={!!problem}>
						<FieldLabel htmlFor={id} className="sr-only">
							Stop sequence {i + 1}
						</FieldLabel>
						<div className="flex items-center gap-2">
							<Input
								id={id}
								value={sequence}
								placeholder={i === 0 ? 'e.g. STOP' : undefined}
								autoCapitalize="none"
								autoCorrect="off"
								spellCheck={false}
								aria-invalid={!!problem}
								data-problem={!!problem || undefined}
								disabled={disabled}
								onChange={(e) => replaceEntry(i, e.target.value)}
								onBlur={(e) => blurEntry(i, e.target.value)}
							/>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								disabled={disabled}
								aria-label={`Remove stop sequence ${i + 1}`}
								onClick={() => removeEntry(i)}
							>
								<Trash2Icon />
							</Button>
						</div>
						{problem && <FieldError>{problem}</FieldError>}
					</Field>
				)
			})}
			<Field orientation="horizontal">
				<Button
					type="button"
					variant="outline"
					disabled={disabled || value.length >= MAX_STOP_SEQUENCES}
					onClick={() => {
						rowKeys.append()
						onChange([...value, ''])
					}}
				>
					<PlusIcon />
					Add stop sequence
				</Button>
				{value.length > 1 && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={disabled}
						onClick={() => {
							for (let i = value.length - 1; i >= 0; i--) rowKeys.removeAt(i)
							onChange([])
						}}
					>
						Clear all
					</Button>
				)}
			</Field>
			{errors && errors.length > 0 && <FieldError errors={errors} />}
		</div>
	)
})

export interface ProviderOptionsFieldViewProps {
	modelId: string
	value: AgentDefinition['model']['providerOptions']
	disabled?: boolean
	onChange: (next: AgentDefinition['model']['providerOptions']) => void
}

function parseOptionalNumber(next: string): number | null {
	const raw = next.trim()
	if (raw === '') return null
	const parsed = Number(raw)
	return Number.isFinite(parsed) ? parsed : null
}

const PROVIDER_OPTION_VENDORS = ['anthropic', 'openai', 'google'] as const
const DEFAULT_PROVIDER_OPTIONS = ModelProviderOptions.parse({})

const AnthropicProviderOptions = memo(function AnthropicProviderOptions({
	value,
	error,
	disabled,
	onChange,
}: {
	value: AgentDefinition['model']['providerOptions']['anthropic']
	error: string | undefined
	disabled: boolean
	onChange: (patch: Partial<AgentDefinition['model']['providerOptions']['anthropic']>) => void
}) {
	return (
		<Field data-invalid={!!error}>
			<FieldLabel htmlFor="provider-options-anthropic-thinkingBudgetTokens">
				Anthropic thinking budget (tokens)
			</FieldLabel>
			<Input
				id="provider-options-anthropic-thinkingBudgetTokens"
				type="number"
				inputMode="numeric"
				min={ANTHROPIC_THINKING_BUDGET_MIN}
				max={ANTHROPIC_THINKING_BUDGET_MAX}
				step={1}
				placeholder="provider-default"
				value={value.thinkingBudgetTokens === null ? '' : String(value.thinkingBudgetTokens)}
				aria-invalid={!!error}
				data-problem={!!error || undefined}
				disabled={disabled}
				onChange={(e) => onChange({ thinkingBudgetTokens: parseOptionalNumber(e.target.value) })}
			/>
			<div
				className="flex flex-wrap items-center gap-1"
				role="group"
				aria-label="Thinking budget presets"
			>
				{ANTHROPIC_THINKING_PRESETS.map((preset) => {
					const active = value.thinkingBudgetTokens === preset.value
					return (
						<Button
							key={preset.label}
							type="button"
							size="xs"
							variant={active ? 'secondary' : 'outline'}
							aria-pressed={active}
							disabled={disabled}
							onClick={() => onChange({ thinkingBudgetTokens: preset.value })}
						>
							{preset.label}
						</Button>
					)
				})}
			</div>
			<FieldDescription>
				Extended thinking token budget for Anthropic models, 1024–64000. Leave blank for provider
				default.
			</FieldDescription>
			{error && <FieldError>{error}</FieldError>}
		</Field>
	)
})

const OpenaiProviderOptions = memo(function OpenaiProviderOptions({
	value,
	parallelToolCallsError,
	textVerbosityError,
	disabled,
	onChange,
}: {
	value: AgentDefinition['model']['providerOptions']['openai']
	parallelToolCallsError: string | undefined
	textVerbosityError: string | undefined
	disabled: boolean
	onChange: (patch: Partial<AgentDefinition['model']['providerOptions']['openai']>) => void
}) {
	return (
		<>
			<div>
				<SwitchFieldView
					id="provider-options-openai-parallelToolCalls"
					label="Parallel tool calls"
					hint="On lets OpenAI run multiple tool calls in parallel. Off disables them; reset to return to provider default."
					checked={value.parallelToolCalls ?? false}
					onCheckedChange={(checked) => onChange({ parallelToolCalls: checked })}
					disabled={disabled}
					invalid={!!parallelToolCallsError}
					errors={parallelToolCallsError ? [{ message: parallelToolCallsError }] : undefined}
				/>
				{value.parallelToolCalls !== null && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={disabled}
						onClick={() => onChange({ parallelToolCalls: null })}
					>
						Use provider default for parallel tool calls
					</Button>
				)}
			</div>
			<Field data-invalid={!!textVerbosityError}>
				<FieldLabel htmlFor="provider-options-openai-textVerbosity">
					OpenAI text verbosity
				</FieldLabel>
				<select
					id="provider-options-openai-textVerbosity"
					aria-label="OpenAI text verbosity"
					className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/30"
					value={value.textVerbosity ?? ''}
					aria-invalid={!!textVerbosityError}
					data-problem={!!textVerbosityError || undefined}
					disabled={disabled}
					onChange={(e) =>
						onChange({
							textVerbosity:
								e.target.value === ''
									? null
									: (e.target
											.value as AgentDefinition['model']['providerOptions']['openai']['textVerbosity']),
						})
					}
				>
					<option value="">Provider default</option>
					{OPENAI_TEXT_VERBOSITY_LEVELS.map((level) => (
						<option key={level} value={level}>
							{level.charAt(0).toUpperCase() + level.slice(1)}
						</option>
					))}
				</select>
				<FieldDescription>
					Response verbosity for OpenAI models: low, medium, or high. Leave as provider default to
					let the provider decide.
				</FieldDescription>
				{textVerbosityError && <FieldError>{textVerbosityError}</FieldError>}
			</Field>
		</>
	)
})

const GoogleProviderOptions = memo(function GoogleProviderOptions({
	value,
	error,
	disabled,
	onChange,
}: {
	value: AgentDefinition['model']['providerOptions']['google']
	error: string | undefined
	disabled: boolean
	onChange: (patch: Partial<AgentDefinition['model']['providerOptions']['google']>) => void
}) {
	return (
		<Field data-invalid={!!error}>
			<FieldLabel htmlFor="provider-options-google-thinkingBudget">
				Google thinking budget (tokens)
			</FieldLabel>
			<Input
				id="provider-options-google-thinkingBudget"
				type="number"
				inputMode="numeric"
				min={GOOGLE_THINKING_BUDGET_MIN}
				max={GOOGLE_THINKING_BUDGET_MAX}
				step={1}
				placeholder="provider-default"
				value={value.thinkingBudget === null ? '' : String(value.thinkingBudget)}
				aria-invalid={!!error}
				data-problem={!!error || undefined}
				disabled={disabled}
				onChange={(e) => onChange({ thinkingBudget: parseOptionalNumber(e.target.value) })}
			/>
			<div
				className="flex flex-wrap items-center gap-1"
				role="group"
				aria-label="Thinking budget presets"
			>
				{GOOGLE_THINKING_PRESETS.map((preset) => {
					const active = value.thinkingBudget === preset.value
					return (
						<Button
							key={preset.label}
							type="button"
							size="xs"
							variant={active ? 'secondary' : 'outline'}
							aria-pressed={active}
							disabled={disabled}
							onClick={() => onChange({ thinkingBudget: preset.value })}
						>
							{preset.label}
						</Button>
					)
				})}
			</div>
			<FieldDescription>
				Thinking token budget for Google models, 0–32768. Use 0 to disable thinking, or leave blank
				for provider default.
			</FieldDescription>
			{error && <FieldError>{error}</FieldError>}
		</Field>
	)
})

/** Presentational vendor provider-options control, gated by `modelProviderOf(modelId)`. */
export const ProviderOptionsFieldView = memo(function ProviderOptionsFieldView({
	modelId,
	value,
	disabled = false,
	onChange,
}: ProviderOptionsFieldViewProps) {
	const vendor = providerOptionsVendor(modelId)
	const errors = useMemo(() => providerOptionsFieldErrors(value), [value])
	const errorFor = (path: string) => errors[`${PROVIDER_OPTIONS_FIELD_NAME}.${path}`]
	// Options of a vendor whose controls are not shown stay stored, so a bad one still has to be fixable.
	const hiddenVendor = useMemo(() => {
		const errorKeys = Object.keys(errors)
		return PROVIDER_OPTION_VENDORS.find(
			(name) =>
				name !== vendor &&
				errorKeys.some((path) => path.startsWith(`${PROVIDER_OPTIONS_FIELD_NAME}.${name}`)),
		)
	}, [errors, vendor])

	const handleAnthropicChange = useCallback(
		(patch: Partial<AgentDefinition['model']['providerOptions']['anthropic']>) =>
			onChange({ ...value, anthropic: { ...value.anthropic, ...patch } }),
		[onChange, value],
	)
	const handleOpenaiChange = useCallback(
		(patch: Partial<AgentDefinition['model']['providerOptions']['openai']>) =>
			onChange({ ...value, openai: { ...value.openai, ...patch } }),
		[onChange, value],
	)
	const handleGoogleChange = useCallback(
		(patch: Partial<AgentDefinition['model']['providerOptions']['google']>) =>
			onChange({ ...value, google: { ...value.google, ...patch } }),
		[onChange, value],
	)

	return (
		<div className="flex flex-col gap-3" data-provider-options-vendor={vendor ?? 'none'}>
			<div>
				<FieldLabel>Provider options</FieldLabel>
				<FieldDescription>{PROVIDER_OPTIONS_HINT}</FieldDescription>
			</div>
			{vendor === null && (
				<FieldDescription>
					{modelId} does not accept vendor provider options; its provider defaults apply.
				</FieldDescription>
			)}
			{vendor === 'anthropic' && (
				<AnthropicProviderOptions
					value={value.anthropic}
					error={errorFor('anthropic.thinkingBudgetTokens')}
					disabled={disabled}
					onChange={handleAnthropicChange}
				/>
			)}
			{vendor === 'openai' && (
				<OpenaiProviderOptions
					value={value.openai}
					parallelToolCallsError={errorFor('openai.parallelToolCalls')}
					textVerbosityError={errorFor('openai.textVerbosity')}
					disabled={disabled}
					onChange={handleOpenaiChange}
				/>
			)}
			{vendor === 'google' && (
				<GoogleProviderOptions
					value={value.google}
					error={errorFor('google.thinkingBudget')}
					disabled={disabled}
					onChange={handleGoogleChange}
				/>
			)}
			{hiddenVendor && (
				<Field data-invalid>
					<FieldError>
						The saved {hiddenVendor} options are not valid. {modelId} does not use them.
					</FieldError>
					<Button
						type="button"
						variant="outline"
						disabled={disabled}
						data-problem
						onClick={() =>
							onChange({
								...value,
								[hiddenVendor]: DEFAULT_PROVIDER_OPTIONS[hiddenVendor],
							})
						}
					>
						Reset {hiddenVendor} options
					</Button>
				</Field>
			)}
		</div>
	)
})
