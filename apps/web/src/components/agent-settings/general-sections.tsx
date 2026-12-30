// The General tab's own sections: who the agent is, what it may spend, and the advanced groups.
import type { AgentSettings as Settings } from '@hare/core'
import {
	compactionSummary,
	subrequestBudgetSummary,
	effectiveCompaction,
	maskEndpointCredentials,
	otlpEndpointProblem,
	overflowWarningForField,
	recommendationHint,
	recommendModelSettings,
} from '@hare/definition'
import { effectiveEventCeilingUsd } from '@hare/kit/browser'
import { memo, useMemo } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LOOP_FIELDS, MEDIA_EVICTION_FIELD } from '@/lib/agent-loop-settings'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'
import { ResponseSchemaField } from './response-schema-field'

const CAP_MODE_OPTIONS = [
	{ value: 'hard', label: 'Hard: stop every turn at the daily cap' },
	{
		value: 'soft_events',
		label: 'Soft events: spare user turns; downgrade events until ceiling',
	},
] as const

const CONCURRENCY_OPTIONS = [
	{ value: 'queue', label: 'Queue: answer each in turn' },
	{ value: 'latest', label: 'Latest: answer only the newest' },
	{ value: 'merge', label: 'Merge: answer them together' },
	{ value: 'debounce', label: 'Debounce: wait for a pause, then answer' },
] as const

const EMPTY_CHAT_MODELS: Settings['options']['chat'] = []

function InstructionsStats({ form }: { form: SettingsForm }) {
	return (
		<form.Subscribe selector={(s) => s.values.instructions.length}>
			{(chars) =>
				chars > 0 ? (
					<FieldDescription className="-mt-3 text-xs tabular-nums">
						{chars.toLocaleString()} characters (~{Math.ceil(chars / 4).toLocaleString()} tokens)
					</FieldDescription>
				) : null
			}
		</form.Subscribe>
	)
}

export const AgentSection = memo(function AgentSection({
	form,
	disabled,
	compact,
}: {
	form: SettingsForm
	disabled: boolean
	compact: boolean
}) {
	return (
		<SettingsSection
			title="Agent"
			description="Who the agent is and how it should behave."
			disabled={disabled}
		>
			<form.AppField name="name">{(f) => <f.TextField label="Name" />}</form.AppField>
			{!compact && (
				<form.AppField name="description">
					{(f) => <f.TextField label="Description" multiline rows={2} />}
				</form.AppField>
			)}
			<form.AppField name="instructions">
				{(f) => (
					<f.TextField
						label="Standing instructions"
						hint="Followed in every turn. Changes apply from the next message."
						multiline
						rows={5}
						// A long prompt scrolls in its box, so the model below stays in view.
						className="max-h-56"
					/>
				)}
			</form.AppField>
			{!compact && <InstructionsStats form={form} />}
		</SettingsSection>
	)
})

export const SpendingSection = memo(function SpendingSection({
	form,
	disabled,
	advancedGroup,
	capResetText,
}: {
	form: SettingsForm
	disabled: boolean
	advancedGroup: RenderAdvancedGroup
	capResetText: string
}) {
	return (
		<SettingsSection
			title="Spending and timezone"
			description="What the agent may cost, and the clock it goes by."
			disabled={disabled}
			footer={advancedGroup({
				group: 'spending',
				children: (
					<>
						<form.AppField name="limits.capMode">
							{(f) => (
								<f.SelectField
									label="Cap mode"
									hint="Hard stops every turn at the daily cap. Soft events never blocks user turns and downgrades event/schedule turns to the fallback model until the event hard ceiling."
									options={CAP_MODE_OPTIONS}
								/>
							)}
						</form.AppField>
						<form.Subscribe selector={(s) => s.values.limits}>
							{(limits) => {
								const effective = effectiveEventCeilingUsd(limits)
								const sourceNote =
									limits.eventHardCeilingUsd === null ? ' (default: 2× daily cap)' : ''
								const modeNote =
									limits.capMode === 'soft_events'
										? `Effective ceiling: $${effective.toFixed(2)}/day${sourceNote}.`
										: `Applies when cap mode is soft events. Currently $${effective.toFixed(2)}/day${sourceNote}.`
								return (
									<form.Field name="limits.eventHardCeilingUsd">
										{(field) => {
											const id = `event-hard-ceiling-${field.name}`
											const invalid = !field.state.meta.isValid
											const errors = field.state.meta.errors.map((e) =>
												typeof e === 'string' ? { message: e } : e,
											) as Array<{ message?: string }>
											return (
												<Field data-invalid={invalid}>
													<FieldLabel htmlFor={id}>Event hard ceiling (USD)</FieldLabel>
													<Input
														id={id}
														type="number"
														inputMode="decimal"
														min={0}
														max={10_000}
														step={0.5}
														placeholder={effective.toFixed(2)}
														value={field.state.value === null ? '' : field.state.value}
														aria-invalid={invalid}
														data-problem={invalid || undefined}
														onBlur={field.handleBlur}
														onWheel={(e) => e.currentTarget.blur()}
														onChange={(e) =>
															field.handleChange(
																e.target.value === '' ? null : Number(e.target.value),
															)
														}
													/>
													<FieldDescription>
														Hard daily ceiling for event/schedule turns in soft events mode.{' '}
														{modeNote}
													</FieldDescription>
													{invalid && <FieldError errors={errors} />}
												</Field>
											)
										}}
									</form.Field>
								)
							}}
						</form.Subscribe>
					</>
				),
			})}
		>
			<form.AppField name="limits.dailyCapUsd">
				{(f) => (
					<f.NumberField
						label="Daily spend cap (USD)"
						hint={`The most this agent may be charged in a day, as billed (markup included). A turn stops after the step that reaches it; 0 stops every turn. ${capResetText}`}
						step={0.5}
						inputMode="decimal"
					/>
				)}
			</form.AppField>
			<form.AppField name="timezone">
				{(f) => (
					<f.TextField
						label="Agent's timezone"
						hint="Used for reminders and what 'today' means to the agent. IANA name, e.g. America/New_York. Recurring reminders and scheduled tasks run in this timezone."
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
				)}
			</form.AppField>
		</SettingsSection>
	)
})

