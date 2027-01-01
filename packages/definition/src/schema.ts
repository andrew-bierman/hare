import {
	CAP_MODES,
	type CapMode,
	DEFAULT_FALLBACK_MODEL_ID,
	DEFAULT_LIVE_MODEL_ID,
	DEFAULT_LIVE_SPEAKER,
	DEFAULT_REALTIME_TRANSCRIPTION_MODEL,
	DEFAULT_STT_MODEL_ID,
	DEFAULT_TTS_MODEL_ID,
	DEFAULT_TTS_SPEAKER,
	isTimeZone,
	REASONING_EFFORTS,
	type ReasoningEffort,
	responseSchemaProblem,
	RETIRED_LIVE_MODEL_IDS,
	VOICE_TURN_INSTRUCTIONS,
} from '@hare/kit/browser'
import { z } from 'zod'
import {
	DEFAULT_MASCOT_LOOK,
	PERSONA_COLORS,
	PERSONA_DEPTH,
	PERSONA_EXPRESSIONS,
	PERSONA_FINISHES,
	PERSONA_MASCOTS,
	PERSONA_MOODS,
	PERSONA_STYLES,
} from './persona'
import { ModelProviderOptions, ModelSampling } from './sampling'
import { AgentWorkflowDefinition, WORKFLOW_LIMITS } from './workflow'

export { CAP_MODES, type CapMode }

/** The setting value for "send no effort; the provider's own default applies". Never shown as "no reasoning". */
export const PROVIDER_DEFAULT = 'provider-default' as const
export type EffortSetting = ReasoningEffort | typeof PROVIDER_DEFAULT

/** Think's `messageConcurrency`: what a message sent while a reply runs does. */
export const MESSAGE_CONCURRENCY = ['queue', 'latest', 'merge', 'debounce'] as const

/** The browser `tools.browser` drives. Kitesurf starts fast but empty: it keeps no tabs or logins between runs. */
export const BROWSER_ENGINES = ['chromium', 'kitesurf'] as const
export type BrowserEngine = (typeof BROWSER_ENGINES)[number]

/** Approval mode for a built-in tool group; `off` hides the group's tools, as does its boolean toggle. */
export const BUILTIN_APPROVAL_MODES = ['off', 'ask', 'always'] as const
export type BuiltinApprovalMode = (typeof BUILTIN_APPROVAL_MODES)[number]

/** Approval mode for an MCP server's tools. */
export const MCP_APPROVAL_MODES = ['auto', 'always', 'ask', 'never'] as const
export type McpApprovalMode = (typeof MCP_APPROVAL_MODES)[number]

/** Transport for an MCP server: `auto` negotiates Streamable HTTP with SSE fallback. */
export const MCP_TRANSPORT_TYPES = ['auto', 'sse', 'streamable-http'] as const
export type McpTransportType = (typeof MCP_TRANSPORT_TYPES)[number]

/** Voice call architecture: cascaded STT→LLM→TTS pipeline, single-model native live, or dual-model live. */
export const VOICE_MODES = ['pipeline', 'live', 'dual'] as const
export type VoiceMode = (typeof VOICE_MODES)[number]

/** Server-side turn detection / VAD strategy for full-duplex live voice sessions. */
export const LIVE_VAD_MODES = ['server_vad', 'semantic_vad', 'disabled'] as const
export type LiveVadMode = (typeof LIVE_VAD_MODES)[number]

export const DEFAULT_DUAL_DELEGATION_INSTRUCTIONS =
	'On this call you are the voice, and delegate_to_think is your only way to act. Chat and general knowledge you answer yourself. For anything else (saving or recalling memory, files, reminders, messages, searching, checking live or private data, multi-step work) first say in a few words that you are on it, then call delegate_to_think with the full request, every time, even if it was done before. It answers at once that the task has started; progress and the result arrive later as notices from the app. Pass each on briefly. Never say something is done, saved, sent or found until the result has arrived.'

/** Earlier defaults. Saved versions hold a copy of theirs, which would not match how the tool now answers. */
const RETIRED_DUAL_DELEGATION_INSTRUCTIONS: ReadonlySet<string> = new Set([
	'For complex reasoning, multi-step tasks, or external tools, call delegate_to_think and summarize the result concisely in speech.',
	'On this call you are the voice, and delegate_to_think is your only way to act. Chat and general knowledge you answer yourself. For anything else (saving or recalling memory, files, reminders, messages, searching, checking live or private data, multi-step work) first say in a few words that you are on it, then call delegate_to_think with the full request, every time, even if it was done before. Never say something is done, saved, sent or found until delegate_to_think has returned it. Then say the result briefly.',
])

