// The chat and fallback models, caching, sampling and provider options.
import type { AgentSettings as Settings } from '@hare/core'
import {
	type AgentDefinition,
	effectiveEffort,
	effectivePromptCaching,
	effectiveSampling,
	effortLabel,
	promptCachingLabel,
} from '@hare/definition'
import { SettingsSection } from '@/components/settings-groups'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldSeparator,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { EffortField, ModelPicker } from './model-pickers'
import { ProviderOptionsFieldView, StopSequencesFieldView } from './sampling-fields'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function ModelSection({
	form,
	disabled,
	compact,
	options,
	activeByokProviders,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	compact: boolean
	options: Settings['options']
	activeByokProviders: ReadonlySet<string>
	advancedGroup: RenderAdvancedGroup
}) {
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
												)}.${model.fallbackId === model.id ? ' Same as the chat model, so no fallback leg runs.' : ''}`}
												value={field.state.value}
												models={options.chat}
												byokModels={options.byok.chat}
												activeByokProviders={activeByokProviders}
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
									const chatModel = options.chat.find((m) => m.id === modelId)
									const chatEff = effectiveSampling({
										modelId,
										contextWindow: chatModel?.contextWindow ?? null,
										sampling,
									}).effective
									const fallbackModel = options.chat.find((m) => m.id === fallbackId)
									const fallbackEff = effectiveSampling({
										modelId: fallbackId,
										contextWindow: fallbackModel?.contextWindow ?? null,
										sampling,
									}).effective
									return (
										<>
											<FieldSeparator />
											<div className="flex flex-col gap-3">
												<div>
													<FieldTitle>Sampling</FieldTitle>
													<FieldDescription>
														Leave blank for the provider's default. Applies to the chat and fallback
														models.
													</FieldDescription>
												</div>
												<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
													{(
														[
															{
																key: 'temperature',
																label: 'Temperature',
																min: 0,
																max: 2,
																step: 0.1,
															},
															{
																key: 'topP',
																label: 'Top P',
																min: 0,
																max: 1,
																step: 0.05,
															},
															{
																key: 'maxOutputTokens',
																label: 'Max output tokens',
																min: 64,
																max: 131_072,
																step: 64,
															},
															{
																key: 'presencePenalty',
																label: 'Presence penalty',
																min: -2,
																max: 2,
																step: 0.1,
															},
															{
																key: 'frequencyPenalty',
																label: 'Frequency penalty',
																min: -2,
																max: 2,
																step: 0.1,
															},
															{
																key: 'seed',
																label: 'Seed',
																min: 0,
																max: 2_147_483_647,
																step: 1,
															},
														] as const
													).map((item) => (
														<form.Field key={item.key} name={`model.sampling.${item.key}`}>
															{(field) => {
																const problem = field.state.meta.errors[0]
																return (
																	<Field data-invalid={!!problem}>
																		<FieldLabel htmlFor={`sampling-${item.key}`}>
																			{item.label}
																		</FieldLabel>
																		<Input
																			id={`sampling-${item.key}`}
																			type="number"
																			// The iPhone decimal keypad has no minus key.
																			inputMode={item.min < 0 ? undefined : 'decimal'}
																			min={item.min}
																			max={item.max}
																			step={item.step}
																			placeholder="provider-default"
																			value={
																				field.state.value === null ? '' : String(field.state.value)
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
																		{problem && <FieldError>{String(problem)}</FieldError>}
																	</Field>
																)
															}}
														</form.Field>
													))}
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
												onChange={(next) => form.setFieldValue('model.providerOptions', next)}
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
				{(field) => (
					<form.Subscribe selector={(s) => s.values.model.reasoningEffort}>
						{(chosen) => (
							<ModelPicker
								label="Chat model"
								value={field.state.value}
								models={options.chat}
								byokModels={options.byok.chat}
								activeByokProviders={activeByokProviders}
								onChange={(id) => {
									field.handleChange(id as AgentDefinition['model']['id'])
									// An effort the new model doesn't take can't be saved; fall back to its own default.
									const takes = options.chat.find((m) => m.id === id)?.efforts ?? []
									if (chosen !== 'provider-default' && !takes.includes(chosen))
										form.setFieldValue('model.reasoningEffort', 'provider-default')
								}}
							/>
						)}
					</form.Subscribe>
				)}
			</form.Field>
			<form.Subscribe selector={(s) => s.values.model}>
				{(model) => (
					<EffortField
						model={model}
						models={options.chat}
						onChange={(e) => form.setFieldValue('model.reasoningEffort', e)}
					/>
				)}
			</form.Subscribe>
		</SettingsSection>
	)
}
