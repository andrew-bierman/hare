// How the agent settings are grouped: the tabs, the collapsible groups that hold the less used fields, and
// where a field that fails validation lives, so a failed save can open it.
import { type AgentDefinition, parseDefinition } from '@hare/definition'
import { DEFAULT_FALLBACK_MODEL_ID } from '@hare/kit/browser'
import { ChevronDownIcon } from 'lucide-react'
import { flushSync } from 'react-dom'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'

/** The settings tabs in display order, each with the definition fields it edits. */
export const SETTINGS_TABS = [
	{
		id: 'general',
		label: 'General',
		fields: [
			'name',
			'description',
			'instructions',
			'model',
			'limits',
			'timezone',
			'loop',
			'session',
			'responseSchema',
			'tracing',
		],
	},
	{
		id: 'capabilities',
		label: 'Capabilities',
		fields: ['tools', 'mcp', 'subAgents', 'memory', 'blocks'],
	},
	{ id: 'voice', label: 'Voice', fields: ['voice'] },
	{ id: 'automations', label: 'Automations', fields: ['schedules', 'workflows'] },
] as const

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id']

/** The groups closed by default, each with the definition fields inside it. */
export const ADVANCED_GROUPS = {
	model: {
		title: 'Advanced model settings',
		summary: 'Fallback model, timeout, caching, sampling and provider options.',
		fields: [
			'model.fallbackId',
			'model.requestTimeoutMs',
			'model.sessionAffinity',
			'model.sampling.temperature',
			'model.sampling.topP',
			'model.sampling.maxOutputTokens',
			'model.sampling.presencePenalty',
			'model.sampling.frequencyPenalty',
			'model.sampling.seed',
			'model.sampling.stopSequences',
			'model.providerOptions',
		],
	},
	spending: {
		title: 'Advanced spending settings',
		summary: 'What scheduled and webhook turns do at the cap.',
		fields: ['limits.capMode', 'limits.eventHardCeilingUsd'],
	},
	conversation: {
		title: 'Conversation',
		summary: 'Messages sent during a reply, reasoning, step limit and stall timeout.',
		fields: [
			'loop.messageConcurrency',
			'loop.sendReasoning',
			'loop.maxSteps',
			'loop.stallTimeoutMs',
		],
	},
	compaction: {
		title: 'Compaction',
		summary: 'How long threads are shortened to fit the model.',
		fields: [
			'session.compaction.enabled',
			'session.compactAfterTokens',
			'session.keepRecentTokens',
			'session.overflowGuardTokens',
			'session.mediaEviction',
		],
	},
	structuredOutput: {
		title: 'Structured output',
		summary: 'A JSON Schema for answers outside chat and voice.',
		fields: ['responseSchema'],
	},
	tracing: {
		title: 'Tracing (OTLP)',
		summary: 'Send spans for turns and tool calls to your own collector.',
		fields: ['tracing.enabled', 'tracing.endpoint', 'tracing.content'],
	},
	tools: {
		title: 'Advanced tool settings',
		summary: 'How much of a tool result the model reads.',
		fields: ['tools.maxResultChars'],
	},
	mcp: {
		title: 'Advanced MCP settings',
		summary: 'How long a turn waits for servers to connect.',
		fields: ['mcp.connectTimeoutMs'],
	},
	subAgents: {
		title: 'Advanced sub-agent settings',
		summary: 'Time limits and how many run at once.',
		fields: ['subAgents.maxBudgetMs', 'subAgents.noProgressBudgetMs', 'subAgents.maxConcurrent'],
	},
	memory: {
		title: 'Advanced memory settings',
		summary: 'How much the agent keeps about each member.',
		fields: ['memory.maxTokens'],
	},
	voice: {
		title: 'Advanced voice settings',
		summary: 'Spoken text cleanup and noise filtering.',
		fields: ['voice.plainSpeech', 'voice.minTranscriptChars'],
	},
	schedules: {
		title: 'Advanced schedule settings',
		summary: 'How many tasks are allowed and how often they may run.',
		fields: ['schedules.maxPerAgent', 'schedules.minIntervalMinutes'],
	},
} as const satisfies Record<string, { title: string; summary: string; fields: readonly string[] }>

export type AdvancedGroupId = keyof typeof ADVANCED_GROUPS

const GROUP_IDS = Object.keys(ADVANCED_GROUPS) as AdvancedGroupId[]

/** Whether `name` is `field` or something inside it, e.g. `blocks[0].label` in `blocks`. */
function within(options: { field: string; name: string }) {
	const { field, name } = options
	return name === field || name.startsWith(`${field}.`) || name.startsWith(`${field}[`)
}

const groupHolds = (options: { group: AdvancedGroupId; name: string }) =>
	ADVANCED_GROUPS[options.group].fields.some((field) => within({ field, name: options.name }))

const readPath = (options: { value: unknown; path: string }) =>
	options.path
		.split('.')
		.reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], options.value)

