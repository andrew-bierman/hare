// Stop sequences and the options only one model provider takes.
import { type AgentDefinition, ModelProviderOptions } from '@hare/definition'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { SwitchFieldView } from '@/components/settings-fields'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	ANTHROPIC_THINKING_BUDGET_MAX,
	ANTHROPIC_THINKING_BUDGET_MIN,
	GOOGLE_THINKING_BUDGET_MAX,
	GOOGLE_THINKING_BUDGET_MIN,
	MAX_STOP_SEQUENCES,
	normalizeStopSequences,
	OPENAI_TEXT_VERBOSITY_LEVELS,
	PROVIDER_OPTIONS_FIELD_NAME,
	PROVIDER_OPTIONS_HINT,
	providerOptionsFieldErrors,
	providerOptionsVendor,
	STOP_SEQUENCES_HINT,
	stopSequenceProblem,
} from '@/lib/agent-sampling'

export interface StopSequencesFieldViewProps {
	idPrefix: string
	value: readonly string[]
	disabled?: boolean
	errors?: Array<{ message?: string }>
	onChange: (next: string[]) => void
}

/** Applies one entry's blur: trims it, or rejects (removes) it when blank after trimming. */
export function blurStopSequenceEntry(
	entries: readonly string[],
	index: number,
	raw: string,
): string[] {
	const normalized = normalizeStopSequences([raw])
	const next = [...entries]
	if (normalized.length === 0) next.splice(index, 1)
	else next[index] = normalized[0]
	return next
}

