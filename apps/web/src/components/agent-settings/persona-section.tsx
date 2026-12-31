// The agent's look, folded away: the avatar and colour in use show on the closed row. Opening it gives a
// preview in every state, the avatar and the colours. Automatic is a choice like any other and names what
// it resolves to.
import {
	PERSONA_COLOR_LABELS,
	PERSONA_COLORS,
	PERSONA_MASCOT_LABELS,
	PERSONA_MASCOTS,
	PERSONA_STYLE_LABELS,
	PERSONA_STYLES,
	resolvePersona,
} from '@hare/definition'
import { ChevronRightIcon } from 'lucide-react'
import { memo, type ReactNode, useState } from 'react'
import { AgentPersona, PersonaDot } from '@/components/persona/agent-persona'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { PERSONA_STATE_LABELS, type PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import type { SettingsForm } from './settings-form'

const PREVIEW_STATES = Object.keys(PERSONA_STATE_LABELS) as PersonaState[]

/** One radio drawn as a pill. */
function Choice({
	name,
	value,
	checked,
	onSelect,
	children,
}: {
	name: string
	value: string
	checked: boolean
	onSelect: () => void
	children: ReactNode
}) {
	return (
		<label
			className={cn(
				'flex cursor-pointer items-center gap-2 rounded-full border border-transparent px-3 py-1.5 text-xs has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
				checked ? 'border-border bg-muted font-medium' : 'hover:bg-muted/60',
			)}
		>
			<input
				type="radio"
				className="sr-only"
				name={name}
				value={value}
				checked={checked}
				onChange={onSelect}
			/>
			{children}
		</label>
	)
}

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
	const automatic = resolvePersona({ agentId })
	return (
		<SettingsSection
			title="Look"
			description="The avatar you see in chats and calls."
			disabled={disabled}
		>
			<form.Subscribe selector={(s) => s.values.persona}>
				{(choice) => {
					const look = resolvePersona({ choice, agentId })
					const chosen =
						choice.color === 'auto'
							? `Automatic (${PERSONA_COLOR_LABELS[look.color]})`
							: PERSONA_COLOR_LABELS[look.color]
					const avatar =
						look.style === 'mascot'
							? `${PERSONA_MASCOT_LABELS[look.mascot!]} mascot`
							: PERSONA_STYLE_LABELS.orb
					return (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									className="group h-auto w-full justify-start whitespace-normal py-2 text-left"
								>
									<PersonaDot look={look} />
									<span className="min-w-0">
										{avatar}. Colour: {chosen}
									</span>
									<ChevronRightIcon className="ml-auto group-data-[state=open]:rotate-90" />
								</Button>
							</CollapsibleTrigger>
							<CollapsibleContent className="flex flex-col gap-4 pt-4">
								<div className="flex flex-col items-center gap-4 rounded-xl bg-muted/50 px-4 py-8">
									<AgentPersona
										look={look}
										state={state}
										label="Preview"
										animated
										className="size-32"
									/>
									<Select value={state} onValueChange={(value) => setState(value as PersonaState)}>
										<SelectTrigger size="sm" aria-label="Preview a state">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{PREVIEW_STATES.map((option) => (
												<SelectItem key={option} value={option}>
													{PERSONA_STATE_LABELS[option]}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
								<fieldset className="flex flex-wrap gap-1">
									<legend className="sr-only">Avatar</legend>
									{PERSONA_STYLES.map((value) => (
										<Choice
											key={value}
											name="persona-style"
											value={value}
											checked={choice.style === value}
											onSelect={() => form.setFieldValue('persona', { ...choice, style: value })}
										>
											{PERSONA_STYLE_LABELS[value]}
										</Choice>
									))}
								</fieldset>
								{choice.style === 'mascot' && (
									<fieldset className="flex flex-wrap gap-1">
										<legend className="sr-only">Mascot</legend>
										{(['auto', ...PERSONA_MASCOTS] as const).map((value) => (
											<Choice
												key={value}
												name="persona-mascot"
												value={value}
												checked={choice.mascot === value}
												onSelect={() => form.setFieldValue('persona', { ...choice, mascot: value })}
											>
												<AgentPersona
													look={{ ...look, mascot: value === 'auto' ? automatic.mascot : value }}
													className="size-7"
												/>
												{value === 'auto'
													? `Automatic (${PERSONA_MASCOT_LABELS[automatic.mascot!]})`
													: PERSONA_MASCOT_LABELS[value]}
											</Choice>
										))}
									</fieldset>
								)}
								<fieldset className="flex flex-wrap gap-1">
									<legend className="sr-only">Colour</legend>
									{(['auto', ...PERSONA_COLORS] as const).map((value) => (
										<Choice
											key={value}
											name="persona-colour"
											value={value}
											checked={choice.color === value}
											onSelect={() => form.setFieldValue('persona', { ...choice, color: value })}
										>
											<PersonaDot look={{ color: value === 'auto' ? automatic.color : value }} />
											{value === 'auto'
												? `Automatic (${PERSONA_COLOR_LABELS[automatic.color]})`
												: PERSONA_COLOR_LABELS[value]}
										</Choice>
									))}
								</fieldset>
							</CollapsibleContent>
						</Collapsible>
					)
				}}
			</form.Subscribe>
		</SettingsSection>
	)
})