/** Which server-initiated prompts (`elicitation/create`) an MCP server may show in chat. */
export const MCP_ELICITATION_MODES = ['off', 'form', 'url', 'all'] as const
export type McpElicitationMode = (typeof MCP_ELICITATION_MODES)[number]

/** How a declared sub-agent runs: inline inside the turn (`wait`) or detached in the background. */
export const SUB_AGENT_MODES = ['wait', 'background'] as const
export type SubAgentMode = (typeof SUB_AGENT_MODES)[number]

/** The deepest `subAgents.ephemeral.maxDepth` accepted. */
export const MAX_SUB_AGENT_DEPTH = 2

/** Values of the unused `subAgents.agents[].milestones.mode`. */
export const MILESTONE_MODES = ['narrate', 'react'] as const
export type MilestoneMode = (typeof MILESTONE_MODES)[number]

/**
 * Whether an agent may read and, once a member approves each change, edit its own settings. Applies to new
 * agents and to saved ones that never chose; `tools.selfSettings` is the per-agent switch.
 */
export const SELF_SETTINGS_DEFAULT = true

/** Built-in tool groups that carry an approval mode. */
export const TOOL_APPROVAL_GROUPS = [
	'webSearch',
	'webFetch',
	'reminders',
	'historySearch',
	'workspace',
	'codeExecution',
	'browser',
] as const
export type ToolApprovalGroup = (typeof TOOL_APPROVAL_GROUPS)[number]

// Defaults that let a definition stored before a field existed still parse. Whether the platform offers a
// model (in model_catalog, priced, not deprecated) is checked on save against the live catalog, not here.
// The default model and voice ids live in `@hare/kit`'s catalog: the one place a model id is written down (L5).

/** Workers AI model id, `@cf/<author>/<model>` (or `@hf/…`). */
export type WorkersAiModelId = `@cf/${string}` | `@hf/${string}`
/**
 * Gateway model id, `<provider>/<model>` (e.g. `anthropic/*`, `openai/*`, `google/*`). The model part may
 * itself hold up to three more `/` segments, the way a customer's own gateway names its upstream models
 * (OpenRouter's `openrouter/anthropic/claude-sonnet-4`, LiteLLM's `litellm/bedrock/claude-3`): the first
 * segment is the provider a BYOK key is stored under and the rest is sent to that gateway as written.
 */
export type GatewayModelId = `${string}/${string}`
/** Any selectable model id: Workers AI or AI Gateway catalog. */
export type ModelIdString = WorkersAiModelId | GatewayModelId
// A gateway of the org's own keeps the upstream id whole: `cfgateway/workers-ai/@cf/<author>/<model>`.
// No regex flags: the pattern is copied verbatim into the JSON Schema native clients validate with.
const MODEL_ID_PATTERN =
	/^(?:@(?:cf|hf)\/[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.:@-]*|(?!dynamic\/)[A-Za-z0-9][\w.-]*(?:\/(?:@(?:cf|hf)\/)?[A-Za-z0-9][\w.:@-]*){1,4})$/
export function isModelId(value: unknown): value is ModelIdString {
	return typeof value === 'string' && MODEL_ID_PATTERN.test(value)
}
const ModelId = z
	.string()
	.regex(
		MODEL_ID_PATTERN,
		'Not a Workers AI (@cf/<author>/<model>) or gateway (<provider>/<model>) model id',
	) as unknown as z.ZodType<ModelIdString, string>

const tokens = (min: number, max: number, dflt: number) =>
	z.number().int().min(min).max(max).default(dflt)

export const ResponseJsonSchema = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
	const problem = responseSchemaProblem(value)
	if (problem) ctx.addIssue({ code: 'custom', message: problem })
})

/** Context block labels reserved for Hare's built-in blocks. */
export const RESERVED_CONTEXT_BLOCK_LABELS = ['role', 'memory'] as const

