// Pickers over the live catalog, with prices, and the reasoning effort that is really sent.
import type { AgentSettings as Settings } from '@hare/core'
import {
	type AgentDefinition,
	byokBillingText,
	byokModelProblem,
	byokProviderOf,
	effectiveEffort,
	effortLabel,
	isModelId,
	PROVIDER_DEFAULT_TEXT,
	recommendModelSettings,
} from '@hare/definition'
import { memo, useId, useMemo } from 'react'
import { ModelCombobox } from '@/components/model-combobox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import type { OrgByok } from '@/lib/byok'
import { formatMicroUsd, formatTokenPrice } from '@/lib/format'
import { modelSourceLabel } from '@/lib/model-source'

type ChatModel = Settings['options']['chat'][number]
type VoiceModel = Settings['options']['tts'][number]
type ByokModel = Settings['options']['byok']['chat'][number]

function contextText(tokens: number | null) {
	if (!tokens) return null
	return tokens >= 1_000_000
		? `${Number((tokens / 1_000_000).toFixed(1))}M context`
		: `${Math.round(tokens / 1000)}K context`
}

const chatDetails = (m: ChatModel) =>
	[modelSourceLabel(m.id), formatTokenPrice(m.price), contextText(m.contextWindow)]
		.filter(Boolean)
		.join(' · ')

/** "$0.015 per 1k characters", or "Price not listed". */
function voicePrice(m: VoiceModel) {
	const prices = Object.entries(m.price).map(([unit, micro]) => `${formatMicroUsd(micro)} ${unit}`)
	return prices.join(', ') || 'Price not listed'
}

/**
 * The reasoning effort the chat model is sent. A model whose catalog row lists efforts gets a picker showing
 * the level actually sent; one that lists none says the provider's default applies (L1).
 */
export const EffortField = memo(function EffortField({
	model,
	models,
	onChange,
}: {
	model: AgentDefinition['model']
	models: ChatModel[]
	onChange: (effort: AgentDefinition['model']['reasoningEffort']) => void
}) {
	const id = useId()
	const selected = useMemo(() => models.find((m) => m.id === model.id), [models, model.id])
	const rec = useMemo(() => recommendModelSettings(selected).model.reasoningEffort, [selected])
	const effective = useMemo(() => effectiveEffort({ model }, models), [model, models])
	const takes = rec.efforts
	if (rec.disabled || takes.length === 0)
		return (
			<Field>
				<FieldLabel>Reasoning effort</FieldLabel>
				<FieldDescription>
					{selected && selected.supportsReasoning === false
						? `${selected.label} does not support reasoning effort.`
						: PROVIDER_DEFAULT_TEXT}
				</FieldDescription>
			</Field>
		)
	return (
		<Field>
			<FieldLabel htmlFor={id}>Reasoning effort</FieldLabel>
			<Select
				value={effective}
				onValueChange={(e) => onChange(e as AgentDefinition['model']['reasoningEffort'])}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{takes.map((e) => (
						<SelectItem key={e} value={e}>
							{effortLabel(e)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<FieldDescription>
				Recommended: {effortLabel(rec.recommended)}.
				{model.reasoningEffort === 'provider-default' &&
					" Hare sends the model's lowest level unless you pick another."}
			</FieldDescription>
		</Field>
	)
})

/** Why a picker's model cannot be saved, with the way out; the reason is the one the server would give. */
function modelProblemText(options: {
	kind: 'chat' | 'tts' | 'stt' | 'live'
	modelId: string
	byok: OrgByok
}): string | null {
	const { kind, modelId, byok } = options
	const problem = byokModelProblem({ kind, modelId, ...byok })
	if (!problem) return null
	const provider = isModelId(modelId) ? byokProviderOf(modelId) : null
	if (!provider) return `${modelId} is no longer offered. Pick another model.`
	return byok.activeProviders.has(provider)
		? `${problem} Pick another model.`
		: `${problem} Add one under Provider keys (BYOK) on the Usage page, or pick another model.`
}

/** A chat model picker with the chosen model's price and context window, or whose key it runs on. */
export const ModelPicker = memo(function ModelPicker({
	label,
	hint,
	value,
	models,
	byokModels,
	byok,
	onChange,
}: {
	label: string
	hint?: string
	value: string
	models: ChatModel[]
	byokModels: ByokModel[]
	byok: OrgByok
	onChange: (id: string) => void
}) {
	const id = useId()
	const selected = useMemo(() => models.find((m) => m.id === value), [models, value])
	const comboboxModels = useMemo(
		() => models.map((m) => ({ id: m.id, label: m.label, detail: chatDetails(m) })),
		[models],
	)
	const selectedDetails = useMemo(() => (selected ? chatDetails(selected) : null), [selected])
	const provider = isModelId(value) ? byokProviderOf(value) : null
	const problem = selected ? null : modelProblemText({ kind: 'chat', modelId: value, byok })
	return (
		<Field data-invalid={problem !== null}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<ModelCombobox
				id={id}
				kind="chat"
				value={value}
				models={comboboxModels}
				byokModels={byokModels}
				byok={byok}
				onChange={onChange}
			/>
			{problem ? (
				<FieldError className="break-words">{problem}</FieldError>
			) : selected ? (
				<FieldDescription>
					{selectedDetails}
					{provider &&
						byok.activeProviders.has(provider) &&
						` Runs on your ${provider} key: your provider bills it, Hare does not.`}
				</FieldDescription>
			) : (
				<FieldDescription className="break-words">
					Runs on your {provider} key. Your provider bills its tokens; Hare does not.
				</FieldDescription>
			)}
			{selected?.deprecationDate && (
				<FieldDescription>
					{selected.label} is due to be retired on {selected.deprecationDate}.
				</FieldDescription>
			)}
			{hint && <FieldDescription>{hint}</FieldDescription>}
		</Field>
	)
})

/** A speech model picker with the chosen model's price, or whose key it runs on. */
export const VoiceModelField = memo(function VoiceModelField({
	label,
	kind,
	value,
	models,
	byokModels,
	byok,
	onChange,
}: {
	label: string
	kind: 'tts' | 'stt' | 'live'
	value: string
	models: VoiceModel[]
	byokModels: ByokModel[]
	byok: OrgByok
	onChange: (id: string) => void
}) {
	const id = useId()
	const selected = useMemo(() => models.find((m) => m.id === value), [models, value])
	const byokSelected = useMemo(() => byokModels.find((m) => m.id === value), [byokModels, value])
	const comboboxModels = useMemo(
		() => models.map((m) => ({ id: m.id, label: m.label, detail: voicePrice(m) })),
		[models],
	)
	const selectedPrice = useMemo(() => (selected ? voicePrice(selected) : null), [selected])
	const isCustom = !selected && !byokSelected && Boolean(value)
	const problem = selected ? null : modelProblemText({ kind, modelId: value, byok })
	const provider = byokProviderOf(value)
	return (
		<Field data-invalid={problem !== null}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<ModelCombobox
				id={id}
				kind={kind}
				value={value}
				models={comboboxModels}
				byokModels={byokModels}
				byok={byok}
				onChange={onChange}
			/>
			{problem ? (
				<>
					{isCustom && provider && (
						<FieldDescription className="break-words">Custom model ({value})</FieldDescription>
					)}
					<FieldError className="break-words">{problem}</FieldError>
				</>
			) : (
				<FieldDescription className="break-words">
					{selected
						? selectedPrice
						: isCustom
							? `Custom model (${value}) · ${byokBillingText(provider ?? '')}`
							: byokBillingText(provider ?? '')}
				</FieldDescription>
			)}
		</Field>
	)
})
