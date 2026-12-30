// The chat and fallback models, caching, sampling and provider options.
import type { AgentSettings as Settings } from '@hare/core'
import {
	type AgentDefinition,
	applyModelRecommendations,
	effectiveEffort,
	effectivePromptCaching,
	effectiveSampling,
	effortLabel,
	modelProviderOf,
	hasRecommendationDiff,
	overflowWarningForField,
	promptCachingLabel,
	recommendationForField,
	recommendationHint,
	recommendModelSettings,
	summaryEffort,
} from '@hare/definition'
import { memo, useCallback, useMemo, useState } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldSeparator,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	countCustomizedSamplingFields,
	matchingSamplingPreset,
	SAMPLING_PRESETS,
	samplingPresetValues,
	type SamplingPreset,
} from '@/lib/authoring-ux'
import type { OrgByok } from '@/lib/byok'
import { EffortField, ModelPicker } from './model-pickers'
import { ProviderOptionsFieldView, StopSequencesFieldView } from './sampling-fields'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

const SAMPLING_FIELDS = [
	{ key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.1 },
	{ key: 'topP', label: 'Top P', min: 0, max: 1, step: 0.05 },
	{ key: 'maxOutputTokens', label: 'Max output tokens', min: 64, max: 131_072, step: 64 },
	{ key: 'presencePenalty', label: 'Presence penalty', min: -2, max: 2, step: 0.1 },
	{ key: 'frequencyPenalty', label: 'Frequency penalty', min: -2, max: 2, step: 0.1 },
	{ key: 'seed', label: 'Seed', min: 0, max: 2_147_483_647, step: 1 },
] as const

type ChatModel = Settings['options']['chat'][number]

function ModelRecommendationOffer({
	form,
	selectedModel,
	onDismiss,
}: {
	form: SettingsForm
	selectedModel: ChatModel
	onDismiss: () => void
}) {
	return (
		<form.Subscribe selector={(s) => s.values}>
			{(values) => {
				if (!hasRecommendationDiff(values, selectedModel)) return null
				return (
					<Alert>
						<AlertDescription className="flex flex-wrap items-center justify-between gap-2">
							<span>
								Apply recommended memory, compaction, and sampling settings for{' '}
								{selectedModel.label}?
							</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="sm"
									onClick={() => {
										const next = applyModelRecommendations(form.state.values, selectedModel)
										form.setFieldValue('memory.maxTokens', next.memory.maxTokens)
										form.setFieldValue(
											'session.compactAfterTokens',
											next.session.compactAfterTokens,
										)
										form.setFieldValue('session.keepRecentTokens', next.session.keepRecentTokens)
										form.setFieldValue(
											'session.overflowGuardTokens',
											next.session.overflowGuardTokens,
										)
										form.setFieldValue(
											'model.sampling.maxOutputTokens',
											next.model.sampling.maxOutputTokens,
										)
										form.setFieldValue(
											'model.sampling.temperature',
											next.model.sampling.temperature,
										)
										form.setFieldValue('model.reasoningEffort', next.model.reasoningEffort)
										onDismiss()
									}}
								>
									Apply recommendations
								</Button>
								<Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
									Dismiss
								</Button>
							</div>
						</AlertDescription>
					</Alert>
				)
			}}
		</form.Subscribe>
	)
}

