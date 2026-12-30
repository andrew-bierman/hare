// The agent's character: a live preview, then shape, colour and temperament. Automatic is a choice like any
// other, and the preview always shows what it resolves to.
import {
	PERSONA_COLOR_LABELS,
	PERSONA_COLORS,
	PERSONA_SHAPE_LABELS,
	PERSONA_SHAPES,
	PERSONA_TEMPERAMENT_LABELS,
	PERSONA_TEMPERAMENTS,
	type PersonaChoice,
	type PersonaLook,
	resolvePersona,
} from '@hare/definition'
import { memo, type ReactNode, useState } from 'react'
import { AgentPersona } from '@/components/persona/agent-persona'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { PERSONA_STATE_LABELS, type PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import type { SettingsForm } from './settings-form'

const PREVIEW_STATES = Object.keys(PERSONA_STATE_LABELS) as PersonaState[]

export const PersonaSection = memo(function PersonaSection({
	form,
	disabled,
	agentId,
}: {
	form: SettingsForm
	disabled: boolean
	agentId: string
}) {
	const [state, setState] = useState<PersonaState>('idle')
	return (
		<SettingsSection
			title="Look"
			description="The character you see in chats and calls."
			disabled={disabled}
		>
			<form.Subscribe selector={(s) => s.values.persona}>
				{(choice) => {
					const look = resolvePersona({ choice, agentId })
					const set = <K extends keyof PersonaChoice>(key: K, value: PersonaChoice[K]) =>
						form.setFieldValue('persona', { ...choice, [key]: value })
					return (
						<div className="flex flex-col gap-6">
							<div className="flex flex-col items-center gap-4 rounded-xl bg-muted/50 px-4 py-8">
								<AgentPersona look={look} state={state} label="Preview" className="size-32" />
								<div
									role="group"
									aria-label="Preview a state"
									className="flex flex-wrap justify-center gap-1"
								>
									{PREVIEW_STATES.map((option) => (
										<Button
											key={option}
											type="button"
											size="xs"
											variant={state === option ? 'secondary' : 'ghost'}
											aria-pressed={state === option}
											onClick={() => setState(option)}
										>
											{PERSONA_STATE_LABELS[option]}
										</Button>
									))}
								</div>
							</div>
							<Choices
								legend="Shape"
								selected={choice.shape}
								automaticValue={resolvePersona({ agentId }).shape}
								automatic={PERSONA_SHAPE_LABELS[resolvePersona({ agentId }).shape]}
								options={PERSONA_SHAPES}
								labels={PERSONA_SHAPE_LABELS}
								onSelect={(value) => set('shape', value)}
								preview={(shape) => <Swatch look={{ ...look, shape }} />}
							/>
							<Choices
								legend="Colour"
								selected={choice.color}
								automaticValue={resolvePersona({ agentId }).color}
								automatic={PERSONA_COLOR_LABELS[resolvePersona({ agentId }).color]}
								options={PERSONA_COLORS}
								labels={PERSONA_COLOR_LABELS}
								onSelect={(value) => set('color', value)}
								preview={(color) => <Swatch look={{ ...look, color }} />}
							/>
							<Choices
								legend="Personality"
								selected={choice.temperament}
								automaticValue={resolvePersona({ agentId }).temperament}
								automatic={temperamentName(resolvePersona({ agentId }).temperament)}
								options={PERSONA_TEMPERAMENTS}
								labels={PERSONA_TEMPERAMENT_LABELS}
								onSelect={(value) => set('temperament', value)}
								preview={(temperament) => <Swatch look={{ ...look, temperament }} />}
							/>
						</div>
					)
				}}
			</form.Subscribe>
		</SettingsSection>
	)
})

/** The word before the colon: "Calm". */
function temperamentName(temperament: PersonaLook['temperament']) {
	return PERSONA_TEMPERAMENT_LABELS[temperament].split(':')[0] ?? temperament
}

function Swatch({ look }: { look: PersonaLook }) {
	return <AgentPersona look={look} className="size-9" />
}

/** A row of radio buttons drawn as the persona each one would give. */
function Choices<T extends string>({
	legend,
	selected,
	automatic,
	automaticValue,
	options,
	labels,
	onSelect,
	preview,
}: {
	legend: string
	selected: T | 'auto'
	/** What automatic picks for this agent. */
	automatic: string
	automaticValue: T
	options: readonly T[]
	labels: Record<T, string>
	onSelect: (value: T | 'auto') => void
	preview: (value: T) => ReactNode
}) {
	const name = `persona-${legend.toLowerCase()}`
	const item = ({ value, label, art }: { value: T | 'auto'; label: string; art?: ReactNode }) => (
		<label
			key={value}
			title={label}
			className={cn(
				'flex min-h-16 min-w-16 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-transparent px-2 py-2 text-xs has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
				selected === value ? 'border-border bg-muted font-medium' : 'hover:bg-muted/60',
			)}
		>
			<input
				type="radio"
				className="sr-only"
				name={name}
				value={value}
				checked={selected === value}
				onChange={() => onSelect(value)}
			/>
			{art}
			<span>{label.split(':')[0]}</span>
		</label>
	)
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className="mb-2 font-medium text-sm">{legend}</legend>
			<div className="flex flex-wrap gap-1">
				{item({
					value: 'auto',
					label: `Automatic (${automatic})`,
					art: preview(automaticValue),
				})}
				{options.map((value) => item({ value, label: labels[value], art: preview(value) }))}
			</div>
		</fieldset>
	)
}