// Every object is strict: keys hare withholds (gateway id, env, provider keys, hook timeouts) are rejected,
// never silently stored. Objects with only defaulted fields use prefault({}) so a missing section parses.
export const AgentDefinitionV1 = z
	.strictObject({
		schema: z.literal('hare.agent/v1').default('hare.agent/v1'),
		host: z.literal('chat').default('chat'),
		name: z.string().min(1).max(80),
		description: z.string().max(500).default(''),
		/** The avatar shown for this agent and its colour; an `auto` colour is picked from the agent id. */
		persona: z
			.strictObject({
				style: z.enum(PERSONA_STYLES).default('orb'),
				mascot: z.enum(['auto', ...PERSONA_MASCOTS]).default('auto'),
				color: z.enum(['auto', ...PERSONA_COLORS]).default('auto'),
				finish: z.enum(PERSONA_FINISHES).default(DEFAULT_MASCOT_LOOK.finish),
				mascotColor: z
					.string()
					.regex(/^(persona|own|#[0-9a-f]{6})$/)
					.default(DEFAULT_MASCOT_LOOK.mascotColor),
				eyeColor: z
					.string()
					.regex(/^(default|#[0-9a-f]{6})$/)
					.default(DEFAULT_MASCOT_LOOK.eyeColor),
				mood: z.enum(PERSONA_MOODS).default(DEFAULT_MASCOT_LOOK.mood),
				depth: z
					.number()
					.int()
					.min(PERSONA_DEPTH.min)
					.max(PERSONA_DEPTH.max)
					.default(DEFAULT_MASCOT_LOOK.depth),
				expression: z.enum(PERSONA_EXPRESSIONS).default(DEFAULT_MASCOT_LOOK.expression),
				followPointer: z.boolean().default(DEFAULT_MASCOT_LOOK.followPointer),
			})
			.prefault({}),
		model: z.strictObject({
			id: ModelId,
			/** Compaction summaries and the automatic fallback when `id` fails or times out (L4). */
			fallbackId: ModelId.default(DEFAULT_FALLBACK_MODEL_ID),
			/** `provider-default` is explicit: shown as such, never as "no reasoning" (L1). */
			reasoningEffort: z.enum([...REASONING_EFFORTS, PROVIDER_DEFAULT]).default(PROVIDER_DEFAULT),
			/** After this the call is abandoned and `fallbackId` answers (L4). */
			requestTimeoutMs: z.number().int().min(10_000).max(300_000).default(120_000),
			/** Prefix-cache reuse on Workers AI across replicas. */
			sessionAffinity: z.boolean().default(true),
			/** Optional per-agent sampling overrides, applied per leg via `defaultSettingsMiddleware`. */
			sampling: ModelSampling,
			/** Per-vendor provider options (`cloudflare` is intentionally withheld). */
			providerOptions: ModelProviderOptions,
		}),
		/** The read-only `role` context block. */
		instructions: z.string().max(32_000),
		memory: z
			.strictObject({ enabled: z.boolean().default(true), maxTokens: tokens(100, 16_000, 4_000) })
			.prefault({}),
		blocks: z
			.array(
				z.strictObject({
					label: z
						.string()
						.regex(/^[a-z][a-z0-9_]{0,31}$/)
						.refine(
							(label) => !(RESERVED_CONTEXT_BLOCK_LABELS as readonly string[]).includes(label),
							'Label is reserved for a built-in context block',
						),
					description: z.string().max(200),
					maxTokens: tokens(100, 8_000, 1_000),
					writable: z.boolean().default(true),
					initial: z.string().max(8_000).default(''),
				}),
			)
			.max(4)
			.default([]),
		session: z
			.strictObject({
				/** Think's native session compaction (`session.onCompaction()` + `compactAfter()`). */
				compaction: z.strictObject({ enabled: z.boolean().default(true) }).prefault({}),
				/** Think's own token estimate for the thread, checked after each stored message. */
				compactAfterTokens: tokens(4_000, 2_000_000, 80_000),
				keepRecentTokens: tokens(1_000, 1_000_000, 20_000),
				/**
				 * Most older-message tokens one summary call covers, so a long thread compacts in rounds. The
				 * summary asks for a fifth of this as output, which is what has to finish inside the timeout.
				 */
				summaryRoundTokens: tokens(4_000, 1_000_000, 32_000),
				/** A summary call still running after this is abandoned and the thread stays as it was. */
				summaryTimeoutMs: z.number().int().min(10_000).max(600_000).default(120_000),
				/** Think's proactive guard on the model's reported input tokens. 0 turns the guard off. */
				overflowGuardTokens: z
					.union([z.literal(0), z.number().int().min(8_000).max(2_000_000)])
					.default(100_000),
				/** Think's `mediaEviction`: aged media leaves the conversation and is kept as a Workspace file. */
				mediaEviction: z.boolean().default(true),
				/**
				 * Retired with the hand-rolled reported-token trigger. Definitions saved before native
				 * compaction (and exported files from then) carry it, so it is still accepted; nothing reads
				 * it and no settings screen shows it.
				 */
				trigger: z.enum(['reported', 'estimate']).optional(),
			})
			.prefault({})
			.refine((s) => s.keepRecentTokens < s.compactAfterTokens, {
				message: 'Keep fewer recent tokens than the compaction trigger',
				path: ['keepRecentTokens'],
			}),
		loop: z
			.strictObject({
				maxSteps: z.number().int().min(1).max(200).optional(),
				stallTimeoutMs: z.number().int().min(10_000).max(1_800_000).default(180_000),
				/** Think's server-side queueing; the client may send while a reply runs (L6). */
				messageConcurrency: z.enum(MESSAGE_CONCURRENCY).default('queue'),
				/** Think's `sendReasoning`: stream the model's reasoning to the client. */
				sendReasoning: z.boolean().default(true),
			})
			.prefault({}),
		tools: z
			.strictObject({
				toolSearch: z.boolean().default(true),
				webSearch: z.boolean().default(true),
				webFetch: z.boolean().default(true),
				reminders: z.boolean().default(true),
				historySearch: z.boolean().default(true),
				workspace: z.boolean().default(false),
				codeExecution: z.boolean().default(false),
				/** `browserTool` from `agents/browser`; offered only where hare-agents has `BROWSER` and `LOADER` bound. */
				browser: z.boolean().default(false),
				/** Hare's own tools for this agent: read its settings, and change them after a member approves. */
				selfSettings: z.boolean().default(SELF_SETTINGS_DEFAULT),
				/** Which engine `browser` uses; has no effect while `browser` is off. */
				browserEngine: z.enum(BROWSER_ENGINES).default('chromium'),
				maxResultChars: tokens(500, 64_000, 8_000),
				approval: z
					.strictObject({
						webSearch: z.enum(BUILTIN_APPROVAL_MODES).default('always'),
						webFetch: z.enum(BUILTIN_APPROVAL_MODES).default('always'),
						reminders: z.enum(BUILTIN_APPROVAL_MODES).default('always'),
						historySearch: z.enum(BUILTIN_APPROVAL_MODES).default('always'),
						workspace: z.enum(BUILTIN_APPROVAL_MODES).default('ask'),
						codeExecution: z.enum(BUILTIN_APPROVAL_MODES).default('ask'),
						browser: z.enum(BUILTIN_APPROVAL_MODES).default('ask'),
					})
					.prefault({}),
				/** Background (async) tool execution allowlist and budget defaults (`#706`). */
				async: z
					.strictObject({
						enabled: z.boolean().default(false),
						tools: z.array(z.string().min(1).max(128)).max(50).default([]),
						maxConcurrent: z.number().int().min(1).max(20).default(5),
						defaultBudgetMs: z.number().int().min(5_000).max(600_000).default(120_000),
						maxBudgetMs: z.number().int().min(5_000).max(600_000).default(600_000),
					})
					.prefault({}),
			})
			.prefault({}),
		mcp: z
			.strictObject({
				servers: z
					.array(
						z.strictObject({
							name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
							// Host checks (no IPs, no hare hosts) happen on save.
							url: z.url({ protocol: /^https$/ }),
							/** Transport passed to `addMcpServer`; `auto` negotiates Streamable HTTP with SSE fallback. */
							transport: z.enum(MCP_TRANSPORT_TYPES).default('auto'),
							/** `auto` asks unless MCP annotations mark the tool read-only or non-destructive. */
							approval: z.enum(MCP_APPROVAL_MODES).default('auto'),
							/** Prompts the server may show the member mid-call; `off` advertises none. */
							elicitation: z.enum(MCP_ELICITATION_MODES).default('off'),
						}),
					)
					.max(10)
					.default([]),
				connectTimeoutMs: z.number().int().min(0).max(15_000).default(5_000),
			})
			.prefault({}),
		voice: z
			.strictObject({
				/** On by default; calls also need the org's `voice_enabled` (on unless a platform admin turns it off). */
				enabled: z.boolean().default(true),
				mode: z.enum(VOICE_MODES).default('pipeline'),
				live: z
					.strictObject({
						model: ModelId.overwrite((id) =>
							RETIRED_LIVE_MODEL_IDS.has(id) ? DEFAULT_LIVE_MODEL_ID : id,
						).default(DEFAULT_LIVE_MODEL_ID),
						speaker: z.string().min(1).max(64).default(DEFAULT_LIVE_SPEAKER),
						vad: z
							.strictObject({
								mode: z.enum(LIVE_VAD_MODES).default('server_vad'),
								threshold: z.number().min(0).max(1).default(0.5),
								silenceDurationMs: z.number().int().min(100).max(5_000).default(500),
								prefixPaddingMs: z.number().int().min(0).max(2_000).default(300),
								interruptOnSpeech: z.boolean().default(false),
							})
							.prefault({}),
						transcription: z
							.strictObject({
								enabled: z.boolean().default(true),
								model: z.string().min(1).max(128).default(DEFAULT_REALTIME_TRANSCRIPTION_MODEL),
							})
							.prefault({}),
						dual: z
							.strictObject({
								delegationInstructions: z
									.string()
									.max(1_000)
									.overwrite((text) =>
										RETIRED_DUAL_DELEGATION_INSTRUCTIONS.has(text)
											? DEFAULT_DUAL_DELEGATION_INSTRUCTIONS
											: text,
									)
									.default(DEFAULT_DUAL_DELEGATION_INSTRUCTIONS),
								/** Unused: a handed-off task is acknowledged at once. Kept so saved versions load. */
								thinkTimeoutMs: z.number().int().min(5_000).max(120_000).default(30_000),
							})
							.prefault({}),
						ephemeral: z
							.strictObject({
								allowWebRtc: z.boolean().default(true),
								ttlSeconds: z.number().int().min(60).max(3_600).default(300),
							})
							.prefault({}),
					})
					.prefault({}),
				// Ids come from model_catalog (kind stt/tts) and are checked on save: no hardcoded lists (L5).
				stt: z.strictObject({ model: ModelId.default(DEFAULT_STT_MODEL_ID) }).prefault({}),
				tts: z
					.strictObject({
						model: ModelId.default(DEFAULT_TTS_MODEL_ID),
						speaker: z.string().min(1).max(64).default(DEFAULT_TTS_SPEAKER),
					})
					.prefault({}),
				keyterms: z.array(z.string().min(1).max(50)).max(100).default([]),
				minTranscriptChars: z.number().int().min(0).max(50).default(2),
				/** Strip markdown and emoji before speaking. */
				plainSpeech: z.boolean().default(true),
				/** Speak each sentence as the model writes it, or wait until the whole reply is written. */
				replySpeech: z.enum(['sentence', 'reply']).default('sentence'),
				turnInstructions: z.string().max(2_000).default(VOICE_TURN_INSTRUCTIONS),
			})
			.prefault({}),
		limits: z
			.strictObject({
				dailyCapUsd: z.number().min(0).max(1_000).default(5),
				capMode: z.enum(CAP_MODES).default('hard'),
				/** Hard ceiling (USD/day) for event/schedule turns in `soft_events` mode; null uses 2× dailyCapUsd. */
				eventHardCeilingUsd: z.number().min(0).max(10_000).nullable().default(null),
			})
			.prefault({}),
		/** Org agents this agent may delegate to (depth 1). */
		subAgents: z
			.strictObject({
				agents: z
					.array(
						z.strictObject({
							agentId: z.string().min(1),
							/** Accepted so saved definitions stay valid; nothing reads it. */
							mode: z.enum(SUB_AGENT_MODES).default('wait'),
							/** Accepted so saved definitions stay valid; nothing reads it. */
							milestones: z
								.strictObject({
									names: z.array(z.string().min(1)).max(20),
									mode: z.enum(MILESTONE_MODES).default('narrate'),
								})
								.optional(),
						}),
					)
					.max(20)
					.default([]),
				/**
				 * Subagents spawned on demand as copies of this agent: a fresh context with the same model,
				 * tools and connectors, and no authority the agent itself lacks. No other agent is needed.
				 */
				ephemeral: z
					.strictObject({
						enabled: z.boolean().default(true),
						/** The model a copy runs on; `inherit` is the agent's own. */
						model: z.union([z.literal('inherit'), ModelId]).default('inherit'),
						/** How many levels deep subagents may go: 1 means a subagent cannot start its own. */
						maxDepth: z.number().int().min(1).max(MAX_SUB_AGENT_DEPTH).default(1),
					})
					.prefault({}),
				/** Inline worker subagents that a parent can spawn N-in-parallel without separate org agents. */
				workers: z
					.array(
						z.strictObject({
							name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
							templateId: z.string().min(1).default('worker'),
							description: z.string().min(1).max(200),
							instructions: z.string().max(16_000).optional(),
							modelId: ModelId.optional(),
							toolsAllowlist: z
								.array(z.string().min(1))
								.max(10)
								.default(['workspace', 'toolSearch']),
							/** Accepted so saved definitions stay valid; nothing reads it. */
							mode: z.enum(SUB_AGENT_MODES).default('wait'),
							maxConcurrent: z.number().int().min(1).max(20).optional(),
						}),
					)
					.max(20)
					.default([]),
				/** Absolute safety ceiling (ms) for detached runs. */
				maxBudgetMs: z.number().int().min(60_000).max(86_400_000).default(1_800_000),
				/** Resetting no-progress window (ms) for detached runs; 0 disables it. */
				noProgressBudgetMs: z
					.union([z.literal(0), z.number().int().min(60_000).max(86_400_000)])
					.default(600_000),
				/** Max concurrent sub-agent runs from one parent thread. */
				maxConcurrent: z.number().int().min(1).max(20).default(2),
				/** Max sub-agent runs one turn may start (0 disables the cap). */
				threadMaxSpawns: z.number().int().min(0).max(200).default(20),
				/** Accepted so saved definitions stay valid; nothing reads it. */
				threadBudgetUsd: z.number().min(0).max(1_000).nullable().default(null),
			})
			.prefault({}),
		/** Multi-step workflows a member can start: a graph of agent, approval and sleep steps. */
		workflows: z
			.array(AgentWorkflowDefinition)
			.max(WORKFLOW_LIMITS.workflowsPerAgent)
			.superRefine((workflows, ctx) => {
				const names = new Set<string>()
				const onWebhook = workflows.findIndex((workflow) => workflow.triggers.webhook)
				for (const [index, { name, triggers }] of workflows.entries()) {
					if (triggers.webhook && index !== onWebhook)
						ctx.addIssue({
							code: 'custom',
							path: [index, 'triggers', 'webhook'],
							message: `Only one workflow can start on the webhook; "${workflows[onWebhook]?.name}" already does`,
						})
					if (names.has(name))
						ctx.addIssue({
							code: 'custom',
							path: [index, 'name'],
							message: `Duplicate workflow name "${name}"`,
						})
					names.add(name)
				}
			})
			.default([]),
		/** IANA zone; "today" for the daily cap is computed in it. */
		timezone: z.string().refine(isTimeZone, 'Not an IANA time zone').default('UTC'),
		/** Recurring scheduled tasks (cron, evaluated in `timezone`). On by default; the cap is per agent. */
		schedules: z
			.strictObject({
				enabled: z.boolean().default(true),
				maxPerAgent: z.number().int().min(1).max(50).default(10),
				minIntervalMinutes: z.number().int().min(1).max(60).default(5),
			})
			.prefault({}),
		/**
		 * Optional JSON Schema (draft 2020-12 or draft-07, root `object` or `array`) enforced via
		 * Think `TurnConfig.output` on non-chat turns (scheduled, webhook event, API, sub-agent).
		 * Interactive chat and voice turns always stay plain text.
		 */
		responseSchema: ResponseJsonSchema.nullable().default(null),
		/**
		 * OpenTelemetry (OTLP) tracing via Think's native `otlpTracing`.
		 * Enabled by default only when an OTLP endpoint (or platform `OTLP` binding) is configured;
		 * `content: false` (metadata only) by default.
		 */
		tracing: z
			.strictObject({
				enabled: z.boolean().default(true),
				endpoint: z
					.url({ protocol: /^https$/ })
					.nullable()
					.default(null),
				content: z.boolean().default(false),
			})
			.prefault({}),
	})
	.meta({ title: 'Hare agent definition v1', description: 'hare.agent/v1' })

/** A stored, fully resolved definition (every default filled in). */
export type AgentDefinition = z.output<typeof AgentDefinitionV1>
/** What a client may send: defaulted fields are optional. */
export type AgentDefinitionInput = z.input<typeof AgentDefinitionV1>

/** Settings hare sets itself and never stores in a definition. Strict parsing rejects them. */
export const WITHHELD_KEYS = [
	'gatewayId',
	'gateway',
	'env',
	'apiKey',
	'getAIBinding',
	'hookTimeout',
	'chatRecovery',
	'hydrationByteBudget',
	'extensionLoader',
] as const

export function parseDefinition(value: unknown): AgentDefinition {
	return AgentDefinitionV1.parse(value)
}