/** Every schema default. The three required fields are placeholders; no advanced group holds them. */
const DEFAULTS = parseDefinition({
	name: 'default',
	model: { id: DEFAULT_FALLBACK_MODEL_ID },
	instructions: '',
})

/** How many of a group's settings differ from their defaults. */
export function customizedCount(options: { definition: AgentDefinition; group: AdvancedGroupId }) {
	const { definition, group } = options
	return ADVANCED_GROUPS[group].fields.filter(
		(path) =>
			JSON.stringify(readPath({ value: definition, path })) !==
			JSON.stringify(readPath({ value: DEFAULTS, path })),
	).length
}

/** Form field names that currently fail validation, whether or not their control is on screen. */
export function problemNames(fieldMeta: Record<string, { isValid: boolean } | undefined>) {
	return Object.keys(fieldMeta).filter((name) => fieldMeta[name]?.isValid === false)
}

/** The first message at or inside `name`, for a list row whose own fields show no message. */
export function problemMessage(options: {
	fieldMeta: Record<string, { errors: unknown[] } | undefined>
	name: string
}): string | null {
	const { fieldMeta, name: field } = options
	for (const [name, meta] of Object.entries(fieldMeta)) {
		const message = within({ field, name }) ? meta?.errors[0] : undefined
		if (typeof message === 'string') return message
	}
	return null
}

export const groupHasProblem = (options: { group: AdvancedGroupId; problems: readonly string[] }) =>
	options.problems.some((name) => groupHolds({ group: options.group, name }))

/** The tab to show and the groups to open for a failed save: the current tab if it has a problem. */
export function locateProblems(options: {
	problems: readonly string[]
	currentTab: SettingsTabId
}): { tab: SettingsTabId; groups: AdvancedGroupId[] } {
	const { problems, currentTab } = options
	const inTab = (tab: (typeof SETTINGS_TABS)[number]) =>
		problems.filter((name) => tab.fields.some((field) => within({ field, name })))
	const broken = SETTINGS_TABS.filter((tab) => inTab(tab).length > 0)
	const tab = broken.find(({ id }) => id === currentTab) ?? broken[0]
	if (!tab) return { tab: currentTab, groups: [] }
	const names = inTab(tab)
	return {
		tab: tab.id,
		groups: GROUP_IDS.filter((group) => groupHasProblem({ group, problems: names })),
	}
}

/**
 * Applies `reveal` (tab and group state) and moves focus to the first control marked `data-problem`, or to
 * the first error message when the problem has no control of its own, such as a list that is too long.
 */
export function revealAndFocusProblem(options: { form: HTMLElement | null; reveal: () => void }) {
	flushSync(options.reveal)
	const target =
		options.form?.querySelector<HTMLElement>('[data-problem]') ??
		options.form?.querySelector<HTMLElement>('[data-slot="field-error"]')
	if (!target) return
	if (!target.hasAttribute('data-problem')) target.tabIndex = -1
	target.focus({ preventScroll: true })
	target.scrollIntoView({ block: 'center' })
}

/** One settings section: a legend, a one-line description and evenly spaced fields. */
export function SettingsSection({
	title,
	description,
	disabled,
	footer,
	children,
}: {
	title: string
	description: string
	disabled?: boolean
	/** Shown below the fieldset and never disabled by it, so read-only members can still open groups. */
	footer?: React.ReactNode
	children?: React.ReactNode
}) {
	return (
		<div className="flex flex-col gap-5">
			<FieldSet disabled={disabled}>
				<FieldLegend>{title}</FieldLegend>
				<FieldDescription>{description}</FieldDescription>
				{children && <FieldGroup>{children}</FieldGroup>}
			</FieldSet>
			{footer}
		</div>
	)
}

/**
 * A collapsible group of less used settings. Its fields stay mounted while closed, so a half-typed value
 * survives closing it, and the closed header says when something inside was changed or needs fixing.
 */
export function AdvancedGroup({
	group,
	open,
	onOpenChange,
	customized,
	hasProblem,
	disabled,
	children,
}: {
	group: AdvancedGroupId
	open: boolean
	onOpenChange: (open: boolean) => void
	customized: number
	hasProblem: boolean
	disabled: boolean
	children: React.ReactNode
}) {
	const { title, summary } = ADVANCED_GROUPS[group]
	return (
		<Collapsible
			open={open}
			onOpenChange={onOpenChange}
			className="rounded-lg border"
			data-advanced-group={group}
		>
			<CollapsibleTrigger className="group/trigger flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50">
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="font-medium text-sm">{title}</span>
					<span className="text-muted-foreground text-sm">{summary}</span>
				</span>
				{hasProblem ? (
					<Badge variant="destructive">Needs fixing</Badge>
				) : (
					customized > 0 && <Badge variant="secondary">{customized} customized</Badge>
				)}
				<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent forceMount className="border-t p-3 data-[state=closed]:hidden sm:p-4">
				<FieldSet disabled={disabled} aria-label={title}>
					<FieldGroup>{children}</FieldGroup>
				</FieldSet>
			</CollapsibleContent>
		</Collapsible>
	)
}
