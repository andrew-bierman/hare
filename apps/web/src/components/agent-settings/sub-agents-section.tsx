// Agents this one may hand work to, and the limits on background runs.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { problemMessage } from '@/lib/settings-groups'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from '@/components/ui/item'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { agentsQuery } from '@/lib/agent-queries'
import {
	MILESTONE_MODE_OPTIONS,
	milestoneMode,
	type MilestoneMode,
	milestoneNamesText,
	setMilestoneMode,
	setMilestoneNames,
	type SubAgentEntry,
} from '@/lib/sub-agent-milestones'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function SubAgentsSettings({
	form,
	disabled,
	agent,
	discards,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	agent: Settings['agent']
	discards: number
	advancedGroup: RenderAdvancedGroup
}) {
	return (
		<form.Subscribe
			selector={(s) => ({
				subAgents: s.values.subAgents,
				problem: problemMessage({ fieldMeta: s.fieldMeta, name: 'subAgents.agents' }),
			})}
		>
			{({ subAgents, problem }) => (
				<SubAgentsSection
					key={discards}
					currentAgentId={agent.id}
					disabled={disabled}
					value={subAgents}
					problem={problem}
					onChange={(next) => form.setFieldValue('subAgents', next)}
					footer={advancedGroup({
						group: 'subAgents',
						children: (
							<>
								<form.AppField name="subAgents.maxBudgetMs">
									{(f) => (
										<f.NumberField
											label="Background time limit (minutes)"
											hint="A background run is stopped after this long, 1–1,440."
											scale={60_000}
											min={60_000}
											max={86_400_000}
											step={60_000}
										/>
									)}
								</form.AppField>
								<form.AppField name="subAgents.noProgressBudgetMs">
									{(f) => (
										<f.NumberField
											label="Background no-progress limit (minutes)"
											hint="A background run that reports nothing for this long is stopped, 1–1,440. 0 turns it off."
											scale={60_000}
											min={0}
											max={86_400_000}
											step={60_000}
										/>
									)}
								</form.AppField>
								<form.AppField name="subAgents.maxConcurrent">
									{(f) => (
										<f.NumberField
											label="Max concurrent sub-agent runs"
											hint="1–20 at a time."
											min={1}
											max={20}
											step={1}
										/>
									)}
								</form.AppField>
								<form.AppField name="subAgents.threadMaxSpawns">
									{(f) => (
										<f.NumberField
											label="Max spawns per thread"
											hint="Maximum total sub-agent spawns allowed per thread (0 disables; 1–200)."
											min={0}
											max={200}
											step={1}
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				/>
			)}
		</form.Subscribe>
	)
}

const SUB_AGENT_MODES = [
	{ value: 'wait', label: 'Wait (in turn)' },
	{ value: 'background', label: 'Background (detached)' },
] as const

/** Per-entry controls for detached milestone progress reports. */
function SubAgentMilestonesFields({
	entry,
	name,
	disabled,
	onChange,
}: {
	entry: SubAgentEntry
	name: string
	disabled: boolean
	onChange: (next: SubAgentEntry) => void
}) {
	const namesId = useId()
	const modeId = useId()
	const hintId = useId()
	// Keep the raw text while typing so separators and trailing spaces are not swallowed by parsing.
	const [namesDraft, setNamesDraft] = useState(() => milestoneNamesText(entry))
	return (
		<div className="basis-full border-t pt-2.5">
			<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_15rem]">
				<Field>
					<FieldLabel htmlFor={namesId}>Milestone names for {name}</FieldLabel>
					<Input
						id={namesId}
						value={namesDraft}
						placeholder="e.g. research, draft, done"
						disabled={disabled}
						aria-describedby={hintId}
						onChange={(e) => {
							setNamesDraft(e.target.value)
							onChange(setMilestoneNames(entry, e.target.value))
						}}
					/>
					<FieldDescription id={hintId}>
						Comma or newline separated, up to 20. Leave empty to turn milestones off; used by
						background runs.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={modeId}>Milestone mode for {name}</FieldLabel>
					<Select
						value={milestoneMode(entry)}
						onValueChange={(mode) => onChange(setMilestoneMode(entry, mode as MilestoneMode))}
						disabled={disabled}
					>
						<SelectTrigger id={modeId} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{MILESTONE_MODE_OPTIONS.map((m) => (
								<SelectItem key={m.value} value={m.value}>
									{m.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>
						Narrate as a status line or react as a new turn when a milestone is reported.
					</FieldDescription>
				</Field>
			</div>
		</div>
	)
}

/**
 * Sub-agents settings: pick other org agents to delegate to (up to 5) and choose Wait or Background mode.
 */
function SubAgentsSection({
	currentAgentId,
	disabled,
	value,
	problem,
	footer,
	onChange,
}: {
	currentAgentId: string
	disabled: boolean
	value: AgentDefinition['subAgents']
	/** Why the list of agents cannot be saved, e.g. too many milestone names. */
	problem: string | null
	footer: ReactNode
	onChange: (next: AgentDefinition['subAgents']) => void
}) {
	const { session } = useRouteContext({ from: '/_app' })
	const { data: orgAgents } = useQuery(agentsQuery(session.session.activeOrganizationId ?? ''))
	const [selectedId, setSelectedId] = useState('')
	const agentsList = (orgAgents?.agents ?? []).filter(
		(a) => a.id !== currentAgentId && a.status === 'active',
	)
	const nameById = new Map((orgAgents?.agents ?? []).map((a) => [a.id, a.name]))
	const entries = value.agents
	const taken = new Set(entries.map((e) => e.agentId))
	const available = agentsList.filter((a) => !taken.has(a.id))
	const add = () => {
		if (!selectedId || taken.has(selectedId) || entries.length >= 5) return
		onChange({ ...value, agents: [...entries, { agentId: selectedId, mode: 'wait' as const }] })
		setSelectedId('')
	}

	return (
		<SettingsSection
			title="Sub-agents"
			description="Other agents this one can hand tasks to. Each runs its own settings and is gated and billed under both agents."
			disabled={disabled}
			footer={footer}
		>
			<div className="flex flex-col gap-3">
				{entries.length > 0 && (
					<ItemGroup>
						{entries.map((entry, idx) => (
							<Item key={entry.agentId} variant="outline" size="sm">
								<ItemContent>
									<ItemTitle>{nameById.get(entry.agentId) ?? entry.agentId}</ItemTitle>
									<ItemDescription>
										{entry.mode === 'background'
											? 'Runs detached in the background and posts back when done.'
											: 'Returns its answer inside the current turn.'}
									</ItemDescription>
								</ItemContent>
								<ItemActions>
									<Select
										value={entry.mode}
										onValueChange={(mode) => {
											const next = [...entries]
											next[idx] = {
												...entry,
												mode: mode as 'wait' | 'background',
											}
											onChange({ ...value, agents: next })
										}}
										disabled={disabled}
									>
										<SelectTrigger
											className="w-full sm:w-44"
											aria-label={`Mode for ${nameById.get(entry.agentId) ?? entry.agentId}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{SUB_AGENT_MODES.map((m) => (
												<SelectItem key={m.value} value={m.value}>
													{m.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										disabled={disabled}
										aria-label={`Remove ${nameById.get(entry.agentId) ?? entry.agentId}`}
										onClick={() =>
											onChange({
												...value,
												agents: entries.filter((e) => e.agentId !== entry.agentId),
											})
										}
									>
										<Trash2Icon />
									</Button>
								</ItemActions>
								<SubAgentMilestonesFields
									entry={entry}
									name={nameById.get(entry.agentId) ?? entry.agentId}
									disabled={disabled}
									onChange={(next) => {
										const nextEntries = [...entries]
										nextEntries[idx] = next
										onChange({ ...value, agents: nextEntries })
									}}
								/>
							</Item>
						))}
					</ItemGroup>
				)}
				{entries.length < 5 && (
					<Field orientation="horizontal" className="flex-wrap">
						<Select
							value={selectedId}
							onValueChange={setSelectedId}
							disabled={disabled || available.length === 0}
						>
							<SelectTrigger
								className="min-w-0 flex-1 sm:w-64 sm:flex-none"
								aria-label="Agent to add"
							>
								<SelectValue
									placeholder={
										available.length === 0 ? 'No other active agents' : 'Select an agent to add'
									}
								/>
							</SelectTrigger>
							<SelectContent>
								{available.map((a) => (
									<SelectItem key={a.id} value={a.id}>
										{a.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							type="button"
							variant="outline"
							disabled={disabled || !selectedId}
							onClick={add}
						>
							<PlusIcon />
							Add sub-agent
						</Button>
					</Field>
				)}
			</div>
			{problem && <FieldError>{problem}</FieldError>}
		</SettingsSection>
	)
}