/** Presentational Stop sequences control, exported so its rendered markup can be tested without a form. */
export function StopSequencesFieldView({
	idPrefix,
	value,
	disabled = false,
	errors,
	onChange,
}: StopSequencesFieldViewProps) {
	const problems = value.map((sequence) => stopSequenceProblem(sequence))

	function replaceEntry(index: number, next: string) {
		const copy = [...value]
		copy[index] = next
		onChange(copy)
	}

	function removeEntry(index: number) {
		onChange(value.filter((_, i) => i !== index))
	}

	function blurEntry(index: number, raw: string) {
		const next = blurStopSequenceEntry(value, index, raw)
		const changed = next.length !== value.length || next.some((entry, i) => entry !== value[i])
		if (changed) onChange(next)
	}

	return (
		<div className="flex flex-col gap-2">
			<FieldLabel htmlFor={value.length > 0 ? `${idPrefix}-0` : undefined}>
				Stop sequences
			</FieldLabel>
			<FieldDescription>{STOP_SEQUENCES_HINT}</FieldDescription>
			{value.map((sequence, i) => {
				const problem = problems[i]
				const id = `${idPrefix}-${i}`
				return (
					<Field key={i} data-invalid={!!problem}>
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
					onClick={() => onChange([...value, ''])}
				>
					<PlusIcon />
					Add stop sequence
				</Button>
			</Field>
			{errors && errors.length > 0 && <FieldError errors={errors} />}
		</div>
	)
}

export interface ProviderOptionsFieldViewProps {
	modelId: string
	value: AgentDefinition['model']['providerOptions']
	disabled?: boolean
	onChange: (next: AgentDefinition['model']['providerOptions']) => void
}

/** Presentational vendor provider-options control, gated by `modelProviderOf(modelId)`. */
export function ProviderOptionsFieldView({
	modelId,
	value,
	disabled = false,
	onChange,
}: ProviderOptionsFieldViewProps) {
	const vendor = providerOptionsVendor(modelId)
	const errors = providerOptionsFieldErrors(value)
	const errorFor = (path: string) => errors[`${PROVIDER_OPTIONS_FIELD_NAME}.${path}`]

	function updateAnthropic(
		patch: Partial<AgentDefinition['model']['providerOptions']['anthropic']>,
	) {
		onChange({ ...value, anthropic: { ...value.anthropic, ...patch } })
	}

	function updateOpenai(patch: Partial<AgentDefinition['model']['providerOptions']['openai']>) {
		onChange({ ...value, openai: { ...value.openai, ...patch } })
	}

	function updateGoogle(patch: Partial<AgentDefinition['model']['providerOptions']['google']>) {
		onChange({ ...value, google: { ...value.google, ...patch } })
	}

	const numberValue = (next: string): number | null => {
		const raw = next.trim()
		if (raw === '') return null
		const parsed = Number(raw)
		return Number.isFinite(parsed) ? parsed : null
	}

	const anthropicError = errorFor('anthropic.thinkingBudgetTokens')
	const parallelToolCallsError = errorFor('openai.parallelToolCalls')
	const textVerbosityError = errorFor('openai.textVerbosity')
	const googleError = errorFor('google.thinkingBudget')
	// Options of a vendor whose controls are not shown stay stored, so a bad one still has to be fixable.
	const hiddenVendor = (['anthropic', 'openai', 'google'] as const).find(
		(name) =>
			name !== vendor &&
			Object.keys(errors).some((path) => path.startsWith(`${PROVIDER_OPTIONS_FIELD_NAME}.${name}`)),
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
				<Field data-invalid={!!anthropicError}>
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
						value={
							value.anthropic.thinkingBudgetTokens === null
								? ''
								: String(value.anthropic.thinkingBudgetTokens)
						}
						aria-invalid={!!anthropicError}
						data-problem={!!anthropicError || undefined}
						disabled={disabled}
						onChange={(e) => updateAnthropic({ thinkingBudgetTokens: numberValue(e.target.value) })}
					/>
					<FieldDescription>
						Extended thinking token budget for Anthropic models, 1024–64000. Leave blank for
						provider default.
					</FieldDescription>
					{anthropicError && <FieldError>{anthropicError}</FieldError>}
				</Field>
			)}
			{vendor === 'openai' && (
				<>
					<div>
						<SwitchFieldView
							id="provider-options-openai-parallelToolCalls"
							label="Parallel tool calls"
							hint="On lets OpenAI run multiple tool calls in parallel. Off disables them; reset to return to provider default."
							checked={value.openai.parallelToolCalls ?? false}
							onCheckedChange={(checked) => updateOpenai({ parallelToolCalls: checked })}
							disabled={disabled}
							invalid={!!parallelToolCallsError}
							errors={parallelToolCallsError ? [{ message: parallelToolCallsError }] : undefined}
						/>
						{value.openai.parallelToolCalls !== null && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={disabled}
								onClick={() => updateOpenai({ parallelToolCalls: null })}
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
							value={value.openai.textVerbosity ?? ''}
							aria-invalid={!!textVerbosityError}
							data-problem={!!textVerbosityError || undefined}
							disabled={disabled}
							onChange={(e) =>
								updateOpenai({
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
							Response verbosity for OpenAI models: low, medium, or high. Leave as provider default
							to let the provider decide.
						</FieldDescription>
						{textVerbosityError && <FieldError>{textVerbosityError}</FieldError>}
					</Field>
				</>
			)}
			{vendor === 'google' && (
				<Field data-invalid={!!googleError}>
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
						value={value.google.thinkingBudget === null ? '' : String(value.google.thinkingBudget)}
						aria-invalid={!!googleError}
						data-problem={!!googleError || undefined}
						disabled={disabled}
						onChange={(e) => updateGoogle({ thinkingBudget: numberValue(e.target.value) })}
					/>
					<FieldDescription>
						Thinking token budget for Google models, 0–32768. Use 0 to disable thinking, or leave
						blank for provider default.
					</FieldDescription>
					{googleError && <FieldError>{googleError}</FieldError>}
				</Field>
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
								[hiddenVendor]: ModelProviderOptions.parse({})[hiddenVendor],
							})
						}
					>
						Reset {hiddenVendor} options
					</Button>
				</Field>
			)}
		</div>
	)
}
