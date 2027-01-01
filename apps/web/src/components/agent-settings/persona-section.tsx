// The agent's look, folded away: the avatar and colour in use show on the closed row. Opening it gives a
// preview in every state, the avatar, the colours and, for a mascot, every option the library has. Automatic is a choice like any other and names what
// it resolves to.
import {
	PERSONA_COLOR_LABELS,
	PERSONA_COLOR_HEX,
	PERSONA_COLORS,
	PERSONA_DEPTH,
	PERSONA_EXPRESSION_LABELS,
	PERSONA_EXPRESSIONS,
	PERSONA_EYE_COLOR_LABELS,
	PERSONA_FINISH_LABELS,
	PERSONA_FINISHES,
	PERSONA_MASCOT_COLOR_LABELS,
	PERSONA_MASCOT_LABELS,
	PERSONA_MASCOTS,
	PERSONA_MOOD_LABELS,
	PERSONA_MOODS,
	PERSONA_STYLE_LABELS,
	PERSONA_STYLES,
	resolvePersona,
} from '@hare/definition'
import { ChevronRightIcon, PlusIcon } from 'lucide-react'
import { memo, type ReactNode, useState } from 'react'
import { AgentPersona, PersonaDot } from '@/components/persona/agent-persona'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { PERSONA_STATE_LABELS, type PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import { SearchPicker } from './search-picker'
import type { SettingsForm } from './settings-form'

// The states an agent is in, then every expression the mascot library has.
const AGENT_STATES = Object.entries(PERSONA_STATE_LABELS) as [PersonaState, string][]
const EXPRESSIONS = PERSONA_EXPRESSIONS.map(
	(value) => [value, PERSONA_EXPRESSION_LABELS[value]] as const,
)

/** Named colours as dots, and any other colour from the system's picker. The legend names the choice. */
function Swatches({
	legend,
	name,
	value,
	labels,
	dot,
	onSelect,
}: {
	legend: string
	name: string
	value: string
	labels: Record<string, string>
	/** The colour a named choice shows. */
	dot: (value: string) => string
	onSelect: (value: string) => void
}) {
	const custom = !(value in labels)
	const ring = 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
	return (
		<fieldset className="flex flex-wrap items-center gap-2.5">
			<legend className="mb-2 text-muted-foreground text-xs">
				{legend}: {labels[value] ?? value}
			</legend>
			{Object.entries(labels).map(([option, label]) => (
				<label
					key={option}
					title={label}
					className="cursor-pointer rounded-full has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
				>
					<input
						type="radio"
						className="sr-only"
						name={name}
						value={option}
						checked={value === option}
						onChange={() => onSelect(option)}
					/>
					<span
						aria-hidden="true"
						className={cn(
							'block size-6 rounded-full border border-border',
							value === option && ring,
						)}
						style={{ background: dot(option) }}
					/>
					<span className="sr-only">{label}</span>
				</label>
			))}
			<label
				title="Custom colour"
				className={cn(
					'relative grid size-6 cursor-pointer place-items-center rounded-full border border-muted-foreground border-dashed text-muted-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
					custom && ring,
				)}
				style={custom ? { background: value } : undefined}
			>
				{!custom && <PlusIcon className="size-3.5" />}
				<input
					type="color"
					aria-label={`Custom ${legend.toLowerCase()}`}
					className="absolute inset-0 cursor-pointer opacity-0"
					value={custom ? value : '#8b5cf6'}
					onChange={(event) => onSelect(event.target.value)}
				/>
			</label>
		</fieldset>
	)
}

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
	// What the preview shows: one of the agent's states, or any expression.
	const [preview, setPreview] = useState('state:idle')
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
					const set = (change: Partial<typeof choice>) =>
						form.setFieldValue('persona', { ...choice, ...change })
					const mascot = choice.style === 'mascot'
					const [kind, name] = preview.split(':')
					const state = mascot && kind === 'expression' ? 'idle' : (name as PersonaState)
					const shown =
						mascot && kind === 'expression'
							? { ...look, expression: name as typeof look.expression }
							: look
					const agentColour =
						choice.color === 'auto'
							? `Automatic (${PERSONA_COLOR_LABELS[look.color]})`
							: PERSONA_COLOR_LABELS[look.color]
					const chosen =
						choice.style !== 'mascot' || choice.mascotColor === 'persona'
							? agentColour
							: ((PERSONA_MASCOT_COLOR_LABELS as Record<string, string>)[choice.mascotColor] ??
								choice.mascotColor)
					const avatar =
						look.style === 'mascot'
							? `${PERSONA_MASCOT_LABELS[look.mascot!]} mascot, ${PERSONA_FINISH_LABELS[look.finish!].toLowerCase()}`
							: PERSONA_STYLE_LABELS.orb
					return (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									className="group h-auto w-full justify-start whitespace-normal py-2 text-left"
								>
									{look.style === 'mascot' ? (
										<AgentPersona look={look} className="size-6" />
									) : (
										<PersonaDot look={look} />
									)}
									<span className="min-w-0">
										{avatar}. Colour: {chosen}
									</span>
									<ChevronRightIcon className="ml-auto group-data-[state=open]:rotate-90" />
								</Button>
							</CollapsibleTrigger>
							<CollapsibleContent className="flex flex-col gap-4 pt-4">
								<div className="flex flex-col items-center gap-4 rounded-xl bg-muted/50 px-4 py-8">
									<AgentPersona
										look={shown}
										state={state}
										label="Preview"
										animated
										className="size-40"
									/>
									<SearchPicker
										label="Preview a state"
										value={preview}
										onChange={setPreview}
										options={[
											...AGENT_STATES.map(([value, label]) => [`state:${value}`, label] as const),
											...(mascot
												? EXPRESSIONS.map(
														([value, label]) =>
															[`expression:${value}`, `Expression: ${label}`] as const,
													)
												: []),
										]}
									/>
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
								{mascot && (
									<>
										<div className="flex flex-wrap items-center gap-2">
											<span className="text-muted-foreground text-xs">Mascot</span>
											<SearchPicker
												label="Mascot"
												value={choice.mascot}
												onChange={(value) => set({ mascot: value as typeof choice.mascot })}
												options={[
													['auto', `Automatic (${PERSONA_MASCOT_LABELS[automatic.mascot!]})`],
													...PERSONA_MASCOTS.map(
														(value) => [value, PERSONA_MASCOT_LABELS[value]] as const,
													),
												]}
											/>
										</div>
										<fieldset className="grid grid-cols-4 justify-items-start gap-1 sm:flex sm:flex-wrap">
											<legend className="mb-1 text-muted-foreground text-xs">Finish</legend>
											{PERSONA_FINISHES.map((value) => (
												<Choice
													key={value}
													name="persona-finish"
													value={value}
													checked={choice.finish === value}
													onSelect={() => set({ finish: value })}
												>
													{PERSONA_FINISH_LABELS[value]}
												</Choice>
											))}
										</fieldset>
										<Swatches
											legend="Mascot colour"
											name="persona-mascot-colour"
											value={choice.mascotColor}
											labels={PERSONA_MASCOT_COLOR_LABELS}
											dot={(value) =>
												value === 'persona'
													? PERSONA_COLOR_HEX[look.color]
													: value === 'own'
														? 'conic-gradient(#f43f5e, #f59e0b, #22c55e, #6366f1, #f43f5e)'
														: value
											}
											onSelect={(mascotColor) => set({ mascotColor })}
										/>
										<Collapsible className="flex flex-col gap-4">
											<CollapsibleTrigger asChild>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													className="group self-start"
												>
													More
													<ChevronRightIcon className="group-data-[state=open]:rotate-90" />
												</Button>
											</CollapsibleTrigger>
											<CollapsibleContent className="flex flex-col gap-4">
												<div className="flex flex-wrap items-center gap-2">
													<span className="text-muted-foreground text-xs">Resting expression</span>
													<SearchPicker
														label="Resting expression"
														value={choice.expression}
														onChange={(value) =>
															set({ expression: value as typeof choice.expression })
														}
														options={EXPRESSIONS}
													/>
												</div>
												<Swatches
													legend="Eye colour"
													name="persona-eye-colour"
													value={choice.eyeColor}
													labels={PERSONA_EYE_COLOR_LABELS}
													dot={(value) => (value === 'default' ? '#151515' : value)}
													onSelect={(eyeColor) => set({ eyeColor })}
												/>
												<fieldset className="flex flex-wrap gap-1">
													<legend className="mb-1 text-muted-foreground text-xs">Mood</legend>
													{PERSONA_MOODS.map((value) => (
														<Choice
															key={value}
															name="persona-mood"
															value={value}
															checked={choice.mood === value}
															onSelect={() => set({ mood: value })}
														>
															{PERSONA_MOOD_LABELS[value]}
														</Choice>
													))}
												</fieldset>
												<label className="flex items-center gap-3 text-xs">
													<span className="text-muted-foreground">Depth</span>
													<input
														type="range"
														className="accent-primary"
														min={PERSONA_DEPTH.min}
														max={PERSONA_DEPTH.max}
														value={choice.depth}
														onChange={(event) => set({ depth: Number(event.target.value) })}
													/>
													{choice.depth}
												</label>
												<label className="flex items-center gap-3 text-xs">
													<Switch
														checked={choice.followPointer}
														onCheckedChange={(followPointer) => set({ followPointer })}
													/>
													Turn towards the pointer
												</label>
											</CollapsibleContent>
										</Collapsible>
									</>
								)}
								{!mascot && (
									<fieldset className="flex flex-wrap gap-1">
										<legend className="mb-1 text-muted-foreground text-xs">Colour</legend>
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
								)}
							</CollapsibleContent>
						</Collapsible>
					)
				}}
			</form.Subscribe>
		</SettingsSection>
	)
})
