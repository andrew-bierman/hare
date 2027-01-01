import type { CatalogModel } from './api-v1'
import { compactionSummary, effectiveCompaction } from './compaction'
import { subrequestBudgetSummary, type TurnSubrequestBudget } from './turn-budget'
import { effortLabel, summaryEffort } from './effort'
import { maskEndpointCredentials } from './mcp-url'
import {
	PERSONA_COLOR_LABELS,
	PERSONA_EXPRESSION_LABELS,
	PERSONA_EYE_COLOR_LABELS,
	PERSONA_FINISH_LABELS,
	PERSONA_MASCOT_COLOR_LABELS,
	PERSONA_MASCOT_LABELS,
	PERSONA_MOOD_LABELS,
	PERSONA_STYLE_LABELS,
} from './persona'
import {
	type NumericRecommendation,
	overflowWarningForField,
	recommendationForField,
	recommendModelSettings,
} from './recommendations'
import { effectivePromptCaching, effectiveSampling, promptCachingLabel } from './sampling'
import { SELF_SETTINGS_HINT, SELF_SETTINGS_LABEL } from './self-settings'
import {
	TOOL_APPROVAL_GROUPS,
	type AgentDefinition,
	type BrowserEngine,
	type BuiltinApprovalMode,
	type ToolApprovalGroup,
} from './schema'

/**
 * The settings screen's layout: which fields exist, in which tab and section, and what each one says.
 *
 * A field's hint and a section's footer are either fixed text or text computed from the saved definition when
 * the spec is built, so a field can state the value that is actually sent (the effective value) instead of the
 * value that was asked for (L1).
 */
export interface LayoutContext {
	definition: AgentDefinition
	catalog: { chat: CatalogModel[]; tts: CatalogModel[]; stt: CatalogModel[] }
	/** The reasoning effort each leg is sent, as `HareChat` computes it. */
	sent: { model: string; fallback: string }
	/** The organization's billing time zone: the spend day starts at midnight there. */
	orgTimezone: string
	/** Sibling agents in the same organization that this agent may delegate to. */
	availableSubAgents?: ReadonlyArray<{ id: string; name: string }>
	/** The deployment's per-turn subrequest budget; absent when `hare-agents` could not be asked. */
	subrequestBudget?: TurnSubrequestBudget | null
}

/** Fixed text, or text computed from the saved definition when the spec is built. */
export type LayoutText = string | null | ((context: LayoutContext) => string | null)

export type CatalogKind = 'chat' | 'tts' | 'stt' | 'live'

type FieldSource =
	| { kind: 'schema' }
	/** `inherit` adds the option of the agent's own model, stored as the string `inherit`. */
	| { kind: 'catalog'; catalog: CatalogKind; inherit?: true }
	| { kind: 'speaker'; catalog?: 'tts' | 'live' }
	| { kind: 'effort' }
	/** A read-only line: the value is not editable in this client, so it is stated, not bound. */
	| { kind: 'notice'; text: LayoutText }

export interface LayoutField {
	path: string
	label: string
	hint?: LayoutText
	source?: FieldSource
	scale?: number
	step?: number
	multiline?: boolean
	options?: Record<string, string>
	/** The options are colours; a client with a colour picker also takes any other. */
	customColor?: boolean
	/** Too many options to scroll: a client offers them in a list with a search field. */
	searchable?: boolean
	/** Shown only while the definition's value at `path` is, or is not, this. */
	showWhen?: { path: string; eq?: string; neq?: string }
	recommendation?: (context: LayoutContext) => NumericRecommendation | null
	warning?: LayoutText
}

export interface LayoutSection {
	title: string
	footer: LayoutText
	fields: LayoutField[]
}

export interface LayoutTab {
	id: 'model' | 'chat' | 'tools' | 'voice' | 'mcp'
	title: string
	sections: LayoutSection[]
}

const AUTOMATIC = 'Automatic: picked for this agent'

/** Labels for each built-in approval choice, keyed by the modes AgentDefinitionV1 accepts. */
const APPROVAL_OPTIONS: Record<BuiltinApprovalMode, string> = {
	off: 'Off: hidden from the model',
	ask: 'Ask: waits for approval before running',
	always: 'Always: runs without asking',
}

