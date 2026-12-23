// Pure helpers for the Sub-agents settings form: milestone names are edited as a comma/newline
// separated list, then stored as the definition's string array plus narrate/react mode.
import type { AgentDefinition } from '@hare/definition'

export type SubAgentEntry = AgentDefinition['subAgents']['agents'][number]
export type MilestoneMode = NonNullable<SubAgentEntry['milestones']>['mode']

export const MAX_MILESTONE_NAMES = 20

export const MILESTONE_MODE_OPTIONS = [
	{ value: 'narrate', label: 'Narrate (status line)' },
	{ value: 'react', label: 'React (new turn)' },
] as const

/** Splits the text input into non-empty, trimmed milestone names. */
export function parseMilestoneNames(text: string): string[] {
	return text
		.split(/[,\n]+/)
		.map((name) => name.trim())
		.filter((name) => name.length > 0)
}

/** Renders milestone names into the editable text input value. */
export function formatMilestoneNames(names: readonly string[] | undefined): string {
	return names?.join(', ') ?? ''
}

/** The text input value for an entry. */
export function milestoneNamesText(entry: SubAgentEntry): string {
	return formatMilestoneNames(entry.milestones?.names)
}

/** The effective mode: the schema default is `narrate`. */
export function milestoneMode(entry: SubAgentEntry): MilestoneMode {
	return entry.milestones?.mode ?? 'narrate'
}

/** Updates an entry's milestone names from the form input while keeping its chosen mode. */
export function setMilestoneNames(entry: SubAgentEntry, text: string): SubAgentEntry {
	return {
		...entry,
		milestones: { names: parseMilestoneNames(text), mode: milestoneMode(entry) },
	}
}

/** Updates an entry's milestone mode, preserving names (empty names means milestones are off). */
export function setMilestoneMode(entry: SubAgentEntry, mode: MilestoneMode): SubAgentEntry {
	return {
		...entry,
		milestones: { names: entry.milestones?.names ?? [], mode },
	}
}
