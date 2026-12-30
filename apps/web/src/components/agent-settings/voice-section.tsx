// Spoken calls: models, speaker, instructions and key terms.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { memo, useCallback, useId, useMemo } from 'react'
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
import { useListKeys } from '@/lib/list-keys'
import type { OrgByok } from '@/lib/byok'
import { LiveVoiceAdvancedFields, LiveVoiceFields } from './live-voice-fields'
import { VoiceModelField } from './model-pickers'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

const VOICE_MODE_OPTIONS = [
	{ value: 'pipeline', label: 'Turn-based (STT → Think → TTS)' },
	{ value: 'live', label: 'Live (Native Audio)' },
	{ value: 'dual', label: 'Dual-Model (Live + Think)' },
] as const

export const VoiceSection = memo(function VoiceSection({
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
	const keytermKeys = useListKeys(form.state.values.voice.keyterms.length)
	const speakersByModel = useMemo(() => {
		const map = new Map<string, readonly string[] | undefined>()
		for (const m of options.tts) if (!map.has(m.id)) map.set(m.id, m.speakers)
		for (const m of options.byok.tts) if (!map.has(m.id)) map.set(m.id, m.speakers)
		for (const m of options.byok.live) if (!map.has(m.id)) map.set(m.id, m.speakers)
		return map
	}, [options.tts, options.byok.tts, options.byok.live])
	/** The voices a listed text-to-speech or live model takes; undefined for a custom model, whose provider alone knows. */
	const speakersOf = useCallback(
		(modelId: string) => speakersByModel.get(modelId),
		[speakersByModel],
	)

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
						<form.Subscribe selector={(s) => s.values.voice.mode}>
							{(voiceMode) =>
								voiceMode === 'pipeline' ? (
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
								) : (
									<LiveVoiceAdvancedFields form={form} />
								)
							}
						</form.Subscribe>
					),
				})
			}
		>
			<form.AppField name="voice.enabled">
				{(f) => <f.SwitchField label="Voice calls" />}
			</form.AppField>
			<form.AppField name="voice.mode">
				{(f) => <f.SelectField label="Voice mode" options={VOICE_MODE_OPTIONS} />}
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
						<LiveVoiceFields
							form={form}
							voiceMode={voiceMode}
							compact={compact}
							options={options}
							byok={byok}
							speakersOf={speakersOf}
						/>
					)
				}
			</form.Subscribe>
			{!compact && (
				<>
					<form.AppField name="voice.turnInstructions">
						{(f) => <f.TextField label="Voice instructions" multiline rows={4} />}
					</form.AppField>
					<Field>
						<div className="flex items-center justify-between gap-2">
							<FieldLabel>Key terms</FieldLabel>
							<form.Subscribe selector={(s) => s.values.voice.keyterms.length}>
								{(count) => (
									<span className="font-mono text-muted-foreground text-xs tabular-nums">
										{count} / {MAX_KEYTERMS}
									</span>
								)}
							</form.Subscribe>
						</div>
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
														<Field key={keytermKeys.keyAt(i)} data-invalid={!!problem}>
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
																			keytermKeys.replaceRange(i, parsed.length)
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
																	onClick={() => {
																		keytermKeys.removeAt(i)
																		field.removeValue(i)
																	}}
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
														onClick={() => {
															keytermKeys.append()
															field.pushValue('')
														}}
													>
														<PlusIcon />
														Add key term
													</Button>
													{keyterms.length > 1 && (
														<Button
															type="button"
															variant="ghost"
															size="sm"
															disabled={disabled}
															onClick={() => {
																for (let i = keyterms.length - 1; i >= 0; i--)
																	keytermKeys.removeAt(i)
																field.setValue([])
															}}
														>
															Clear all
														</Button>
													)}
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
})