/** Labels for each browser engine, shared by the web form and the native settings spec. */
export const BROWSER_ENGINE_LABELS: Record<BrowserEngine, string> = {
	chromium: 'Chromium: keeps tabs and logins between runs',
	kitesurf: 'Kitesurf: lighter, starts empty every run',
}

export const BROWSER_ENGINE_HINT =
	'Some sites that need video, WebGL or a bot check only work in Chromium.'

const APPROVAL_LABELS: Record<ToolApprovalGroup, string> = {
	webSearch: 'Web search approval',
	webFetch: 'Web fetch approval',
	reminders: 'Reminders approval',
	historySearch: 'History search approval',
	workspace: 'Workspace approval',
	codeExecution: 'Code execution approval',
	browser: 'Browser approval',
}

const APPROVAL_FIELDS: LayoutField[] = TOOL_APPROVAL_GROUPS.map((group) => ({
	path: `tools.approval.${group}`,
	label: APPROVAL_LABELS[group],
	options: APPROVAL_OPTIONS,
}))

/** The context window the catalog lists for a model, or null when it lists none. */
function contextWindowOf(context: LayoutContext, modelId: string): number | null {
	return context.catalog.chat.find((m) => m.id === modelId)?.contextWindow ?? null
}

/** The primary chat model row from the catalog, if listed. */
export function primaryCatalogModel(context: LayoutContext): CatalogModel | undefined {
	return context.catalog.chat.find((m) => m.id === context.definition.model.id)
}

/** Model-dependent recommendation for a numeric field path in the layout, if applicable. */
export function modelFieldRecommendation(
	context: LayoutContext,
	path: string,
): NumericRecommendation | null {
	return recommendationForField(recommendModelSettings(primaryCatalogModel(context)), path)
}

/** Inline overflow warning for a numeric field path against the selected model, if exceeded. */
export function modelFieldWarning(
	context: LayoutContext,
	path: string,
	value: number | null | undefined,
): string | null {
	return overflowWarningForField({
		path,
		value,
		model: primaryCatalogModel(context),
	})
}

/**
 * The fallback model: the effort it is sent, and whether a fallback leg runs at all (it does not when the
 * fallback is the chat model). The chat model's own effort is shown on the reasoning-effort field.
 */
function fallbackHint(context: LayoutContext): string {
	const { definition, sent, catalog } = context
	const same = definition.model.fallbackId === definition.model.id
	const fallbackEfforts =
		catalog.chat.find((m) => m.id === definition.model.fallbackId)?.efforts ?? []
	const summary = summaryEffort({ id: definition.model.fallbackId, efforts: fallbackEfforts })
	return (
		'Answers when the chat model fails or times out, and writes compaction summaries.' +
		` Reasoning effort sent: ${effortLabel(sent.fallback)}.` +
		` Compaction summary effort: ${effortLabel(summary)}.` +
		(same
			? ' Same as the chat model, so no fallback leg runs.'
			: ' A chat model on your own key (BYOK) falls back only to a model that is also on your own key, never to Hare credits.')
	)
}

/** Session affinity: the prompt caching it actually buys, which depends on the model's provider. */
function sessionAffinityHint(context: LayoutContext): string {
	const { id, sessionAffinity } = context.definition.model
	const mode = effectivePromptCaching({ modelId: id, sessionAffinity })
	return (
		"Route a thread's turns to the same replica so its prompt prefix stays cached." +
		` Effective: ${promptCachingLabel(mode)}.`
	)
}

/** What each leg's sampling is sent as, when the provider dropped or clamped the requested value. */
function samplingNotes(context: LayoutContext): string[] {
	const { definition } = context
	const notes: string[] = []
	const seen = new Set<string>()
	for (const [role, modelId] of [
		['chat model', definition.model.id],
		['fallback model', definition.model.fallbackId],
	] as const) {
		if (seen.has(modelId)) continue
		seen.add(modelId)
		const { effective } = effectiveSampling({
			modelId,
			contextWindow: contextWindowOf(context, modelId),
			sampling: definition.model.sampling,
		})
		if (effective.clamped.length > 0) {
			notes.push(`${role} ${modelId}: ${effective.clamped.join(', ')}`)
		}
	}
	return notes
}

