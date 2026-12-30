// Agents this one may hand work to, fleet delegation health summary, and background run limits.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { ExternalLinkIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { SettingsSection } from '@/components/settings-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldError } from '@/components/ui/field'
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
	type DelegatedAgentInfo,
	MAX_SUB_AGENTS,
	summarizeDelegationFleet,
} from '@/lib/multi-agent-ux'
import { problemMessage } from '@/lib/settings-groups'
import { cn } from '@/lib/utils'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'
import { SubAgentDelegationSummary, SubAgentMilestonesFields } from './sub-agent-cards'

export { SubAgentDelegationSummary }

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
											label="Max sub-agent runs per turn"
											hint="How many sub-agent runs one turn may start, 1–200. 0 means no limit."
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
	const orgAgentsQuery = useQuery(agentsQuery(session.session.activeOrganizationId ?? ''))
	const [selectedId, setSelectedId] = useState('')
	const allOrgAgents = useMemo(
		() => orgAgentsQuery.data?.agents ?? [],
		[orgAgentsQuery.data?.agents],
	)
	const agentsList = useMemo(
		() => allOrgAgents.filter((a) => a.id !== currentAgentId && a.status === 'active'),
		[allOrgAgents, currentAgentId],
	)
	const agentsById = useMemo(
		() => new Map<string, DelegatedAgentInfo>(allOrgAgents.map((a) => [a.id, a])),
		[allOrgAgents],
	)
	const entries = value.agents
	const taken = useMemo(() => new Set(entries.map((e) => e.agentId)), [entries])
	const available = useMemo(() => agentsList.filter((a) => !taken.has(a.id)), [agentsList, taken])
	const summary = useMemo(
		() =>
			summarizeDelegationFleet({
				entries,
				agentsById,
				agentsLoaded: Boolean(orgAgentsQuery.data),
			}),
		[entries, agentsById, orgAgentsQuery.data],
	)
	const add = () => {
		if (!selectedId || taken.has(selectedId) || entries.length >= MAX_SUB_AGENTS) return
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
				<SubAgentDelegationSummary
					summary={summary}
					maxConcurrent={value.maxConcurrent}
					maxBudgetMs={value.maxBudgetMs}
				/>
				{entries.length > 0 && (
					<ItemGroup className="gap-2.5">
						{entries.map((entry, idx) => {
							const target = agentsById.get(entry.agentId)
							const displayName = target?.name ?? entry.agentId
							const isPaused = Boolean(target && target.status !== 'active')
							const isMissing = Boolean(orgAgentsQuery.data && !target)
							return (
								<Item key={entry.agentId} variant="outline" size="sm">
									<ItemContent className="min-w-0">
										<ItemTitle className="flex flex-wrap items-center gap-1.5">
											<span
												className={cn(
													'size-2 shrink-0 rounded-full',
													isMissing
														? 'bg-destructive'
														: isPaused
															? 'bg-amber-500'
															: 'bg-emerald-500',
												)}
												aria-hidden="true"
											/>
											<span>{displayName}</span>
											{isPaused && (
												<Badge
													variant="outline"
													className="border-amber-500/50 text-[10px] text-amber-700 dark:text-amber-300"
												>
													Paused
												</Badge>
											)}
											{isMissing && (
												<Badge variant="destructive" className="text-[10px]">
													Unavailable
												</Badge>
											)}
											{target?.modelId && (
												<Badge
													variant="outline"
													className="max-w-48 truncate font-mono text-[10px]"
												>
													{target.modelId}
												</Badge>
											)}
										</ItemTitle>
										<ItemDescription>
											{isPaused
												? 'This sub-agent is paused and cannot accept delegated work until resumed.'
												: isMissing
													? 'This agent is no longer available in this organization.'
													: entry.mode === 'background'
														? 'Runs detached in the background and posts back when done.'
														: 'Returns its answer inside the current turn.'}
										</ItemDescription>
									</ItemContent>
									<ItemActions>
										{target && (
											<Button
												asChild
												variant="ghost"
												size="icon-sm"
												aria-label={`Open chat with ${displayName}`}
												title={`Open chat with ${displayName}`}
											>
												<Link to="/chat/$agentId" params={{ agentId: entry.agentId }}>
													<ExternalLinkIcon className="size-3.5" />
												</Link>
											</Button>
										)}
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
												aria-label={`Mode for ${displayName}`}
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
											aria-label={`Remove ${displayName}`}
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
										name={displayName}
										disabled={disabled}
										onChange={(next) => {
											const nextEntries = [...entries]
											nextEntries[idx] = next
											onChange({ ...value, agents: nextEntries })
										}}
									/>
								</Item>
							)
						})}
					</ItemGroup>
				)}
				{entries.length < MAX_SUB_AGENTS && (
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
