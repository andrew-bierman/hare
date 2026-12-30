// Full-duplex Live Agent settings: model/speaker, dual-model reasoner, VAD/audio, and ephemeral/hardware transport.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { memo } from 'react'
import { FieldDescription } from '@/components/ui/field'
import type { OrgByok } from '@/lib/byok'
import { VoiceModelField } from './model-pickers'
import type { SettingsForm } from './settings-form'

const EMPTY_VOICE_MODELS: Settings['options']['tts'] = []

const VAD_MODE_OPTIONS = [
	{ value: 'server_vad', label: 'Server VAD (silence-based)' },
	{ value: 'semantic_vad', label: 'Semantic VAD (OpenAI)' },
	{ value: 'disabled', label: 'Disabled (manual / push-to-talk)' },
] as const

export const LiveVoiceFields = memo(function LiveVoiceFields({
	form,
	voiceMode,
	compact,
	options,
	byok,
	speakersOf,
}: {
	form: SettingsForm
	voiceMode: 'live' | 'dual'
	compact: boolean
	options: Settings['options']
	byok: OrgByok
	speakersOf: (modelId: string) => readonly string[] | undefined
}) {
	return (
		<div className="flex flex-col gap-4">
			<form.Field name="voice.live.model">
				{(field) => (
					<VoiceModelField
						label="Live voice model"
						kind="live"
						value={field.state.value}
						models={EMPTY_VOICE_MODELS}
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
			{voiceMode === 'dual' && !compact && (
				<div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3.5">
					<div>
						<p className="font-medium text-sm">Dual-Model (Live + Think)</p>
						<FieldDescription>
							Pairs this realtime voice model for speech and barge-in with Think (your agent&apos;s
							primary model and tools) on the voice channel.
						</FieldDescription>
					</div>
					<form.AppField name="voice.live.dual.delegationInstructions">
						{(f) => <f.TextField label="Delegation instructions" multiline rows={3} />}
					</form.AppField>
					<form.AppField name="voice.live.dual.thinkTimeoutMs">
						{(f) => (
							<f.NumberField
								label="Wait for the answer (ms)"
								hint="Maximum time to wait for a delegated Think turn (5,000–120,000 ms)."
							/>
						)}
					</form.AppField>
				</div>
			)}
		</div>
	)
})

export const LiveVoiceAdvancedFields = memo(function LiveVoiceAdvancedFields({
	form,
}: {
	form: SettingsForm
}) {
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-3">
				<p className="font-medium text-sm">Turn Detection &amp; Audio</p>
				<form.AppField name="voice.live.vad.mode">
					{(f) => <f.SelectField label="Turn detection" options={VAD_MODE_OPTIONS} />}
				</form.AppField>
				<form.AppField name="voice.live.vad.interruptOnSpeech">
					{(f) => (
						<f.SwitchField
							label="Interrupt on speech (barge-in)"
							hint="Stop agent playback immediately when the caller starts speaking."
						/>
					)}
				</form.AppField>
				<div className="grid gap-3 sm:grid-cols-3">
					<form.AppField name="voice.live.vad.silenceDurationMs">
						{(f) => <f.NumberField label="End-of-turn silence (ms)" />}
					</form.AppField>
					<form.AppField name="voice.live.vad.threshold">
						{(f) => <f.NumberField label="VAD threshold (0–1)" step={0.05} />}
					</form.AppField>
					<form.AppField name="voice.live.vad.prefixPaddingMs">
						{(f) => <f.NumberField label="Prefix padding (ms)" />}
					</form.AppField>
				</div>
				<form.AppField name="voice.live.transcription.enabled">
					{(f) => <f.SwitchField label="Transcribe caller speech" />}
				</form.AppField>
				<form.AppField name="voice.live.transcription.model">
					{(f) => (
						<f.TextField
							label="Input transcription model"
							hint="Used by OpenAI Realtime for caller transcripts."
						/>
					)}
				</form.AppField>
			</div>
			<div className="flex flex-col gap-3 border-t pt-3">
				<p className="font-medium text-sm">Hardware &amp; Ephemeral Sessions</p>
				<form.AppField name="voice.live.ephemeral.allowWebRtc">
					{(f) => (
						<f.SwitchField
							label="Allow direct WebRTC / ephemeral tokens"
							hint="When off, ESP32 and browser clients connect through Hare WebSocket relay only."
						/>
					)}
				</form.AppField>
				<form.AppField name="voice.live.ephemeral.ttlSeconds">
					{(f) => (
						<f.NumberField
							label="Session token TTL (seconds)"
							hint="Lifetime of tokens minted by POST /api/v1/agents/:agentId/live/session (60–3,600 s)."
						/>
					)}
				</form.AppField>
			</div>
		</div>
	)
})