/** The sampling section's footer: what is sent per leg, and what each provider dropped or clamped. */
function samplingFooter(context: LayoutContext): string {
	const base =
		'Leave blank to use the provider default. Applied per leg (primary and fallback) with fallback clamping when the fallback model belongs to a different provider.'
	const notes = samplingNotes(context)
	return notes.length > 0 ? `${base} Effective now — ${notes.join('; ')}.` : base
}

/** The daily spend cap: what it covers, and when the day it counts over resets. */
function dailyCapHint(context: LayoutContext): string {
	return (
		"The most this agent may be charged in a day, as billed (markup included). The day starts at midnight in the organization's billing time zone " +
		`(${context.orgTimezone}). A turn stops after the step that reaches it; 0 stops every turn.`
	)
}

/**
 * The response schema: the structured output the agent answers with on non-chat turns. The native catalog has
 * no JSON editor yet, so this is stated rather than bound (an unmapped element would break the catalog).
 */
function responseSchemaNotice(context: LayoutContext): string {
	return context.definition.responseSchema
		? 'Response schema (JSON Schema) is set: non-chat turns answer with it. Edit it on the web.'
		: 'No response schema: non-chat turns answer with plain text. Edit it on the web.'
}

/**
 * The scheduled tasks section's footer: who manages the tasks, and the time zone a task without its own runs
 * in. The tasks themselves live in the agent instance, not the definition, so they are stated, not bound.
 */
function scheduledTasksFooter(context: LayoutContext): string {
	const { schedules, timezone } = context.definition
	return schedules.enabled
		? `Recurring prompts the organization owner adds on the web. A task with no time zone of its own runs in the agent's time zone (${timezone}). The limits are checked when a task is added or edited.`
		: 'Scheduled tasks are off: saved tasks stay but none run, and none can be added.'
}

/** The compaction section's footer: what Think actually runs for this definition (L1). */
function compactionFooter(context: LayoutContext): string {
	return compactionSummary(effectiveCompaction(context.definition.session))
}

/** The MCP connect timeout: the wait a turn actually applies, in milliseconds and seconds. */
function mcpConnectTimeoutHint(context: LayoutContext): string {
	const ms = context.definition.mcp.connectTimeoutMs
	const effective =
		ms === 0
			? '0 ms — turns start without waiting for MCP servers'
			: `${ms} ms (${ms / 1000} s) — turns wait up to ${ms / 1000} s for MCP servers to connect`
	return `How long a turn waits for configured MCP servers to connect before starting. 0–15 seconds; 0 means do not wait. Effective: ${effective}.`
}

/** Context blocks: how many custom blocks the model gets, and which of them it may update. */
function contextBlocksHint(context: LayoutContext): string {
	const blocks = context.definition.blocks
	const base =
		'Extra context blocks the model can read or update. Up to 4 blocks; labels are lowercase letters, digits and underscores, and cannot be role or memory. Changes apply from the next turn.'
	if (blocks.length === 0) return `${base} Effective: no custom context blocks.`
	const writable = blocks.filter((block) => block.writable).length
	const readOnly = blocks.length - writable
	return `${base} Effective: ${blocks.length} custom context block${blocks.length === 1 ? '' : 's'} (${writable} writable, ${readOnly} read-only).`
}

/** Voice key terms: what speech recognition actually receives for this definition. */
function voiceKeytermsHint(context: LayoutContext): string {
	const count = context.definition.voice.keyterms.length
	const effective =
		count === 0
			? 'no key terms — default speech recognition'
			: `${count} key term${count === 1 ? '' : 's'} sent to speech recognition`
	return `Names or jargon that bias speech-to-text recognition. Up to 100 terms, 1–50 characters each. Changes apply from the next call after saving. Effective: ${effective}.`
}

/** States whether copies are on, and names the agents offered as specialists so pickers can map IDs. */
function subAgentsFooter(context: LayoutContext): string {
	const { ephemeral } = context.definition.subAgents
	const base = ephemeral.enabled
		? 'This agent starts subagents, copies of itself, whenever a task calls for one. No other agent is needed; specialists are optional.'
		: 'Copies are off: this agent can only hand work to the specialists and inline workers listed here.'
	const siblings = context.availableSubAgents ?? []
	if (siblings.length === 0) return base
	const roster = siblings.map((agent) => `${agent.name} (${agent.id})`).join(', ')
	return `${base} Available agents: ${roster}.`
}

