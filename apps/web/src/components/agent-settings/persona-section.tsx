// The agent's look, folded away: the colour in use shows on the closed row. Opening it gives a preview in
// every state and the colours. Automatic is a choice like any other and names what it resolves to.
import { PERSONA_COLOR_LABELS, PERSONA_COLORS, resolvePersona } from '@hare/definition'
import { ChevronRightIcon } from 'lucide-react'
import { memo, useState } from 'react'
import { AgentPersona, PersonaDot } from '@/components/persona/agent-persona'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
	const automatic = resolvePersona({ agentId }).color
	return (
		<SettingsSection
			title="Look"
			description="The orb you see in chats and calls."
			disabled={disabled}
		>
			<form.Subscribe selector={(s) => s.values.persona}>
				{(choice) => {
					const look = resolvePersona({ choice, agentId })
					const chosen =
						choice.color === 'auto'
							? `Automatic (${PERSONA_COLOR_LABELS[look.color]})`
							: PERSONA_COLOR_LABELS[look.color]
					return (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									className="group h-auto w-full justify-start whitespace-normal py-2 text-left"
								>
									<PersonaDot look={look} />
									<span className="min-w-0">Colour: {chosen}</span>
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
								<fieldset className="flex flex-wrap gap-1">
									<legend className="sr-only">Colour</legend>
									{(['auto', ...PERSONA_COLORS] as const).map((value) => (
										<label
											key={value}
											className={cn(
												'flex cursor-pointer items-center gap-2 rounded-full border border-transparent px-3 py-1.5 text-xs has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
												choice.color === value
													? 'border-border bg-muted font-medium'
													: 'hover:bg-muted/60',
											)}
										>
											<input
												type="radio"
												className="sr-only"
												name="persona-colour"
												value={value}
												checked={choice.color === value}
												onChange={() => form.setFieldValue('persona', { color: value })}
											/>
											<PersonaDot look={{ color: value === 'auto' ? automatic : value }} />
											{value === 'auto'
												? `Automatic (${PERSONA_COLOR_LABELS[automatic]})`
												: PERSONA_COLOR_LABELS[value]}
										</label>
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