export const ModelSection = memo(function ModelSection({
	form,
	disabled,
	compact,
	options,
	byok,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	compact: boolean
	options: Settings['options']
	byok: OrgByok
	advancedGroup: RenderAdvancedGroup
}) {
	const [offeredForModel, setOfferedForModel] = useState<string | null>(null)
	const chatModelsById = useMemo(() => new Map(options.chat.map((m) => [m.id, m])), [options.chat])
	const dismissOffer = useCallback(() => setOfferedForModel(null), [])
	const handleProviderOptionsChange = useCallback(
		(next: AgentDefinition['model']['providerOptions']) =>
			form.setFieldValue('model.providerOptions', next),
		[form],
	)
	const handleEffortChange = useCallback(
		(effort: AgentDefinition['model']['reasoningEffort']) =>
			form.setFieldValue('model.reasoningEffort', effort),
		[form],
	)
	const resetSampling = useCallback(() => {
		form.setFieldValue('model.sampling.temperature', null)
		form.setFieldValue('model.sampling.topP', null)
		form.setFieldValue('model.sampling.maxOutputTokens', null)
		form.setFieldValue('model.sampling.presencePenalty', null)
		form.setFieldValue('model.sampling.frequencyPenalty', null)
		form.setFieldValue('model.sampling.seed', null)
	}, [form])
	const applySamplingPreset = useCallback(
		(preset: SamplingPreset) => {
			const values = samplingPresetValues(preset, form.getFieldValue('model.id'))
			form.setFieldValue('model.sampling.temperature', values.temperature)
			form.setFieldValue('model.sampling.topP', values.topP)
		},
		[form],
	)
	return (
		<SettingsSection
			title="Model"
			description="Prices are catalog rates, before any markup your organization is charged. Changes apply from the next turn."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'model',
					children: (
						<>
							<form.Field name="model.fallbackId">
								{(field) => (
									<form.Subscribe selector={(s) => s.values.model}>
										{(model) => (
											<ModelPicker
												label="Fallback model"
												hint={`Answers when the chat model fails or times out, and writes compaction summaries. Reasoning effort sent: ${effortLabel(
													effectiveEffort(
														{
															model: {
																id: model.fallbackId,
																reasoningEffort: model.reasoningEffort,
															},
														},
														options.chat,
													),
												)}. Compaction summary effort: ${effortLabel(
													summaryEffort({
														id: model.fallbackId,
														efforts:
															options.chat.find((m) => m.id === model.fallbackId)?.efforts ?? [],
													}),
												)}.${model.fallbackId === model.id ? ' Same as the chat model, so no fallback leg runs.' : ''}`}
												value={field.state.value}
												models={options.chat}
												byokModels={options.byok.chat}
												byok={byok}
												onChange={(id) =>
													field.handleChange(id as AgentDefinition['model']['fallbackId'])
												}
											/>
										)}
									</form.Subscribe>
								)}
							</form.Field>
							<form.AppField name="model.requestTimeoutMs">
								{(f) => (
									<f.NumberField
										label="Request timeout (seconds)"
										hint="A model call that has not answered within this time is abandoned; the fallback model answers when the call failed before it produced output."
										scale={1000}
									/>
								)}
							</form.AppField>
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									sessionAffinity: s.values.model.sessionAffinity,
								})}
							>
								{(caching) => (
									<form.AppField name="model.sessionAffinity">
										{(f) => (
											<f.SwitchField
												label="Session affinity"
												hint={`Route a thread's turns to the same replica so its prompt prefix stays cached. Effective: ${promptCachingLabel(effectivePromptCaching(caching))}.`}
											/>
										)}
									</form.AppField>
								)}
							</form.Subscribe>
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									fallbackId: s.values.model.fallbackId,
									sampling: s.values.model.sampling,
									providerOptions: s.values.model.providerOptions,
								})}
							>
								{({ modelId, fallbackId, sampling, providerOptions }) => {
									const chatModel = chatModelsById.get(modelId)
									const modelRec = recommendModelSettings(chatModel)
									const chatEff = effectiveSampling({
										modelId,
										contextWindow: chatModel?.contextWindow ?? null,
										sampling,
									}).effective
									const fallbackModel = chatModelsById.get(fallbackId)
									const fallbackEff = effectiveSampling({
										modelId: fallbackId,
										contextWindow: fallbackModel?.contextWindow ?? null,
										sampling,
									}).effective
									const customSamplingCount = countCustomizedSamplingFields(sampling)
									const activePresetId = matchingSamplingPreset(sampling, modelId)
									return (
										<>
											<FieldSeparator />
											<div className="flex flex-col gap-3">
												<div className="flex flex-wrap items-start justify-between gap-2">
													<div>
														<div className="flex flex-wrap items-center gap-1.5">
															<FieldTitle>Sampling</FieldTitle>
															{customSamplingCount > 0 && (
																<Badge variant="secondary" className="text-[10px] tabular-nums">
																	{customSamplingCount} customized
																</Badge>
															)}
														</div>
														<FieldDescription>
															Leave blank for the provider's default. Applies to the chat and
															fallback models.
														</FieldDescription>
													</div>
													{!disabled && customSamplingCount > 0 && (
														<Button type="button" variant="ghost" size="sm" onClick={resetSampling}>
															Reset defaults
														</Button>
													)}
												</div>
												<div
													className="flex flex-wrap items-center gap-1.5"
													role="group"
													aria-label="Sampling presets"
												>
													{SAMPLING_PRESETS.map((preset) => {
														const active = activePresetId === preset.id
														return (
															<Button
																key={preset.id}
																type="button"
																size="xs"
																variant={active ? 'secondary' : 'outline'}
																aria-pressed={active}
																title={
																	modelProviderOf(modelId) === 'anthropic'
																		? `${preset.description} (Anthropic uses temperature only, up to 1)`
																		: preset.description
																}
																disabled={disabled}
																onClick={() => applySamplingPreset(preset)}
															>
																{preset.label}
															</Button>
														)
													})}
												</div>
												<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
													{SAMPLING_FIELDS.map((item) => {
														const fieldPath = `model.sampling.${item.key}` as const
														const fieldRec = recommendationForField(modelRec, fieldPath)
														const effectiveMin = fieldRec
															? Math.max(item.min, fieldRec.min)
															: item.min
														const effectiveMax = fieldRec
															? Math.min(item.max, fieldRec.max)
															: item.max
														return (
															<form.Field key={item.key} name={fieldPath}>
																{(field) => {
																	const problem = field.state.meta.errors[0]
																	const warning = fieldRec
																		? overflowWarningForField({
																				path: fieldPath,
																				value: field.state.value,
																				model: chatModel,
																				recommendations: modelRec,
																			})
																		: null
																	return (
																		<Field data-invalid={!!problem}>
																			<FieldLabel htmlFor={`sampling-${item.key}`}>
																				{item.label}
																			</FieldLabel>
																			<Input
																				id={`sampling-${item.key}`}
																				type="number"
																				// The iPhone decimal keypad has no minus key.
																				inputMode={effectiveMin < 0 ? undefined : 'decimal'}
																				min={effectiveMin}
																				max={effectiveMax}
																				step={item.step}
																				placeholder={
																					fieldRec?.recommended !== null &&
																					fieldRec?.recommended !== undefined
																						? String(fieldRec.recommended)
																						: 'provider-default'
																				}
																				value={
																					field.state.value === null
																						? ''
																						: String(field.state.value)
																				}
																				aria-invalid={!!problem}
																				data-problem={!!problem || undefined}
																				onChange={(e) => {
																					const raw = e.target.value.trim()
																					if (raw === '') {
																						field.handleChange(null)
																						return
																					}
																					const n = Number(raw)
																					if (Number.isFinite(n)) field.handleChange(n)
																				}}
																			/>
																			{fieldRec && (
																				<FieldDescription>
																					{recommendationHint(
																						fieldRec,
																						item.key === 'maxOutputTokens'
																							? { unit: 'tokens' }
																							: undefined,
																					)}
																				</FieldDescription>
																			)}
																			{warning && (
																				<p
																					className="text-amber-700 text-sm dark:text-amber-400"
																					role="status"
																				>
																					{warning}
																				</p>
																			)}
																			{problem && <FieldError>{String(problem)}</FieldError>}
																		</Field>
																	)
																}}
															</form.Field>
														)
													})}
												</div>
												{chatEff.clamped.length > 0 && (
													<p className="text-amber-700 text-sm dark:text-amber-400">
														Clamped on the chat model ({modelId}): {chatEff.clamped.join(', ')}
													</p>
												)}
												{fallbackEff.clamped.length > 0 && (
													<p className="text-amber-700 text-sm dark:text-amber-400">
														Clamped on fallback ({fallbackId}): {fallbackEff.clamped.join(', ')}
													</p>
												)}
											</div>
											<form.Field name="model.sampling.stopSequences">
												{(field) => {
													const errors = field.state.meta.errors.map((e) =>
														typeof e === 'string' ? { message: e } : e,
													) as Array<{ message?: string }>
													return (
														<StopSequencesFieldView
															idPrefix="sampling-stopSequences"
															value={field.state.value}
															disabled={disabled}
															errors={errors}
															onChange={field.handleChange}
														/>
													)
												}}
											</form.Field>
											<FieldSeparator />
											<ProviderOptionsFieldView
												modelId={modelId}
												value={providerOptions}
												disabled={disabled}
												onChange={handleProviderOptionsChange}
											/>
										</>
									)
								}}
							</form.Subscribe>
						</>
					),
				})
			}
		>
			<form.Field name="model.id">
				{(field) => {
					const selectedModel = chatModelsById.get(field.state.value)
					return (
						<>
							<ModelPicker
								label="Chat model"
								value={field.state.value}
								models={options.chat}
								byokModels={options.byok.chat}
								byok={byok}
								onChange={(id) => {
									field.handleChange(id as AgentDefinition['model']['id'])
									const nextModel = chatModelsById.get(id)
									const chosen = form.getFieldValue('model.reasoningEffort')
									// An effort the new model doesn't take can't be saved; fall back to its own default.
									const takes = nextModel?.efforts ?? []
									if (chosen !== 'provider-default' && !takes.includes(chosen)) {
										form.setFieldValue('model.reasoningEffort', 'provider-default')
									}
									setOfferedForModel(nextModel ? id : null)
								}}
							/>
							{!disabled &&
								offeredForModel === field.state.value &&
								selectedModel !== undefined && (
									<ModelRecommendationOffer
										form={form}
										selectedModel={selectedModel}
										onDismiss={dismissOffer}
									/>
								)}
						</>
					)
				}}
			</form.Field>
			<form.Subscribe selector={(s) => s.values.model}>
				{(model) => (
					<EffortField model={model} models={options.chat} onChange={handleEffortChange} />
				)}
			</form.Subscribe>
		</SettingsSection>
	)
})