export const AdvancedSection = memo(function AdvancedSection({
	form,
	disabled,
	advancedGroup,
	discards,
	chatModels = EMPTY_CHAT_MODELS,
	subrequestBudget,
}: {
	subrequestBudget?: Settings['subrequestBudget']
	form: SettingsForm
	disabled: boolean
	advancedGroup: RenderAdvancedGroup
	discards: number
	chatModels?: Settings['options']['chat']
}) {
	const chatModelsById = useMemo(() => new Map(chatModels.map((m) => [m.id, m])), [chatModels])
	return (
		<SettingsSection
			title="Advanced"
			description="The defaults suit most agents."
			footer={
				<div className="flex flex-col gap-3">
					{advancedGroup({
						group: 'conversation',
						children: (
							<>
								<form.AppField name="loop.messageConcurrency">
									{(f) => (
										<f.SelectField
											label="Messages sent during a reply"
											options={CONCURRENCY_OPTIONS}
										/>
									)}
								</form.AppField>
								<form.AppField name="loop.sendReasoning">
									{(f) => (
										<f.SwitchField
											label="Send reasoning"
											hint="Stream the model's thinking to the chat while it works."
										/>
									)}
								</form.AppField>
								<form.AppField name="loop.maxSteps">
									{(f) => <f.NumberField {...LOOP_FIELDS.maxSteps} />}
								</form.AppField>
								<form.AppField name="loop.stallTimeoutMs">
									{(f) => <f.NumberField {...LOOP_FIELDS.stallTimeoutMs} />}
								</form.AppField>
								{subrequestBudget && (
									<FieldDescription>{subrequestBudgetSummary(subrequestBudget)}</FieldDescription>
								)}
							</>
						),
					})}
					{advancedGroup({
						group: 'compaction',
						children: (
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									session: s.values.session,
								})}
							>
								{({ modelId, session }) => {
									const chatModel = chatModelsById.get(modelId)
									const rec = recommendModelSettings(chatModel)
									const compactRec = rec.session.compactAfterTokens
									const keepRec = rec.session.keepRecentTokens
									const guardRec = rec.session.overflowGuardTokens
									return (
										<>
											<form.AppField name="session.compaction.enabled">
												{(f) => (
													<f.SwitchField
														label="Compaction"
														hint="Off keeps the whole history, so a long thread can overflow the model."
													/>
												)}
											</form.AppField>
											<form.AppField name="session.compactAfterTokens">
												{(f) => (
													<f.NumberField
														label="Compact after (tokens)"
														min={compactRec.min}
														max={compactRec.max}
														step={1000}
														hint={`Measured by Think's own token estimate for the thread. ${recommendationHint(compactRec, { unit: 'tokens' })}`}
														warning={overflowWarningForField({
															path: 'session.compactAfterTokens',
															value: session.compactAfterTokens,
															model: chatModel,
															recommendations: rec,
														})}
													/>
												)}
											</form.AppField>
											<form.AppField name="session.keepRecentTokens">
												{(f) => (
													<f.NumberField
														label="Keep recent (tokens)"
														min={keepRec.min}
														max={keepRec.max}
														step={1000}
														hint={`Left verbatim after a compaction; fewer than the trigger. ${recommendationHint(keepRec, { unit: 'tokens' })}`}
														warning={overflowWarningForField({
															path: 'session.keepRecentTokens',
															value: session.keepRecentTokens,
															model: chatModel,
															recommendations: rec,
														})}
													/>
												)}
											</form.AppField>
											<form.AppField name="session.summaryRoundTokens">
												{(f) => (
													<f.NumberField
														label="Summary round (tokens)"
														min={4000}
														max={1_000_000}
														step={1000}
														hint="Most older history one summary call covers. A long thread compacts in several rounds."
													/>
												)}
											</form.AppField>
											<form.AppField name="session.summaryTimeoutMs">
												{(f) => (
													<f.NumberField
														label="Summary timeout (ms)"
														min={10_000}
														max={600_000}
														step={1000}
														hint="A summary still running after this is abandoned and the thread stays as it was."
													/>
												)}
											</form.AppField>
											<form.AppField name="session.overflowGuardTokens">
												{(f) => (
													<f.NumberField
														label="Overflow guard (tokens)"
														min={guardRec.min}
														max={guardRec.max}
														step={1000}
														hint={`Compact before a step whose reported input would pass this. 0 turns it off. ${recommendationHint(guardRec, { unit: 'tokens' })}`}
														warning={overflowWarningForField({
															path: 'session.overflowGuardTokens',
															value: session.overflowGuardTokens,
															model: chatModel,
															recommendations: rec,
														})}
													/>
												)}
											</form.AppField>
											<form.AppField name={MEDIA_EVICTION_FIELD.name}>
												{(f) => (
													<f.SwitchField
														label={MEDIA_EVICTION_FIELD.label}
														hint={MEDIA_EVICTION_FIELD.hint}
													/>
												)}
											</form.AppField>
											<FieldDescription className="font-medium text-foreground/80">
												{compactionSummary(effectiveCompaction(session))}
											</FieldDescription>
										</>
									)
								}}
							</form.Subscribe>
						),
					})}
					{advancedGroup({
						group: 'structuredOutput',
						children: (
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									fallbackId: s.values.model.fallbackId,
								})}
							>
								{({ modelId, fallbackId }) => (
									<form.Field name="responseSchema">
										{(f) => (
											<ResponseSchemaField
												key={discards}
												value={f.state.value}
												onChange={(next) => f.handleChange(next)}
												modelId={modelId}
												fallbackId={fallbackId}
												disabled={disabled}
											/>
										)}
									</form.Field>
								)}
							</form.Subscribe>
						),
					})}
					{advancedGroup({
						group: 'tracing',
						children: (
							<>
								<form.Subscribe selector={(s) => s.values.tracing}>
									{(tracing) => {
										const hareHosts = typeof window !== 'undefined' ? [window.location.host] : []
										const endpointProblem = tracing.endpoint
											? otlpEndpointProblem(tracing.endpoint, { hareHosts })
											: null
										const maskedEndpoint = tracing.endpoint
											? maskEndpointCredentials(tracing.endpoint)
											: null
										const effective = !tracing.enabled
											? 'Off (disabled for this agent)'
											: endpointProblem
												? `Off (endpoint rejected: ${endpointProblem})`
												: maskedEndpoint
													? `On (${tracing.content ? 'full content' : 'metadata only'}) → ${maskedEndpoint}`
													: 'Platform OTLP binding if configured, otherwise Off (no endpoint set)'
										return (
											<FieldDescription>
												Sends OpenTelemetry GenAI spans for turns and tool calls. Effective:{' '}
												{effective}.
											</FieldDescription>
										)
									}}
								</form.Subscribe>

								<form.AppField name="tracing.enabled">
									{(f) => (
										<f.SwitchField
											label="Enable OTLP tracing"
											hint="Active by default when an OTLP endpoint (or platform binding) is configured."
										/>
									)}
								</form.AppField>
								<form.Field
									name="tracing.endpoint"
									validators={{
										onChange: ({ value }) => {
											if (!value) return undefined
											const hareHosts = typeof window !== 'undefined' ? [window.location.host] : []
											return otlpEndpointProblem(value, { hareHosts }) ?? undefined
										},
									}}
								>
									{(field) => {
										const id = `tracing-endpoint-${field.name}`
										const invalid = !field.state.meta.isValid
										const errors = field.state.meta.errors.map((e) =>
											typeof e === 'string' ? { message: e } : e,
										) as Array<{ message?: string }>
										return (
											<Field data-invalid={invalid}>
												<FieldLabel htmlFor={id}>OTLP HTTP endpoint</FieldLabel>
												<Input
													id={id}
													type="url"
													placeholder="https://otel.example.com/v1/traces"
													value={field.state.value ?? ''}
													aria-invalid={invalid}
													data-problem={invalid || undefined}
													onBlur={field.handleBlur}
													onChange={(e) => {
														const v = e.target.value.trim()
														field.handleChange(v === '' ? null : v)
													}}
												/>
												<FieldDescription>
													Self-host / BYO OTLP/JSON traces endpoint (HTTPS, public host). Leave
													blank to use the platform OTLP binding if configured, or keep tracing off.
												</FieldDescription>
												{invalid ? <FieldError errors={errors} /> : null}
											</Field>
										)
									}}
								</form.Field>
								<form.AppField name="tracing.content">
									{(f) => (
										<f.SwitchField
											label="Record message & tool payloads"
											hint="Off by default (metadata only: timings, usage, status, ids). Turn on only when debugging with a trusted collector."
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				</div>
			}
		/>
	)
})