/** OTLP tracing section footer: states the effective tracing target and payload mode. */
function tracingFooter(context: LayoutContext): string {
	const { tracing } = context.definition
	const maskedEndpoint = tracing.endpoint ? maskEndpointCredentials(tracing.endpoint) : null
	const effective = !tracing.enabled
		? 'Off (disabled for this agent)'
		: maskedEndpoint
			? `On (${tracing.content ? 'full content' : 'metadata only'}) → ${maskedEndpoint}`
			: 'Platform OTLP binding if configured, otherwise Off (no endpoint set)'
	return `Sends OpenTelemetry GenAI spans for turns and tool calls. Effective: ${effective}.`
}

/**
 * The element types the settings spec may use: the one hare catalog every renderer shares (J1). A type
 * outside this list has no native control, so the spec must not emit it.
 */
export const NATIVE_ELEMENT_TYPES = [
	'Form',
	'Page',
	'Section',
	'Toggle',
	'Stepper',
	'Picker',
	'TextField',
	'ListEditor',
	'Notice',
] as const

/**
 * Ported from `apps/apple/HareKit/Sources/HareKit/SettingsLayout.swift`
 * (tabs model, chat, tools, voice, mcp; memory is omitted because it is not part of the definition).
 */
export const SETTINGS_LAYOUT: LayoutTab[] = [
	{
		id: 'model',
		title: 'Model',
		sections: [
			{
				title: 'Model',
				footer:
					'Workers AI and AI Gateway catalog models that call tools, priced from the live catalog, and models from Anthropic, OpenAI, Google and MiniMax that run on your own key. AI Gateway custom provider models (custom-<provider>/<model>) appear once the gateway account has a pricing rule for them; a model with no price is never offered. With a provider key (BYOK) saved for the organization, any model ID of that provider, or of your own gateway, can be entered as <provider>/<model>: it runs on your key, your provider bills its tokens and Hare does not. An organization can save any number of providers and gateways. Changes apply from the next turn.',
				fields: [
					{ path: 'model.id', label: 'Chat model', source: { kind: 'catalog', catalog: 'chat' } },
					{ path: 'model.reasoningEffort', label: 'Reasoning effort', source: { kind: 'effort' } },
					{
						path: 'model.fallbackId',
						label: 'Fallback model',
						hint: fallbackHint,
						source: { kind: 'catalog', catalog: 'chat' },
					},
					{
						path: 'model.requestTimeoutMs',
						label: 'Request timeout (seconds)',
						hint: 'A model call that has not answered within this time is abandoned; the fallback model answers when the call failed before it produced output.',
						scale: 1000,
						step: 5,
					},
					{
						path: 'model.sessionAffinity',
						label: 'Session affinity',
						hint: sessionAffinityHint,
					},
				],
			},
			{
				title: 'Sampling',
				footer: samplingFooter,
				fields: [
					{
						path: 'model.sampling.temperature',
						label: 'Temperature',
						hint: '0–1 for Anthropic, 0–2 for other providers.',
						step: 0.1,
					},
					{
						path: 'model.sampling.topP',
						label: 'Top P',
						hint: 'Nucleus sampling (0–1). Anthropic disallows setting both temperature and top P.',
						step: 0.05,
					},
					{
						path: 'model.sampling.maxOutputTokens',
						label: 'Max output tokens',
						hint: 'Maximum tokens per reply (capped by the selected model).',
						step: 64,
					},
					{
						path: 'model.sampling.presencePenalty',
						label: 'Presence penalty',
						hint: 'Penalizes repeated topics (-2 to 2). Ignored on Anthropic.',
						step: 0.1,
					},
					{
						path: 'model.sampling.frequencyPenalty',
						label: 'Frequency penalty',
						hint: 'Penalizes repeated tokens (-2 to 2). Ignored on Anthropic.',
						step: 0.1,
					},
					{
						path: 'model.sampling.seed',
						label: 'Seed',
						hint: 'Deterministic sampling seed (0–2,147,483,647). Ignored on Anthropic.',
					},
					{
						path: 'model.sampling.stopSequences',
						label: 'Stop sequences',
						hint: 'Strings that end the model reply when generated. Up to 4 entries, 1–64 characters each. Changes apply from the next turn.',
					},
				],
			},
			{
				title: 'Agent',
				footer: null,
				fields: [
					{ path: 'name', label: 'Name' },
					{ path: 'description', label: 'Description', multiline: true },
					{ path: 'persona.style', label: 'Avatar', options: PERSONA_STYLE_LABELS },
					{
						path: 'persona.mascot',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Mascot',
						options: { auto: AUTOMATIC, ...PERSONA_MASCOT_LABELS },
						searchable: true,
					},
					{
						path: 'persona.color',
						showWhen: { path: 'persona.style', neq: 'mascot' },
						label: 'Persona colour',
						options: { auto: AUTOMATIC, ...PERSONA_COLOR_LABELS },
					},
					{
						path: 'persona.finish',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Mascot finish',
						hint: 'All but Flat look 3D.',
						options: PERSONA_FINISH_LABELS,
					},
					{
						path: 'persona.mascotColor',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Mascot colour',
						options: PERSONA_MASCOT_COLOR_LABELS,
						customColor: true,
					},
					{
						path: 'persona.eyeColor',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Eye colour',
						options: PERSONA_EYE_COLOR_LABELS,
						customColor: true,
					},
					{
						path: 'persona.mood',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Mascot mood',
						options: PERSONA_MOOD_LABELS,
					},
					{
						path: 'persona.expression',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Resting expression',
						hint: 'What the mascot does while the agent is ready.',
						options: PERSONA_EXPRESSION_LABELS,
						searchable: true,
					},
					{
						path: 'persona.depth',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Mascot depth',
						hint: '0 is paper thin; 6 is natural.',
					},
					{
						path: 'persona.followPointer',
						showWhen: { path: 'persona.style', eq: 'mascot' },
						label: 'Eyes follow the pointer',
						hint: 'On the web.',
					},
					{
						path: 'limits.dailyCapUsd',
						label: 'Daily spend cap (USD)',
						hint: dailyCapHint,
						step: 0.5,
					},
					{
						path: 'limits.capMode',
						label: 'Cap mode',
						hint: 'Hard stops every turn at the daily cap. Soft events never blocks user turns and downgrades event/schedule turns to the fallback model until the event hard ceiling.',
						options: {
							hard: 'Hard: stop every turn at the daily cap',
							soft_events: 'Soft events: spare user turns; downgrade events until ceiling',
						},
					},
					{
						path: 'limits.eventHardCeilingUsd',
						label: 'Event hard ceiling (USD)',
						hint: 'Hard daily ceiling for event/schedule turns in soft events mode. Leave empty to use 2× the daily cap.',
						step: 0.5,
					},
					{
						path: 'timezone',
						label: 'Time zone',
						hint: "IANA name, e.g. America/New_York. Reminders and scheduled tasks use it; the daily spend cap follows the organization's billing time zone.",
					},
				],
			},
		],
	},
	{
		id: 'chat',
		title: 'Chat',
		sections: [
			{
				title: 'Instructions',
				footer: null,
				fields: [
					{
						path: 'instructions',
						label: 'Standing instructions',
						hint: 'Followed in every turn. Changes apply from the next message.',
						multiline: true,
					},
					{
						path: 'memory.enabled',
						label: 'Memory',
						hint: 'Keep durable facts about each member across conversations.',
					},
					{ path: 'memory.maxTokens', label: 'Memory size (tokens)', step: 100 },
					{
						path: 'blocks',
						label: 'Context blocks',
						hint: contextBlocksHint,
					},
				],
			},
			{
				title: 'Conversation',
				footer: ({ subrequestBudget }) =>
					subrequestBudget ? subrequestBudgetSummary(subrequestBudget) : null,
				fields: [
					{
						path: 'loop.messageConcurrency',
						label: 'Messages sent during a reply',
						options: {
							queue: 'Queue: answer each in turn',
							latest: 'Latest: answer only the newest',
							merge: 'Merge: answer them together',
							debounce: 'Debounce: wait for a pause, then answer',
						},
					},
					{
						path: 'loop.maxSteps',
						label: 'Steps per turn',
						hint: 'Model calls and tool rounds, 1–200.',
					},
					{
						path: 'loop.stallTimeoutMs',
						label: 'Stall timeout (seconds)',
						hint: 'A reply that goes silent for 10–1800 seconds is cut off and retried.',
						scale: 1000,
						step: 5,
					},
					{
						path: 'loop.sendReasoning',
						label: 'Send reasoning',
						hint: "Stream the model's thinking to the chat while it works.",
					},
				],
			},
			{
				title: 'Compaction',
				footer: compactionFooter,
				fields: [
					{
						path: 'session.compaction.enabled',
						label: 'Compaction',
						hint: 'Off keeps the whole history, so a long thread can overflow the model.',
					},
					{
						path: 'session.compactAfterTokens',
						label: 'Compact after (tokens)',
						hint: "Measured by Think's own token estimate for the thread.",
						step: 1000,
					},
					{
						path: 'session.keepRecentTokens',
						label: 'Keep recent (tokens)',
						hint: 'Left verbatim after a compaction; fewer than the trigger.',
						step: 1000,
					},
					{
						path: 'session.summaryRoundTokens',
						label: 'Summary round (tokens)',
						hint: 'Most older history one summary call covers. A long thread compacts in several rounds.',
						step: 1000,
					},
					{
						path: 'session.summaryTimeoutMs',
						label: 'Summary timeout (ms)',
						hint: 'A summary still running after this is abandoned and the thread stays as it was.',
						step: 1000,
					},
					{
						path: 'session.overflowGuardTokens',
						label: 'Overflow guard (tokens)',
						hint: 'Compact before a step whose reported input would pass this. 0 turns it off.',
						step: 1000,
					},
					{
						path: 'session.mediaEviction',
						label: 'Media eviction',
						hint: 'Aged media leaves the conversation and is kept as a workspace file. Off keeps it in the conversation.',
					},
				],
			},
			{
				title: 'Structured output',
				footer: 'Interactive chat and voice replies always stay plain text.',
				fields: [
					{
						path: 'responseSchema',
						label: 'Response schema (JSON Schema)',
						source: { kind: 'notice', text: responseSchemaNotice },
					},
				],
			},
			{
				title: 'Tracing',
				footer: tracingFooter,
				fields: [
					{
						path: 'tracing.enabled',
						label: 'Enable OTLP tracing',
						hint: 'Active by default when an OTLP endpoint (or platform binding) is configured.',
					},
					{
						path: 'tracing.endpoint',
						label: 'OTLP HTTP endpoint',
						hint: 'Self-host / BYO OTLP/JSON traces endpoint (HTTPS, public host). Leave blank to use the platform OTLP binding if configured, or keep tracing off.',
					},
					{
						path: 'tracing.content',
						label: 'Record message & tool payloads',
						hint: 'Off by default (metadata only: timings, usage, status, ids). Turn on only when debugging with a trusted collector.',
					},
				],
			},
		],
	},
	{
		id: 'tools',
		title: 'Tools',
		sections: [
			{
				title: 'Tools',
				footer: "What the agent may use. Hidden tools can't be searched either.",
				fields: [
					{
						path: 'tools.toolSearch',
						label: 'Tool search',
						hint: 'Find and call tools by description instead of listing them all.',
					},
					{
						path: 'tools.selfSettings',
						label: SELF_SETTINGS_LABEL,
						hint: SELF_SETTINGS_HINT,
					},
					{
						path: 'tools.webSearch',
						label: 'Web search',
						hint: 'Search the web. Each search is charged.',
					},
					{ path: 'tools.webFetch', label: 'Web fetch', hint: 'Read a web page.' },
					{ path: 'tools.reminders', label: 'Reminders', hint: 'Schedule a message for later.' },
					{
						path: 'tools.historySearch',
						label: 'History search',
						hint: 'Search this thread, including compacted messages.',
					},
					{
						path: 'tools.workspace',
						label: 'Workspace',
						hint: 'Read and write files in a per-thread workspace.',
					},
					{
						path: 'tools.codeExecution',
						label: 'Code execution',
						hint: 'Run code the model writes in a sandbox with no network. The code can call the other tools here and MCP tools, but not Workspace, Browser, or sub-agents; tools set to Ask still wait for approval.',
					},
					{
						path: 'tools.browser',
						label: 'Browser',
						hint: 'Drive a real browser: open pages, click, type, and read what loads.',
					},
					{
						path: 'tools.browserEngine',
						label: 'Browser engine',
						hint: BROWSER_ENGINE_HINT,
						options: BROWSER_ENGINE_LABELS,
					},
					{
						path: 'tools.maxResultChars',
						label: 'Tool result cap (characters)',
						hint: 'Longer results are cut before the model reads them.',
						step: 500,
					},
					...APPROVAL_FIELDS,
				],
			},
			{
				title: 'Scheduled tasks',
				footer: scheduledTasksFooter,
				fields: [
					{
						path: 'schedules.enabled',
						label: 'Scheduled tasks',
						hint: 'Allow recurring scheduled tasks to run as metered event turns.',
					},
					{
						path: 'schedules.maxPerAgent',
						label: 'Max schedules per agent',
						hint: 'Maximum number of scheduled tasks on this agent (1–50).',
					},
					{
						path: 'schedules.minIntervalMinutes',
						label: 'Minimum interval (minutes)',
						hint: 'Shortest gap allowed between scheduled runs (1–60).',
					},
				],
			},
			{
				title: 'Sub-agents',
				footer: subAgentsFooter,
				fields: [
					{
						path: 'subAgents.ephemeral.enabled',
						label: 'Subagents',
						hint: 'Let this agent start copies of itself for a task, with the same model, tools, connections and limits. Tasks run in the background from a chat, and inside the turn on calls and API runs.',
					},
					{
						path: 'subAgents.ephemeral.model',
						label: 'Subagent model',
						source: { kind: 'catalog', catalog: 'chat', inherit: true },
					},
					{
						path: 'subAgents.ephemeral.maxDepth',
						label: 'Subagent depth',
						hint: '1: subagents cannot start their own. 2: they can, one level further, within the same per-request limit.',
					},
					{
						path: 'subAgents.agents',
						label: 'Specialist agents',
						hint: 'Optional: other agents in this organization to delegate to, each with its own settings (up to 20).',
					},
					{
						path: 'subAgents.workers',
						label: 'Inline workers',
						hint: 'Inline worker subagents this agent can spawn in parallel (up to 20).',
					},
					{
						path: 'subAgents.maxConcurrent',
						label: 'Max concurrent sub-agents',
						hint: 'Maximum sub-agent runs active at once from one thread (1–20).',
					},
					{
						path: 'subAgents.threadMaxSpawns',
						label: 'Max sub-agent runs per request',
						hint: 'How many sub-agent runs one message may start, follow-ups included (0 means no limit; 1–200).',
					},
					{
						path: 'subAgents.maxBudgetMs',
						label: 'Max run budget (minutes)',
						hint: 'Absolute safety ceiling for background sub-agent runs (1–1440 minutes).',
						scale: 60_000,
						step: 5,
					},
					{
						path: 'subAgents.noProgressBudgetMs',
						label: 'No-progress timeout (minutes)',
						hint: 'Cancel a background run that makes no progress for this long (0 disables; otherwise 1–1440 minutes).',
						scale: 60_000,
						step: 5,
					},
				],
			},
		],
	},
	{
		id: 'voice',
		title: 'Voice',
		sections: [
			{
				title: 'Voice',
				footer:
					'Calls also need voice turned on for the organization. Choose Turn-based for STT → Think → TTS, Live for native realtime audio, or Dual-Model to pair a fast voice model with Think.',
				fields: [
					{ path: 'voice.enabled', label: 'Voice calls' },
					{
						path: 'voice.mode',
						label: 'Voice mode',
						options: {
							pipeline: 'Turn-based (STT → Think → TTS)',
							live: 'Live (Native Audio)',
							dual: 'Dual-Model (Live + Think)',
						},
					},
					{ path: 'voice.turnInstructions', label: 'Voice instructions', multiline: true },
				],
			},
			{
				title: 'Live Agent',
				footer:
					"Full-duplex realtime audio model (Gemini Live or OpenAI Realtime) on your organization's own provider key. Used in Live and Dual-Model modes without separate TTS or STT.",
				fields: [
					{
						path: 'voice.live.model',
						label: 'Live model',
						source: { kind: 'catalog', catalog: 'live' },
					},
					{
						path: 'voice.live.speaker',
						label: 'Live speaker',
						source: { kind: 'speaker', catalog: 'live' },
					},
				],
			},
			{
				title: 'Live Turn Detection & Audio',
				footer:
					'Controls server-side voice activity detection (VAD), barge-in, and input transcription.',
				fields: [
					{
						path: 'voice.live.vad.mode',
						label: 'Turn detection',
						options: {
							server_vad: 'Server VAD (silence-based)',
							semantic_vad: 'Semantic VAD (OpenAI)',
							disabled: 'Disabled (manual / push-to-talk)',
						},
					},
					{
						path: 'voice.live.vad.interruptOnSpeech',
						label: 'Interrupt on speech (barge-in)',
						hint: 'Stop agent playback immediately when the caller starts speaking.',
					},
					{
						path: 'voice.live.vad.silenceDurationMs',
						label: 'End-of-turn silence (ms)',
						step: 50,
					},
					{
						path: 'voice.live.vad.threshold',
						label: 'VAD sensitivity threshold (0–1)',
						step: 0.05,
					},
					{
						path: 'voice.live.vad.prefixPaddingMs',
						label: 'Speech prefix padding (ms)',
						step: 50,
					},
					{
						path: 'voice.live.transcription.enabled',
						label: 'Transcribe caller speech',
					},
					{
						path: 'voice.live.transcription.model',
						label: 'Input transcription model',
						hint: 'Used by OpenAI Realtime for user transcripts.',
					},
				],
			},
			{
				title: 'Dual-Model (Live + Think)',
				footer:
					'Used only in Dual-Model (Live + Think) mode, where the realtime voice model delegates complex reasoning and tools to Think on the voice channel.',
				fields: [
					{
						path: 'voice.live.dual.delegationInstructions',
						label: 'Delegation instructions',
						multiline: true,
					},
					{
						path: 'voice.live.dual.thinkTimeoutMs',
						label: 'Wait for the answer (ms)',
						step: 1_000,
					},
				],
			},
			{
				title: 'Hardware & Ephemeral Sessions',
				footer:
					'Controls POST /api/v1/agents/:agentId/live/session for ESP32, WebRTC, and native clients.',
				fields: [
					{
						path: 'voice.live.ephemeral.allowWebRtc',
						label: 'Allow direct WebRTC / ephemeral tokens',
						hint: 'When off, clients connect through Hare WebSocket relay only.',
					},
					{
						path: 'voice.live.ephemeral.ttlSeconds',
						label: 'Session token TTL (seconds)',
						step: 30,
					},
				],
			},
			{
				title: 'Turn-Based Speech',
				footer:
					"Used only in Turn-based mode. Speech models from Workers AI's catalog with their prices, plus OpenAI, Google and custom models that run on your organization's own provider key.",
				fields: [
					{
						path: 'voice.tts.model',
						label: 'Text to speech',
						source: { kind: 'catalog', catalog: 'tts' },
					},
					{ path: 'voice.tts.speaker', label: 'Speaker', source: { kind: 'speaker' } },
					{
						path: 'voice.stt.model',
						label: 'Speech to text',
						source: { kind: 'catalog', catalog: 'stt' },
					},
					{
						path: 'voice.keyterms',
						label: 'Key terms',
						hint: voiceKeytermsHint,
					},
					{
						path: 'voice.plainSpeech',
						label: 'Plain speech',
						hint: 'Strip markdown and emoji before speaking.',
					},
					{
						path: 'voice.replySpeech',
						label: 'Reply speech',
						hint: 'Speak each sentence as it is written, or wait until the whole reply is written before speaking.',
						options: {
							sentence: 'Sentence by sentence',
							reply: 'Whole reply',
						},
					},
					{
						path: 'voice.minTranscriptChars',
						label: 'Shortest transcript (characters)',
						hint: 'Shorter utterances are ignored as noise.',
					},
				],
			},
		],
	},
	{
		id: 'mcp',
		title: 'MCP',
		sections: [
			{
				title: 'MCP servers',
				footer:
					'Tools from remote MCP servers, found through tool search. Each member signs in for themselves where a server asks. Changes apply once saved.',
				fields: [
					{ path: 'mcp.servers', label: 'Servers' },
					{
						path: 'mcp.connectTimeoutMs',
						label: 'Connect timeout (seconds)',
						hint: mcpConnectTimeoutHint,
						scale: 1000,
						step: 1,
					},
				],
			},
		],
	},
]
