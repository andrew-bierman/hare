// Spoken calls: models, speaker, instructions and key terms.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useId } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	keytermProblem,
	keytermsEffectiveLabel,
	keytermsLimitProblem,
	MAX_KEYTERM_CHARS,
	MAX_KEYTERMS,
	parseKeyterms,
} from '@/lib/voice-keyterms'
import type { OrgByok } from '@/lib/byok'
import { VoiceModelField } from './model-pickers'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function VoiceSection({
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
	const keytermsId = useId()
	/** The voices a listed text-to-speech or live model takes; undefined for a custom model, whose provider alone knows. */
	const speakersOf = (modelId: string) =>
		[...options.tts, ...options.byok.tts, ...options.byok.live].find((m) => m.id === modelId)
			?.speakers

	return (
		<SettingsSection
			title="Voice"
			description="Spoken calls with the agent. Voice must also be on for the organization."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'voice',
					children: (
						<>
							<form.AppField name="voice.plainSpeech">
								{(f) => (
									<f.SwitchField
										label="Plain speech"
										hint="Strip markdown and emoji before speaking."
									/>
								)}
							</form.AppField>
							<form.AppField name="voice.minTranscriptChars">
								{(f) => (
									<f.NumberField
										label="Shortest transcript (characters)"
										hint="Shorter utterances are ignored as noise."
									/>
								)}
							</form.AppField>
						</>
					),
				})
			}
		>
			<form.AppField name="voice.enabled">
				{(f) => <f.SwitchField label="Voice calls" />}
			</form.AppField>
			<form.AppField name="voice.mode">
				{(f) => (
					<f.SelectField
						label="Voice mode"
						options={[
							{ value: 'pipeline', label: 'Pipeline (STT → LLM → TTS)' },
							{ value: 'live', label: 'Live Agent (Native)' },
							{ value: 'dual', label: 'Live Agent (Dual-Model)' },
						]}
					/>
				)}
			</form.AppField>
			<form.Subscribe selector={(s) => s.values.voice.mode}>
				{(voiceMode) =>
					voiceMode === 'pipeline' ? (
						<>
							<form.Field name="voice.tts.model">
								{(field) => (
									<VoiceModelField
										label="Text to speech"
										kind="tts"
										value={field.state.value}
										models={options.tts}
										byokModels={options.byok.tts}
										byok={byok}
										onChange={(id) => {
											field.handleChange(id as AgentDefinition['voice']['tts']['model'])
											const speakers = speakersOf(id)
											if (speakers && !speakers.includes(form.getFieldValue('voice.tts.speaker')))
												form.setFieldValue('voice.tts.speaker', speakers[0] ?? '')
										}}
									/>
								)}
							</form.Field>
							<form.Subscribe selector={(s) => s.values.voice.tts.model}>
								{(tts) => (
									<form.AppField name="voice.tts.speaker">
										{(f) => {
											const speakers = speakersOf(tts)
											return speakers ? (
												<f.SelectField
													label="Speaker"
													options={speakers.map((s) => ({
														value: s,
														label: s.charAt(0).toUpperCase() + s.slice(1),
													}))}
												/>
											) : (
												<f.TextField
													label="Speaker"
													hint="The voice name as the custom model's provider spells it."
												/>
											)
										}}
									</form.AppField>
								)}
							</form.Subscribe>
							<form.Field name="voice.stt.model">
								{(field) => (
									<VoiceModelField
										label="Speech to text"
										kind="stt"
										value={field.state.value}
										models={options.stt}
										byokModels={options.byok.stt}
										byok={byok}
										onChange={(id) =>
											field.handleChange(id as AgentDefinition['voice']['stt']['model'])
										}
									/>
								)}
							</form.Field>
						</>
					) : (
						<>
							<form.Field name="voice.live.model">
								{(field) => (
									<VoiceModelField
										label="Live voice model"
										kind="live"
										value={field.state.value}
										models={[]}
										byokModels={options.byok.live}
										byok={byok}
										onChange={(id) => {
											field.handleChange(id as AgentDefinition['voice']['live']['model'])
											const speakers = speakersOf(id)
											if (speakers && !speakers.includes(form.getFieldValue('voice.live.speaker')))
												form.setFieldValue('voice.live.speaker', speakers[0] ?? '')
										}}
									/>
								)}
							</form.Field>
							<form.Subscribe selector={(s) => s.values.voice.live.model}>
								{(liveModel) => (
									<form.AppField name="voice.live.speaker">
										{(f) => {
											const speakers = speakersOf(liveModel)
											return speakers ? (
												<f.SelectField
													label="Live speaker"
													options={speakers.map((s) => ({
														value: s,
														label: s.charAt(0).toUpperCase() + s.slice(1),
													}))}
												/>
											) : (
												<f.TextField
													label="Live speaker"
													hint="The voice name as the live model's provider spells it."
												/>
											)
										}}
									</form.AppField>
								)}
							</form.Subscribe>
							{voiceMode === 'dual' && (
								<FieldDescription>
									Dual-Model Live pairs this realtime voice model for speech and barge-in with your
									agent&apos;s primary chat model for reasoning and tools.
								</FieldDescription>
							)}
						</>
					)
				}
			</form.Subscribe>
			{!compact && (
				<>
					<form.AppField name="voice.turnInstructions">
						{(f) => <f.TextField label="Voice instructions" multiline rows={4} />}
					</form.AppField>
					<Field>
						<FieldLabel>Key terms</FieldLabel>
						<FieldDescription>
							Names or jargon speech recognition should expect. Up to {MAX_KEYTERMS} terms,{' '}
							{MAX_KEYTERM_CHARS} characters each. Paste a comma- or newline-separated list to add
							several. Changes apply from the next call after saving.
						</FieldDescription>
						<form.Field name="voice.keyterms" mode="array">
							{(field) => (
								// `mode="array"` only re-renders when the list length changes, so subscribe to the
								// values themselves to keep each row's text and validation message in step.
								<form.Subscribe selector={(s) => s.values.voice.keyterms}>
									{(keyterms) => {
										const limitProblem = keytermsLimitProblem(keyterms.length)
										return (
											<div className="flex flex-col gap-2">
												{keyterms.map((term, i) => {
													const problem = keytermProblem(term)
													const label = `Key term ${i + 1}`
													const id = `${keytermsId}-${i}`
													return (
														<Field key={i} data-invalid={!!problem}>
															<FieldLabel htmlFor={id} className="sr-only">
																{label}
															</FieldLabel>
															<div className="flex items-center gap-2">
																<Input
																	id={id}
																	value={term}
																	placeholder="e.g. Bierman, Hare, Nova-3"
																	aria-invalid={!!problem}
																	data-problem={!!problem || undefined}
																	disabled={disabled}
																	onChange={(e) => field.replaceValue(i, e.target.value)}
																	onBlur={(e) => {
																		field.handleBlur()
																		const parsed = parseKeyterms(e.target.value)
																		if (parsed.length === 0) {
																			if (e.target.value !== '') field.replaceValue(i, '')
																			return
																		}
																		if (parsed.length === 1 && parsed[0] !== term) {
																			field.replaceValue(i, parsed[0] ?? '')
																			return
																		}
																		if (parsed.length > 1) {
																			field.setValue([
																				...keyterms.slice(0, i),
																				...parsed,
																				...keyterms.slice(i + 1),
																			])
																		}
																	}}
																/>
																<Button
																	type="button"
																	variant="ghost"
																	size="icon"
																	disabled={disabled}
																	aria-label={`Remove key term ${i + 1}`}
																	onClick={() => field.removeValue(i)}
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
														disabled={disabled || keyterms.length >= MAX_KEYTERMS}
														onClick={() => field.pushValue('')}
													>
														<PlusIcon />
														Add key term
													</Button>
												</Field>
												{limitProblem && <FieldError>{limitProblem}</FieldError>}
											</div>
										)
									}}
								</form.Subscribe>
							)}
						</form.Field>
						<form.Subscribe selector={(s) => s.values.voice.keyterms}>
							{(keyterms) => (
								<FieldDescription className="font-medium text-foreground/80">
									{keytermsEffectiveLabel(keyterms)}
								</FieldDescription>
							)}
						</form.Subscribe>
					</Field>
				</>
			)}
		</SettingsSection>
	)
}
