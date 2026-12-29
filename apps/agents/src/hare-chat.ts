// The hosted chat agent (plan §5). Hook bodies follow Tern `src/agent/tern.ts`; every setting comes from the
// agent's active definition version in D1, read each turn, so a saved version applies from the next turn.
import {
	type ChatResponseResult,
	defaultContextOverflowClassifier,
	type PrepareStepContext,
	type StepContext,
	Think,
	type ThinkChannels,
	type ThinkSession,
	type ToolCallResultContext,
	type TurnConfig,
	type TurnContext,
	type TurnResult,
} from '@cloudflare/think'
import {
	type AgentTurnRow,
	archiveStaleAgentSkills,
	catalogEfforts,
	catalogFetchedAt,
	catalogPrices,
	charge,
	createDb,
	evaluateSpendGate,
	getMcpServerSecret,
	listAgentSkills,
	loadAgentTurn,
	loadSubAgentSummaries,
	type Meter,
	markupBps,
	memberRoleForOrg,
	notifyUser,
	offeredModels,
	getOrgProviderKey,
	getOrgProviderKeyForRequest,
	type Refusal,
	type RunToolCount,
	type SpendGateDecision,
	startAgentRun,
	type SubAgentSummary,
	updateAgentRun,
} from '@hare/data'
import {
	byokLiveApi,
	byokSpeechApi,
	type AgentDefinition,
	AgentDefinitionV1,
	approvalFor,
	type AsyncToolRunInfo,
	type AsyncToolRunStatus,
	CODE_EXECUTION_TOOL_NAME,
	type BrowserEngine,
	type EffortSetting,
	ELICITATION_ACTIONS,
	ELICITATION_CLIENT_PARAM,
	ELICITATION_FRAME,
	ELICITATION_TIMEOUT_MS,
	elicitationAllows,
	elicitationCapability,
	effectiveCompaction,
	effectiveEffort,
	effectiveFallbackEffort,
	effectivePromptCaching,
	effectiveSampling,
	type hareSettingsResponse,
	type McpServerStatus,
	type McpElicitationMode,
	type McpToolAnnotations,
	type MilestoneMode,
	type ModelProviderOptions,
	type ModelSampling,
	modelProviderOf,
	type SubAgentMcpStatus,
	type SubAgentMode,
	mcpUrlProblem,
	parseElicitation,
	otlpEndpointProblem,
	PROVIDER_DEFAULT,
	parseDefinition,
} from '@hare/definition'
import { connectInstanceName } from '@hare/data/connect'
import {
	API_CHANNEL,
	answeringModel,
	applySessionCompaction,
	attachToolOutputHandleToModelOutput,
	buildStructuredOutput,
	chargeMicroUsd,
	checkReminderLimit,
	checkScheduleMinInterval,
	createSubrequestBudget,
	createToolSearchTools,
	DEFAULT_READ_TOOL_OUTPUT_CHARS,
	decryptMcpHeaderSecret,
	defaultVapidSubject,
	type ExactCost,
	effectiveEventCeilingUsd,
	estimateToMicroUsd,
	exactCost,
	formatEventPrompt,
	formatSkillsPromptSection,
	DEFAULT_STT_MODEL_ID,
	gatewayLogIdOf,
	type HistoryPageRequest,
	hasInlineTimezone,
	isIntervalScheduleExpression,
	isNonChatTurn,
	isValidAttachmentId,
	MAX_ATTACHMENT_BYTES,
	MAX_READ_TOOL_OUTPUT_CHARS,
	MAX_SEARCH_LIMIT,
	MAX_THREAD_FILE_BYTES,
	mcpHeaderSecretAad,
	messageTimes,
	NOVA3_STT_MODEL_ID,
	pageRawHistory,
	parseHareMode,
	parseSubrequestBudgetConfig,
	parseWebSearchMicroUsd,
	persistAndCapToolResult,
	READ_TOOL_OUTPUT_TOOL_NAME,
	readToolOutputSlice,
	type ReasoningEffort,
	type RunTrigger,
	reminderPrompt,
	baseMicroUsd,
	sanitizeAttachmentFilename,
	SEARCH_TOOL_NAMES,
	searchThread,
	speakable,
	sqlHistoryStore,
	sqlToolOutputVault,
	streamTurnText,
	type SubrequestBudget,
	type SubrequestBudgetOptions,
	type SubrequestBudgetSnapshot,
	type TokenPrice,
	toolSubrequestCost,
	type TurnOrigin,
	UNSET_MODEL_ID,
	tokenCost,
	usageOf,
	VOICE_TURN_INSTRUCTIONS,
} from '@hare/kit'
import {
	type Connection,
	type ConnectionContext,
	callable,
	getAgentByName,
	type Schedule,
} from 'agents'
import {
	type AgentToolLifecycleResult,
	type AgentToolRunInfo,
	type AgentToolRunInspection,
	agentTool,
	type ChatCapableAgentClass,
} from 'agents/agent-tools'
import { Browser, browserRun } from 'agents/browser'
import { browserTool } from 'agents/browser/ai-sdk'
import { AgentContextProvider, type ContextConfig } from 'agents/context'
import {
	type DeclaredScheduleContext,
	type DeclaredScheduleExpression,
	type DeclaredSchedules,
	declareSchedules,
	listDeclaredSchedules,
} from 'agents/internal'
import { type CloudflareLanguageModelId, createAI, type ModelOptions } from 'agents/models/ai-sdk'
import { type OTLPSink, type OTLPTracing, otlpTracing } from 'agents/observability'
import { cloudflareTelemetry } from 'agents/observability/ai'
import { scheduleSchema } from 'agents/schedule'
import { createCompactFunction } from 'agents/sessions'
import {
	type Transcriber,
	type TTSProvider,
	type VoiceTurnContext,
	WorkersAIFluxSTT,
	WorkersAINova3STT,
	WorkersAITTS,
	withVoice,
} from 'agents/voice'
import { webFetchTool } from 'agents/webfetch/ai-sdk'
import { webSearchTool } from 'agents/websearch/ai-sdk'
import {
	asSchema,
	defaultSettingsMiddleware,
	generateText,
	type LanguageModel,
	type Tool,
	type ToolSet,
	tool,
	type UIMessage,
	wrapLanguageModel,
} from 'ai'
import { z } from 'zod'
import { type ResolvedStoredAttachment, resolveModelMessageAttachments } from './attachments'
import {
	ASYNC_TOOL_NAMES,
	AsyncToolStore,
	formatAsyncToolCompletion,
	makeAsyncToolEventFrame,
	resolveAsyncToolCall,
	toolDetachedConfig,
} from './async-tools'
import { withoutScreenshots } from './browser'
import { contextBlockKey, contextBlockVersions, seededBlockProvider } from './context-blocks'
import {
	buildVendorModel,
	ByokError,
	type ByokLeg,
	byokProviderOf,
	byokReasoningSettings,
	isDirectByokLeg,
	type OwnKeyLeg,
	resolveByokLeg,
	vendorModelId,
} from './byok'
import {
	approvalProblem,
	type CodeExecution,
	createCodeExecution,
	sandboxTool,
} from './code-execution'
import {
	answeredAsMiddleware,
	buildAIOptions,
	DEFAULT_GATEWAY_HEADERS,
	type GatewayMetadata,
	resolveGatewayId,
} from './gateway'
import { type ElicitationAnswer, ElicitationBroker } from './elicitation'
import { geminiFileSlicingMiddleware } from './google-file-slicing'
import { type GeminiLiveConnect, GeminiLiveSTT } from './google-live'
import { kitesurfTool } from './kitesurf'
import { mcpToolRefusalReason } from './mcp'
import {
	DELEGATE_TOOL_NAME,
	type LiveSocketConnect,
	type LiveToolDeclaration,
	LiveVoiceSession,
} from './live-voice-session'
import {
	applyInvokedSkillToTurnMessages,
	createReadToolOutputTool,
	createSkillTools,
} from './native-tools'
import { ByokTTS, byokTranscription, UtteranceSTT } from './speech'
import { type McpOwner, type McpToolDescriptor, mcpToolKey, proxiedMcpTools } from './subagent-mcp'
import {
	type ApprovalNeeded,
	MemberWorkflowRuns,
	type StartRunInput,
	WORKFLOW_BINDING,
} from './workflows/member-runs'
import { StepBoundaryFence, stepTurnKey } from './workflows/step-turns'
import { eventInput } from './workflows/triggers'

export type AgentUnavailableStatus = 'NOT_FOUND' | 'FORBIDDEN' | 'BAD_REQUEST' | 'CONFLICT'

/** A turn the agent may not run: unknown agent, no saved version, or the agent or its org suspended. */
class AgentUnavailableError extends Error {
	override name = 'AgentUnavailableError'
	readonly status: AgentUnavailableStatus
	constructor(message: string, status: AgentUnavailableStatus = 'BAD_REQUEST') {
		super(message)
		this.status = status
	}
}

/** The ledger refused the turn: suspended, out of credits, or a daily cap reached. The message is the notice. */
class SpendRefusedError extends AgentUnavailableError {
	override name = 'SpendRefusedError'
	readonly code: Refusal['code']
	constructor(refusal: Refusal) {
		super(
			refusal.message,
			refusal.code === 'org_suspended' || refusal.code === 'agent_suspended'
				? 'FORBIDDEN'
				: 'BAD_REQUEST',
		)
		this.code = refusal.code
	}
}

/**
 * Classifies whether a turn was started directly by a user (typed or spoken), by an API/MCP run,
 * or by a non-interactive trigger (schedule, submission, sub-agent tool call).
 */
export function turnOriginFor(input: {
	trigger?: string
	channel?: string
	voiceChannel?: string
}): TurnOrigin {
	if (input.channel === API_CHANNEL) {
		return 'api'
	}
	if (input.channel === API_EVENT_CHANNEL) return 'event'
	if (
		input.trigger === 'scheduled' ||
		input.trigger === 'submission' ||
		input.trigger === 'agent-tool'
	) {
		return 'event'
	}
	if (input.channel && input.voiceChannel && input.channel === input.voiceChannel) {
		return 'user'
	}
	return 'user'
}

/** Why an API run was refused before any model call. */
type RunRefusal =
	| { kind: 'refused'; code: Refusal['code']; message: string }
	| { kind: 'unavailable'; status: AgentUnavailableStatus; message: string }

/** What an API run returns over RPC. */
type AgentRunOutcome =
	| {
			ok: true
			result: {
				requestId: string
				status: string
				text: string
				outputJson: string | null
				model: string | null
				answeredBy: string | null
				fallback: boolean
				costMicroUsd: number
			}
	  }
	| ({ ok: false } & RunRefusal)

/** The refusal an error stands for, or undefined for an unexpected failure. */
function runRefusalOf(error: unknown): RunRefusal | undefined {
	if (error instanceof SpendRefusedError)
		return { kind: 'refused', code: error.code, message: error.message }
	if (error instanceof AgentUnavailableError)
		return { kind: 'unavailable', status: error.status, message: error.message }
	if (error instanceof ByokError)
		return { kind: 'unavailable', status: 'BAD_REQUEST', message: error.message }
	return undefined
}

/** Prices, markup, and selected model for one turn, read in beforeTurn; every charge in the turn uses them. */
interface TurnBilling {
	markupBps: number
	prices: Map<string, Record<string, number>>
	modelId: string
	/**
	 * Model ids resolved as BYOK legs this turn. Their steps are recorded (meter `byok_fee`, credential
	 * `byok`) at zero: the org's own provider or gateway bills them, hare does not.
	 */
	byokModelIds: Set<string>
	/** The turn's model runs on the org's own key, so neither the balance nor a spend cap gates it. */
	unbilled: boolean
	origin: TurnOrigin
}

/** Idle timeout after which an inactive voice call is ended automatically. */
const VOICE_IDLE_MS = 2 * 60 * 1000

/** What `beforeCallStart` settled for a call that has not started yet. */
interface CallSetup {
	sttModel?: string
	/** The org's decrypted key, until `createTranscriber` takes it. */
	byok?: ByokLeg
}

/** A voice call in progress: timing, idle timer, socket reference, and what it will be charged for. */
interface CallMeter {
	startedAt: number
	lastActivity: number
	/** Fixed for the call: its transcriber is never swapped, whatever is saved meanwhile. */
	sttModel: string
	/** Characters spoken per TTS model, since a saved change applies from the next reply. */
	ttsChars: Map<string, number>
	connection: Connection
	idleTimer: ReturnType<typeof setTimeout> | undefined
}

/** The catalog's voice price as micro-USD per `per` units of the meter, from its unit text. */
function voiceRate(price: Record<string, number> | undefined, kind: 'stt' | 'tts') {
	for (const [unit, micro] of Object.entries(price ?? {})) {
		if (kind === 'stt' && /minute/i.test(unit)) return { price: micro, per: 60 }
		if (kind === 'stt' && /second/i.test(unit)) return { price: micro, per: 1 }
		if (kind === 'tts' && /1k char/i.test(unit)) return { price: micro, per: 1_000 }
		if (kind === 'tts' && /char/i.test(unit)) return { price: micro, per: 1 }
	}
	return undefined
}

/** The schedule callback reminders run; platform schedules use others and stay out of the model's reach. */
const REMINDER_CALLBACK = 'runReminder'
const VOICE_CHANNEL = 'voice'
/** An isolated run that a schedule or webhook started. A channel is stored with its turn, so recovery keeps it. */
const API_EVENT_CHANNEL = 'api-event'

const isApiChannel = (channel: string | undefined) =>
	channel === API_CHANNEL || channel === API_EVENT_CHANNEL

type ReminderPayload = { description: string }

/** What a failed MCP tool call said. */
function toolErrorText(result: { content?: unknown }) {
	const [first] = (result.content ?? []) as Array<{ type: string; text?: string }>
	return (first?.type === 'text' && first.text) || 'Tool call failed'
}

/** The OAuth popup closes itself; the settings page learns the outcome from the MCP update broadcast. */
const OAUTH_DONE_PAGE =
	'<!doctype html><meta charset="utf-8"><title>Connected</title><p>Connected. You can close this window.</p><script>window.close()</script>'

/** The sign-in URL comes from the MCP server's own metadata: pass on https URLs only, never `javascript:`. */
function httpsOnly(url: string | null) {
	try {
		return url && new URL(url).protocol === 'https:' ? url : null
	} catch {
		return null
	}
}

/** Tool names Think adds for the workspace sandbox. */
const WORKSPACE_TOOL_NAMES = new Set([
	'read',
	'ls',
	'find',
	'grep',
	'write',
	'edit',
	'delete',
	'exec',
	'publish',
])

/** The line Think's capability block adds when workspace tools are in the turn's tool set. */
const WORKSPACE_CAPABILITY_LINE =
	'- You can inspect and edit the agent workspace using the available file tools.\n'

/** Switchable tools that go into the tool-search catalog when enabled. */
const CATALOG_TOOL_NAMES = new Set([
	'web_search',
	'web_fetch',
	'schedule_reminder',
	'list_reminders',
	'cancel_reminder',
	'browser',
	...WORKSPACE_TOOL_NAMES,
])

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return typeof (value as AsyncIterable<unknown> | null)?.[Symbol.asyncIterator] === 'function'
}

/** Schema defaults, for the moments before the agent's own definition has been read. */
const DEFAULTS = AgentDefinitionV1.parse({
	name: 'default',
	model: { id: UNSET_MODEL_ID },
	instructions: '',
})

/** One model call's routing: the model, its fallback, the effort each is sent, and the gateway metadata. */
export interface ModelSpec {
	id: string
	fallbackId?: string
	efforts: Record<string, EffortSetting>
	contextWindows?: Record<string, number | null>
	sampling?: ModelSampling
	providerOptions?: ModelProviderOptions
	requestTimeoutMs: number
	metadata: GatewayMetadata
	eventId?: string
	maxAttempts?: 1 | 2 | 3 | 4 | 5
	sessionAffinity?: string
	/** BYOK leg for the primary model, resolved fail-closed before the turn. */
	byok?: OwnKeyLeg
	/** BYOK leg for the fallback model, resolved fail-closed before the turn. */
	fallbackByok?: OwnKeyLeg
}

/**
 * Vendor-matched `providerOptions` for one model leg. Only the options belonging to the leg's provider
 * family are sent, null fields are omitted, and any `cloudflare` key is stripped so definitions cannot
 * change gateway routing or metadata.
 */
export function providerOptionsForLeg(
	modelId: string,
	providerOptions: ModelProviderOptions | undefined,
): Record<string, Record<string, string | number | boolean>> | undefined {
	if (!providerOptions) return undefined
	const provider = modelProviderOf(modelId)
	if (provider === 'anthropic') {
		const thinkingBudgetTokens = providerOptions.anthropic?.thinkingBudgetTokens
		return thinkingBudgetTokens !== null && thinkingBudgetTokens !== undefined
			? { anthropic: { thinkingBudgetTokens } }
			: undefined
	}
	if (provider === 'openai') {
		const openai: Record<string, string | number | boolean> = {}
		const parallelToolCalls = providerOptions.openai?.parallelToolCalls
		if (parallelToolCalls !== null && parallelToolCalls !== undefined) {
			openai.parallelToolCalls = parallelToolCalls
		}
		const textVerbosity = providerOptions.openai?.textVerbosity
		if (textVerbosity !== null && textVerbosity !== undefined) {
			openai.textVerbosity = textVerbosity
		}
		return Object.keys(openai).length > 0 ? { openai } : undefined
	}
	if (provider === 'google') {
		const thinkingBudget = providerOptions.google?.thinkingBudget
		return thinkingBudget !== null && thinkingBudget !== undefined
			? { google: { thinkingBudget } }
			: undefined
	}
	return undefined
}

type FallbackModel = ReturnType<typeof wrapLanguageModel>

/** A post-turn failure the user should be able to see, not just a swallowed console warning. */
type PostTurnErrorKind = 'compaction' | 'push' | 'hook'

/** Per-session compaction control: explicit `compact()` calls run now; append-triggered auto-compaction defers. */
interface CompactionControl {
	rawCompact: ThinkSession['compact']
	allowed: Set<symbol>
	background?: Promise<void>
}

interface PushNotification {
	title: string
	previewText: string | null
	url: string
}

/** Compaction summary model calls are bounded so a stuck provider cannot hold a Durable Object open. */
const COMPACTION_SUMMARY_TIMEOUT_MS = 25_000
const POST_TURN_COMPACTION_TIMEOUT_MS = 30_000
const POST_TURN_PUSH_TIMEOUT_MS = 10_000

const STREAM_PREAMBLE_PARTS = new Set([
	'stream-start',
	'response-metadata',
	'text-start',
	'reasoning-start',
	'reasoning-delta',
	'reasoning-end',
	'raw',
])

/**
 * Ends the last step's request, telling the model that its tools are gone. Without it a model still working
 * through a task calls the next tool anyway, and with no tools in the request the provider returns the call as
 * reply text (DeepSeek's `<｜DSML｜ calls>`). DeepSeek often ignores this in the system prompt, but not as the
 * last user message.
 */
const LAST_STEP_NOTE =
	'No more tools can run in this turn, so do not call one. Write your final reply now from the results above, in the format this conversation asks for. If something is still left to do, say what.'

/** Sent when the turn's outbound subrequest budget is spent so the reserved headroom finishes the reply cleanly. */
const BUDGET_EXHAUSTED_NOTE =
	'This turn has reached its outbound subrequest budget (remaining headroom is reserved for your final reply). Do not call any more tools; write your final answer now from the information already gathered, and note anything left unfinished.'

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === 'AbortError'
}

/**
 * Wraps a primary and fallback language model so that a primary stream failing or timing out
 * after `reasoning-delta` (before any `text-delta`, `tool-input-start`, `tool-call`, or non-error
 * `finish`) still falls back cleanly instead of committing on thinking tokens alone.
 */
export function withReasoningFallback(
	primary: FallbackModel,
	fallback: FallbackModel,
): FallbackModel {
	return {
		specificationVersion: primary.specificationVersion,
		provider: primary.provider,
		modelId: primary.modelId,
		supportedUrls: primary.supportedUrls,
		doGenerate(options) {
			return Promise.resolve(primary.doGenerate(options)).catch((error) => {
				if (isAbortError(error) || options.abortSignal?.aborted) throw error
				return fallback.doGenerate(options)
			})
		},
		async doStream(options) {
			let result: Awaited<ReturnType<FallbackModel['doStream']>>
			try {
				result = await primary.doStream(options)
			} catch (error) {
				if (isAbortError(error) || options.abortSignal?.aborted) throw error
				return await fallback.doStream(options)
			}
			const reader = result.stream.getReader()
			const preamble: unknown[] = []
			let committed = false
			try {
				for (;;) {
					const { done, value } = await reader.read()
					if (done) {
						committed = true
						break
					}
					if (value.type === 'error') {
						break
					}
					if (
						value.type === 'finish' &&
						(typeof value.finishReason === 'string'
							? value.finishReason === 'error'
							: value.finishReason.unified === 'error')
					) {
						break
					}
					preamble.push(value)
					if (!STREAM_PREAMBLE_PARTS.has(value.type)) {
						committed = true
						break
					}
				}
			} catch (error) {
				if (isAbortError(error) || options.abortSignal?.aborted) {
					await reader.cancel().catch(() => void 0)
					throw error
				}
			}
			if (!committed) {
				await reader.cancel().catch(() => void 0)
				if (options.abortSignal?.aborted) {
					throw options.abortSignal.reason ?? new DOMException('Aborted', 'AbortError')
				}
				return await fallback.doStream(options)
			}
			return {
				...result,
				stream: new ReadableStream({
					start(controller) {
						for (const part of preamble) controller.enqueue(part as never)
					},
					async pull(controller) {
						const { done, value } = await reader.read()
						if (done) controller.close()
						else controller.enqueue(value)
					},
					cancel(reason) {
						return reader.cancel(reason)
					},
				}),
			}
		},
	}
}

/** Formats timeout, rate-limit, and upstream gateway errors clearly while preserving other errors. */
export function formatModelChatError(error: unknown): unknown {
	if (error instanceof SpendRefusedError || error instanceof AgentUnavailableError) return error
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
	if (!message) return error
	if (/cf-aig-request-timeout|\b408\b|\b504\b|timed?\s*out|gateway timeout/i.test(message)) {
		return message.startsWith('The model timed out')
			? error
			: new Error(
					`The model timed out before answering (${message}). Try again or increase the request timeout.`,
				)
	}
	if (/\b429\b|rate.?limit|too many requests/i.test(message)) {
		return message.startsWith('The model provider rate-limited')
			? error
			: new Error(
					`The model provider rate-limited this request (${message}). Try again in a moment.`,
				)
	}
	if (
		/\b50[023]\b|bad gateway|service unavailable|ai gateway|upstream|provider.?error/i.test(message)
	) {
		return message.startsWith('The model provider returned an error')
			? error
			: new Error(`The model provider returned an error (${message}). Try again in a moment.`)
	}
	return error
}

interface Loaded {
	row: AgentTurnRow & { versionId: string; versionNumber: number }
	def: AgentDefinition
	/** The effort each of the definition's models is sent (L1, L2). */
	efforts: Record<string, EffortSetting>
	/** Context windows from `model_catalog` for clamping `maxOutputTokens` per leg. */
	contextWindows: Record<string, number | null>
}

export interface InlineWorkerConfig {
	name: string
	instructions: string
	modelId?: string
	toolsAllowlist: string[]
}

/** Applies inline worker overrides (instructions, model, least-privilege tools, depth-1 isolation). */
export function applyInlineWorkerOverrides(
	def: AgentDefinition,
	worker: InlineWorkerConfig,
): AgentDefinition {
	const allow = new Set(worker.toolsAllowlist)
	return {
		...def,
		instructions: worker.instructions,
		model: {
			...def.model,
			...(worker.modelId ? { id: worker.modelId as AgentDefinition['model']['id'] } : {}),
		},
		memory: {
			...def.memory,
			enabled: false,
		},
		tools: {
			...def.tools,
			toolSearch: allow.has('toolSearch'),
			webSearch: allow.has('webSearch'),
			webFetch: allow.has('webFetch'),
			reminders: allow.has('reminders'),
			historySearch: allow.has('historySearch'),
			workspace: allow.has('workspace'),
			codeExecution: allow.has('codeExecution'),
			browser: allow.has('browser'),
		},
		subAgents: {
			...def.subAgents,
			agents: [],
			workers: [],
		},
	}
}

/** Trusted identity persisted inside a sub-agent child facet's own SQLite table. */
interface SubAgentIdentity {
	subAgentId: string
	parentAgentId: string
	userId: string
	orgId: string
	inlineWorker?: InlineWorkerConfig
}

/** Envelope sent from parent to child on `runAgentTool`; never part of the model's `inputSchema`. */
interface SubAgentInput {
	__hareSubAgent: true
	task: string
	subAgentId: string
	parentAgentId: string
	userId: string
	orgId: string
	inlineWorker?: InlineWorkerConfig
}

function isSubAgentInput(value: unknown): value is SubAgentInput {
	if (!value || typeof value !== 'object') return false
	const v = value as Record<string, unknown>
	return (
		v.__hareSubAgent === true &&
		typeof v.task === 'string' &&
		typeof v.subAgentId === 'string' &&
		typeof v.parentAgentId === 'string' &&
		typeof v.userId === 'string' &&
		typeof v.orgId === 'string'
	)
}

function subAgentSlug(name: string, fallback: string) {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 40)
	return slug || fallback.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 24)
}

/**
 * Detached config for a background sub-agent. `onMilestones` is sent only when the entry opts in
 * (background mode and non-empty names); wait entries and empty names omit the field entirely.
 */
export function subAgentDetachedConfig(
	def: AgentDefinition,
	entry: {
		mode: SubAgentMode
		milestones?: { names: string[]; mode?: MilestoneMode }
	},
): {
	notify: true
	maxBudgetMs: number
	noProgressBudgetMs: number
	onMilestones?: { names: string[]; mode: MilestoneMode }
} {
	const names = entry.milestones?.names
	const onMilestones =
		entry.mode === 'background' && names && names.length > 0
			? { names, mode: entry.milestones?.mode ?? 'narrate' }
			: undefined
	return {
		notify: true,
		maxBudgetMs: def.subAgents.maxBudgetMs,
		noProgressBudgetMs: def.subAgents.noProgressBudgetMs,
		...(onMilestones && { onMilestones }),
	}
}

/** Set in an isolated run's instance once the run is stopped. */
const RUN_STOPPED_KEY = 'hare:run-stopped'
const RUN_STOPPED: AgentRunOutcome = {
	ok: false,
	kind: 'unavailable',
	status: 'BAD_REQUEST',
	message: 'This run was stopped.',
}

const VoiceThink = withVoice(Think)

/** Storage key of the context block versions the thread's prompt was last rendered from. */
const RENDERED_BLOCKS_KEY = 'hare:rendered-context-blocks'

export class HareChat extends VoiceThink<Env> {
	// A provider's context-window rejection compacts the thread and retries the turn.
	override classifyChatError = defaultContextOverflowClassifier
	// An interrupted turn (deploy, eviction) is retried within Think's default budget.
	override chatRecovery = true as const

	// Built per spoken reply, so a definition change applies from the next reply.
	override tts: TTSProvider = {
		synthesize: async (text, signal) => {
			const loaded = this.#loaded ?? (await this.#load())
			const { model, speaker } = loaded.def.voice.tts
			const leg = await this.#byokLeg(loaded.row.organizationId, model)
			const tts =
				leg.kind === 'byok'
					? new ByokTTS({ modelId: model, speaker, leg, fetch: this.speechFetch() })
					: new WorkersAITTS(this.getAIBinding(), { model, speaker })
			return tts.synthesize(text, signal)
		},
	}

	readonly #browser = this.#installBrowser()
	readonly #workflowRuns = new MemberWorkflowRuns({
		agent: this,
		env: this.env,
		onApprovalNeeded: (approval) => this.#notifyApproval(approval),
	})
	#loaded: Loaded | undefined
	/** Active voice calls, keyed by connection id. */
	#calls = new Map<string, CallMeter>()
	/** Active full-duplex Live Agent voice sessions, keyed by connection id. */
	#liveCalls = new Map<string, LiveVoiceSession>()
	/** In-flight `start_call` setups, keyed by connection id, buffering early audio/controls until ready. */
	#pendingLiveStarts = new Map<
		string,
		{ gen: number; audio: ArrayBuffer[]; pendingText: string[]; interrupted: boolean }
	>()
	/** Generation counter per connection id so an `end_call` during async setup cancels `start_call`. */
	#liveStartGen = new Map<string, number>()
	/** Calls being set up, keyed by connection id; removed when the call starts, fails to, or its socket closes. */
	#callSetups = new Map<string, CallSetup>()
	/** Prices and markup of each running turn, by request id. */
	#billing = new Map<string, TurnBilling>()
	/** Per-turn outbound subrequest budgets, keyed by request id. */
	#turnBudgets = new Map<string, SubrequestBudget>()
	/** Last completed turn's subrequest budget snapshot, for diagnostics and tests. */
	#lastBudgetSnapshot: SubrequestBudgetSnapshot | null = null
	/** DO SQLite vault holding full large tool outputs for `read_tool_output` across turns. */
	readonly #toolVault = sqlToolOutputVault(this.sql.bind(this))
	/** DO SQLite store for background (async) tool runs (`#706`). */
	readonly #asyncTools = new AsyncToolStore(this.sql.bind(this))
	/** Active in-memory abort controllers for running async tools, keyed by handleId. */
	#asyncToolAborts = new Map<string, AbortController>()
	/** Step-boundary fence preventing late async tool completions from racing workflow transitions. */
	readonly #stepFence = new StepBoundaryFence()
	/** Last BYOK resolution per model id, so the synchronous `getModel()` can fail closed. */
	#byokCache = new Map<string, ByokLeg>()
	/** Steps already charged, by `{turn}:{step}`, so the step gate does not count one twice. */
	#chargedSteps = new Set<string>()
	/** Turns that attached `TurnConfig.output`, keyed by requestId. */
	#structuredTurns = new Map<string, { wait: boolean }>()
	/** Keyed API runs in progress, so a retry sent meanwhile joins the first instead of racing it. */
	#keyedRuns = new Map<string, Promise<AgentRunOutcome>>()
	/** Connections whose call is still being set up. */
	#startingCalls = new Set<string>()
	#turnTableReady = false
	#filesTableReady = false
	#pendingEventsReady = false
	#compactionControls = new WeakMap<ThinkSession, CompactionControl>()
	#postTurnErrorsReady = false
	/** What tool search reaches this turn; replaced in beforeTurn before any tool runs. */
	#reachable: Record<string, Tool> = {}
	/** The last tool built under each name, so call_tool renders its output as that tool would. */
	#renderers = new Map<string, Tool>()
	/** The code-run approval or rejection in progress; the next one waits, so each sees the last one's outcome. */
	#codeDecision: Promise<unknown> = Promise.resolve()
	/** The MCP reconcile in progress; the next one waits for it. */
	#mcpSync: Promise<void> = Promise.resolve()
	#mcpSecretStateReady = false
	/** The context block sync in progress; the next one waits for it. */
	#blockSync: Promise<void> = Promise.resolve()
	/** The definition settings each declared context block was built from, by label. */
	#blockVersions = new Map<string, string>()
	/** The running turn's step limit; a version saved meanwhile applies from the next turn. */
	#turnMaxSteps: number | undefined
	/** Each server's `elicitation` setting, as of the last MCP sync. */
	#elicitationModes = new Map<string, McpElicitationMode>()
	#elicitations = new ElicitationBroker({
		canPrompt: () => !this.getConnections(ELICITATION_CLIENT_PARAM)[Symbol.iterator]().next().done,
		publish: (pending) => {
			const frame = JSON.stringify({ type: ELICITATION_FRAME, pending })
			for (const connection of this.getConnections(ELICITATION_CLIENT_PARAM)) {
				connection.send(frame)
			}
		},
	})
	/** Cached identity when this instance runs as a sub-agent child facet. */
	#subAgentIdentity: SubAgentIdentity | undefined
	#subAgentTableReady = false
	/** In a sub-agent facet: this turn's MCP tools, served by the sub-agent's own member instance. */
	#proxiedMcp: { descriptors: McpToolDescriptor[]; tools: ToolSet } = { descriptors: [], tools: {} }
	/** Loaded summaries of declared sub-agents for a top-level parent. */
	#subAgents = new Map<string, SubAgentSummary>()
	/** Cached OTLP tracing instance and its config key, recreated only when tracing settings change. */
	#tracingKey: string | null = null
	#tracingInstance: OTLPTracing | undefined = undefined
	/** Why API runs were refused, by request id, until `runAgentTurn` answers with it. */
	#runRefusals = new Map<string, RunRefusal>()
	/** Tool calls not yet added to the org's `agent_runs`, by request id. */
	#toolCounts = new Map<string, RunToolCount[]>()
	/** The last write to `agent_runs`; the next one waits, so a run never closes before it opens. */
	#runLog: Promise<void> = Promise.resolve()

	constructor(...args: ConstructorParameters<typeof VoiceThink<Env>>) {
		super(...args)
		const voiceOnMessage = this.onMessage.bind(this)
		this.onMessage = (connection, message) => {
			const live = this.#liveCalls.get(connection.id)
			if (live) {
				if (message instanceof ArrayBuffer) {
					live.sendAudio(message)
					return
				}
				if (typeof message === 'string') {
					const parsed = parseVoiceControl(message)
					if (parsed) {
						switch (parsed.type) {
							case 'hello':
							case 'start_of_speech':
							case 'end_of_speech':
								return
							case 'end_call':
								this.#liveStartGen.set(
									connection.id,
									(this.#liveStartGen.get(connection.id) ?? 0) + 1,
								)
								void this.#endLiveCall(connection.id)
								return
							case 'interrupt':
								live.interrupt()
								return
							case 'text_message':
								if (typeof parsed.text === 'string') live.sendText(parsed.text)
								return
						}
					}
				}
				return voiceOnMessage(connection, message)
			}
			if (typeof message === 'string') {
				const parsed = parseVoiceControl(message)
				if (parsed?.type === 'start_call') {
					if (this.#loaded?.def.voice.mode === 'pipeline') {
						return voiceOnMessage(connection, message)
					}
					const gen = (this.#liveStartGen.get(connection.id) ?? 0) + 1
					this.#liveStartGen.set(connection.id, gen)
					this.#pendingLiveStarts.set(connection.id, {
						gen,
						audio: [],
						pendingText: [],
						interrupted: false,
					})
					void this.#handleStartCallMessage(connection, message, gen, voiceOnMessage)
					return
				}
				if (parsed?.type === 'end_call') {
					this.#liveStartGen.set(connection.id, (this.#liveStartGen.get(connection.id) ?? 0) + 1)
					if (this.#pendingLiveStarts.delete(connection.id)) return
				}
			}
			const pending = this.#pendingLiveStarts.get(connection.id)
			if (pending) {
				if (message instanceof ArrayBuffer) {
					if (pending.audio.length < 250) pending.audio.push(message.slice(0))
					return
				}
				if (typeof message === 'string') {
					const parsed = parseVoiceControl(message)
					if (parsed) {
						switch (parsed.type) {
							case 'hello':
							case 'start_of_speech':
							case 'end_of_speech':
								return
							case 'interrupt':
								pending.interrupted = true
								return
							case 'text_message':
								if (typeof parsed.text === 'string' && pending.pendingText.length < 20) {
									pending.pendingText.push(parsed.text)
								}
								return
						}
					}
				}
			}
			return voiceOnMessage(connection, message)
		}
	}

	#ensureSubAgentTable() {
		if (this.#subAgentTableReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_sub_agent (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			sub_agent_id TEXT NOT NULL,
			parent_agent_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			org_id TEXT NOT NULL)`
		this.sql`CREATE TABLE IF NOT EXISTS hare_sub_agent_inline (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			config_json TEXT NOT NULL)`
		this.sql`CREATE TABLE IF NOT EXISTS hare_sub_agent_budget (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			spawns INTEGER NOT NULL DEFAULT 0)`
		this.#subAgentTableReady = true
	}

	#consumeSubAgentSpawns(count: number, maxSpawns: number): { allowed: boolean; used: number } {
		this.#ensureSubAgentTable()
		const [row] = this.sql<{
			spawns: number
		}>`SELECT spawns FROM hare_sub_agent_budget WHERE id = 1`
		const used = row?.spawns ?? 0
		if (maxSpawns > 0 && used + count > maxSpawns) {
			return { allowed: false, used }
		}
		const next = used + count
		this.sql`INSERT OR REPLACE INTO hare_sub_agent_budget (id, spawns) VALUES (1, ${next})`
		return { allowed: true, used: next }
	}

	#readSubAgentIdentity(): SubAgentIdentity | undefined {
		if (this.#subAgentIdentity) return this.#subAgentIdentity
		if (this.parentPath.length === 0) return undefined
		this.#ensureSubAgentTable()
		const [row] = this.sql<SubAgentIdentity>`SELECT sub_agent_id AS subAgentId,
			parent_agent_id AS parentAgentId, user_id AS userId, org_id AS orgId
			FROM hare_sub_agent WHERE id = 1`
		if (!row) return undefined
		const [inlineRow] = this.sql<{ configJson: string }>`SELECT config_json AS configJson
			FROM hare_sub_agent_inline WHERE id = 1`
		let inlineWorker: InlineWorkerConfig | undefined
		if (inlineRow?.configJson) {
			try {
				inlineWorker = JSON.parse(inlineRow.configJson) as InlineWorkerConfig
			} catch {
				// Ignore malformed inline config
			}
		}
		const resolved: SubAgentIdentity = { ...row, ...(inlineWorker && { inlineWorker }) }
		this.#subAgentIdentity = resolved
		return resolved
	}

	/**
	 * Top-level instances are `{agentId}.{userId}`. Sub-agent child facets read the trusted identity
	 * persisted on `startAgentToolRun`, so every turn still resolves the sub-agent, parent, user and org.
	 */
	#identity(): {
		agentId: string
		userId: string
		parentAgentId?: string
		orgId?: string
		inlineWorker?: InlineWorkerConfig
	} {
		const sub = this.#readSubAgentIdentity()
		if (sub) {
			return {
				agentId: sub.subAgentId,
				userId: sub.userId,
				parentAgentId: sub.parentAgentId,
				orgId: sub.orgId,
				inlineWorker: sub.inlineWorker,
			}
		}
		const dot = this.name.lastIndexOf('.')
		if (dot <= 0) throw new AgentUnavailableError('Not a HareChat instance name')
		const left = this.name.slice(0, dot)
		const userId = this.name.slice(dot + 1)
		const apiMarker = left.indexOf('.api:')
		const agentId = apiMarker > 0 ? left.slice(0, apiMarker) : left
		return { agentId, userId }
	}

	/** Captures the parent-bound identity before starting a sub-agent run. */
	override async startAgentToolRun(
		input: unknown,
		options: { runId: string; signal?: AbortSignal; eventDelivery?: 'full' | 'terminal' },
	): Promise<AgentToolRunInspection> {
		if (isSubAgentInput(input)) {
			this.#ensureSubAgentTable()
			this
				.sql`INSERT OR REPLACE INTO hare_sub_agent (id, sub_agent_id, parent_agent_id, user_id, org_id)
				VALUES (1, ${input.subAgentId}, ${input.parentAgentId}, ${input.userId}, ${input.orgId})`
			if (input.inlineWorker) {
				this.sql`INSERT OR REPLACE INTO hare_sub_agent_inline (id, config_json)
					VALUES (1, ${JSON.stringify(input.inlineWorker)})`
			}
			this.#subAgentIdentity = {
				subAgentId: input.subAgentId,
				parentAgentId: input.parentAgentId,
				userId: input.userId,
				orgId: input.orgId,
				...(input.inlineWorker && { inlineWorker: input.inlineWorker }),
			}
		}
		return super.startAgentToolRun(input, options)
	}

	/** Unwraps the parent's sub-agent envelope so the child model sees only the delegated task text. */
	protected override formatAgentToolInput(input: unknown): UIMessage {
		if (isSubAgentInput(input)) {
			return {
				id: crypto.randomUUID(),
				role: 'user',
				parts: [{ type: 'text', text: input.task }],
			}
		}
		return super.formatAgentToolInput(input)
	}

	/** Clear completion and budget give-up notices injected into the parent thread by `detached.notify`. */
	protected override formatDetachedCompletion(
		run: AgentToolRunInfo,
		result: AgentToolLifecycleResult,
	): string {
		const name = run.display?.name ?? run.agentType
		if (result.status === 'interrupted' && result.reason === 'budget-exceeded') {
			return `Background sub-agent "${name}" (run ${run.runId}) gave up after reaching its time budget and was stopped.`
		}
		if (result.status === 'completed') {
			return result.summary
				? `Background sub-agent "${name}" (run ${run.runId}) finished:\n\n${result.summary}`
				: `Background sub-agent "${name}" (run ${run.runId}) finished successfully.`
		}
		if (result.status === 'error') {
			return `Background sub-agent "${name}" (run ${run.runId}) failed${result.error ? `: ${result.error}` : '.'}`
		}
		return super.formatDetachedCompletion(run, result)
	}

	/** Reads the active version from D1; parses the definition only when the version changed. */
	async #load(): Promise<Loaded> {
		const db = createDb(this.env.DB)
		const identity = this.#identity()
		const row = await loadAgentTurn(db, identity.agentId)
		if (!row) throw new AgentUnavailableError('This agent does not exist', 'NOT_FOUND')
		if (identity.orgId && row.organizationId !== identity.orgId)
			throw new AgentUnavailableError('Sub-agent belongs to a different organization', 'NOT_FOUND')
		if (row.blocked) throw new AgentUnavailableError(row.blocked.message, 'FORBIDDEN')
		// An open socket, a schedule, a reminder or a webhook outlives the membership it was started under.
		const role = await memberRoleForOrg(db, {
			organizationId: row.organizationId,
			userId: identity.userId,
		})
		if (role === null)
			throw new AgentUnavailableError('Not a member of this organization.', 'FORBIDDEN')
		if (!row.versionId || row.versionNumber === null)
			throw new AgentUnavailableError('This agent has no saved version')
		const baseDef =
			this.#loaded?.row.versionId === row.versionId
				? this.#loaded.def
				: parseDefinition(row.definition)
		const def = identity.inlineWorker
			? applyInlineWorkerOverrides(baseDef, identity.inlineWorker)
			: baseDef
		const { id, fallbackId } = def.model
		const catalog = await catalogEfforts(db, [id, fallbackId])
		const primaryEffort = effectiveEffort(
			{ model: { id, reasoningEffort: def.model.reasoningEffort } },
			catalog,
		)
		const fallbackEffort =
			fallbackId === id
				? primaryEffort
				: effectiveFallbackEffort(
						{ model: { id, fallbackId, reasoningEffort: def.model.reasoningEffort } },
						catalog,
					)
		const windowOf = (model: string) => catalog.find((c) => c.id === model)?.contextWindow ?? null
		const loaded: Loaded = {
			row: { ...row, versionId: row.versionId, versionNumber: row.versionNumber },
			def,
			efforts: { [fallbackId]: fallbackEffort, [id]: primaryEffort },
			contextWindows: { [fallbackId]: windowOf(fallbackId), [id]: windowOf(id) },
		}
		if (!identity.parentAgentId && def.subAgents.agents.length > 0) {
			const summaries = await loadSubAgentSummaries(
				db,
				def.subAgents.agents.map((a) => a.agentId),
			)
			this.#subAgents = new Map(summaries.map((s) => [s.agentId, s]))
		} else {
			this.#subAgents.clear()
		}
		this.#loaded = loaded
		this.#applyRuntimeSettings(def)
		return loaded
	}

	/** The current definition, or null when the agent may not run; never throws. */
	async #peek(): Promise<AgentDefinition | null> {
		try {
			return (await this.#load()).def
		} catch {
			return null
		}
	}

	/** Settings Think reads from instance properties or the session. */
	#applyRuntimeSettings(def: AgentDefinition) {
		// Read as each message arrives, so a change applies to the next one (L6).
		const concurrency = def.loop.messageConcurrency
		this.messageConcurrency = concurrency === 'debounce' ? { strategy: 'debounce' } : concurrency
		this.maxSteps = def.loop.maxSteps ?? 10
		this.sendReasoning = def.loop.sendReasoning
		this.mediaEviction = def.session.mediaEviction
		this.chatStreamStallTimeoutMs = def.loop.stallTimeoutMs
		this.maxConcurrentAgentTools = def.subAgents.maxConcurrent
		// Both overflow layers compact through the session's compaction function, so the kill switch
		// leaves them unset and a thread can then overflow the model.
		const compaction = effectiveCompaction(def.session)
		this.contextOverflow = compaction.enabled
			? {
					reactive: true,
					...(compaction.overflowGuardTokens !== null && {
						// Think fires at `headroom` (0.9 by default) of the limit; 1 makes it the number Settings shows.
						proactive: { maxInputTokens: compaction.overflowGuardTokens, headroom: 1 },
					}),
				}
			: undefined
		if (this.session) this.#applySessionCompaction(this.session, def)
		this.#applyTracing(def)
	}

	#tracingState(def: AgentDefinition): {
		source: 'none' | 'endpoint' | 'binding'
		exporter?: OTLPSink
		target?: string
	} {
		if (!def.tracing.enabled) return { source: 'none' }
		if (def.tracing.endpoint && this.#otlpProblem(def.tracing.endpoint) === null) {
			const endpoint = def.tracing.endpoint
			return {
				source: 'endpoint',
				target: endpoint,
				exporter: {
					ingest: (payload) =>
						fetch(endpoint, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify(payload),
							redirect: 'manual',
						}),
				},
			}
		}
		const binding = (this.env as Env & { OTLP?: OTLPSink }).OTLP
		if (binding) return { source: 'binding', target: 'binding', exporter: binding }
		return { source: 'none' }
	}

	#applyTracing(def: AgentDefinition) {
		this.storeMessages = def.tracing.content
		this.storeTools = def.tracing.content
		const state = this.#tracingState(def)
		if (state.source === 'none' || !state.exporter) {
			this.#tracingKey = null
			this.#tracingInstance = undefined
			this.tracing = undefined
			return
		}
		const { agentId } = this.#identity()
		const conversationId = this.ctx.id.toString()
		const key = `${state.source}:${state.target}:${def.tracing.content}:${agentId}:${def.name}:${conversationId}`
		if (this.#tracingKey !== key) {
			this.#tracingInstance = otlpTracing({
				exporter: state.exporter,
				content: def.tracing.content,
				agentId,
				agentName: def.name,
				conversationId,
			})
			this.#tracingKey = key
			this.tracing = this.#tracingInstance
		}
	}

	/** Attached to every gateway log entry; omits null keys and stays within the 10-key limit. */
	#gatewayMetadata(
		turn: string | null,
		origin?: TurnOrigin,
		credential: 'credits' | 'byok' = 'credits',
	): GatewayMetadata {
		const { agentId, userId } = this.#identity()
		const org = this.#loaded?.row.organizationId
		return {
			...(org && { org }),
			agent: agentId,
			user: userId,
			...(turn && { turn }),
			env: this.env.HARE_ENV,
			...(origin && { origin }),
			credential,
		}
	}

	/** The BYOK leg for `modelId` on the org's stored key; throws a `ByokError` when that key is unusable. */
	#byokLeg(orgId: string, modelId: string): Promise<ByokLeg> {
		return resolveByokLeg(modelId, (provider) =>
			getOrgProviderKeyForRequest(createDb(this.env.DB), {
				organizationId: orgId,
				provider,
				kek: this.env.BYOK_KEK ?? this.env.WEBHOOK_KEK ?? '',
			}),
		)
	}

	/**
	 * Resolves BYOK legs for `modelIds` against the org's stored keys, fail-closed: once an org
	 * has a key for a provider, a missing, revoked, or invalid key throws a `ByokError` before
	 * any model call, so the turn never falls through to Unified Billing credits. An org with
	 * no stored key for a provider runs on credits, as before.
	 */
	async #resolveByokLegs(
		orgId: string,
		modelIds: readonly string[],
	): Promise<Map<string, ByokLeg>> {
		const db = createDb(this.env.DB)
		const resolved = new Map<string, ByokLeg>()
		for (const id of modelIds) {
			const provider = byokProviderOf(id)
			if (!provider) {
				resolved.set(id, { kind: 'credits' })
				this.#byokCache.set(id, { kind: 'credits' })
				continue
			}
			const stored = await getOrgProviderKey(db, { organizationId: orgId, provider })
			if (!stored) {
				resolved.set(id, { kind: 'credits' })
				this.#byokCache.set(id, { kind: 'credits' })
				continue
			}
			const leg = await this.#byokLeg(orgId, id)
			resolved.set(id, leg)
			this.#byokCache.set(id, leg)
		}
		return resolved
	}

	/**
	 * Whether the agent's chat model runs on the org's own provider key or gateway, so hare bills nothing
	 * for its turns. A stored key that cannot be used throws a `ByokError`, as it would in the turn.
	 */
	async #runsOnOwnKey(loaded: Loaded): Promise<boolean> {
		const { id } = loaded.def.model
		return (await this.#resolveByokLegs(loaded.row.organizationId, [id])).get(id)?.kind === 'byok'
	}

	/** The BYOK leg for `id` from the last async resolution, or undefined when not resolved. */
	#cachedByok(id: string): ModelSpec['byok'] | undefined {
		const leg = this.#byokCache.get(id)
		return leg?.kind === 'byok' ? leg : undefined
	}

	#spec(
		model: string,
		turn: string | null,
		withFallback: boolean,
		origin?: TurnOrigin,
		byok?: ModelSpec['byok'],
		fallbackByok?: ModelSpec['byok'],
	): ModelSpec {
		const def = this.#loaded?.def ?? DEFAULTS
		const fallbackId = withFallback ? def.model.fallbackId : undefined
		const hasFallback = Boolean(fallbackId && fallbackId !== model)
		return {
			id: model,
			...(fallbackId && { fallbackId }),
			efforts: this.#loaded?.efforts ?? {},
			contextWindows: this.#loaded?.contextWindows ?? {},
			sampling: def.model.sampling,
			providerOptions: def.model.providerOptions,
			requestTimeoutMs: def.model.requestTimeoutMs,
			metadata: this.#gatewayMetadata(turn, origin, byok ? 'byok' : 'credits'),
			...(turn && { eventId: turn }),
			// Pin gateway retries to 1 attempt when Hare's fallback chain handles failover.
			...(hasFallback && { maxAttempts: 1 }),
			...(def.model.sessionAffinity && { sessionAffinity: this.sessionAffinity }),
			...(byok && { byok }),
			...(fallbackByok && { fallbackByok }),
		}
	}

	/** Creates the provider-native model for one leg, through the named AI Gateway. */
	protected createModel(spec: ModelSpec, id: string): Exclude<LanguageModel, string> {
		const byok = id === spec.id ? spec.byok : spec.fallbackByok
		const ai = createAI(
			buildAIOptions({
				binding: this.getAIBinding(),
				env: this.env,
				gatewayId: byok?.gatewayId,
				requestTimeoutMs: spec.requestTimeoutMs,
				// Per leg: a credits model may fall back to one on the org's own key, whose cost is not hare's.
				metadata: { ...spec.metadata, credential: byok ? 'byok' : 'credits' },
				eventId: spec.eventId,
				maxAttempts: spec.maxAttempts,
			}),
		)
		if (byok) {
			// BYOK legs are vendor model objects with `vendorKey: "request"`: the org's key
			// rides the request itself, ahead of Unified Billing in the gateway's credential order.
			const vendor = buildVendorModel({ modelId: id, leg: byok })
			if (isDirectByokLeg(byok)) return vendor
			return ai(vendor, {
				headers: DEFAULT_GATEWAY_HEADERS,
				vendorKey: 'request',
				...(spec.sessionAffinity && { sessionAffinity: spec.sessionAffinity }),
			})
		}
		const effort = spec.efforts[id] ?? PROVIDER_DEFAULT
		return ai(id as CloudflareLanguageModelId, {
			headers: DEFAULT_GATEWAY_HEADERS,
			...(spec.sessionAffinity && { sessionAffinity: spec.sessionAffinity }),
			// The option's type lists low, medium and high, but any level is sent as `reasoning_effort`.
			...(effort !== PROVIDER_DEFAULT && {
				reasoningEffort: (effort === 'none' ? null : effort) as ModelOptions['reasoningEffort'],
			}),
		})
	}

	/**
	 * The language model for a spec, through the named AI Gateway. A provider that has not started answering
	 * within `requestTimeoutMs` fails the call, and a call that fails before any output is answered by the
	 * fallback model (L4). Each model is sent its own effective effort; `provider-default` sends none (L1, L2).
	 * A credits leg sends it as `ModelOptions.reasoningEffort`, a BYOK leg as the AI SDK `reasoning` call option.
	 * Sampling and vendor-matched provider options are applied per leg through `defaultSettingsMiddleware`.
	 * A `google/*` leg also reads each file's slicing controls.
	 */
	protected languageModel(spec: ModelSpec): LanguageModel {
		const legModel = (id: string): FallbackModel => {
			const raw = this.createModel(spec, id)
			const legEff = effectiveSampling({
				modelId: id,
				contextWindow: spec.contextWindows?.[id] ?? null,
				sampling: spec.sampling,
			})
			const byok = id === spec.id ? spec.byok : spec.fallbackByok
			const effort = byok
				? byokReasoningSettings({
						provider: byok.provider,
						effort: spec.efforts[id] ?? PROVIDER_DEFAULT,
					})
				: {}
			const legOptions = providerOptionsForLeg(id, spec.providerOptions)
			const providerOptions = effort.providerOptions
				? { ...legOptions, openai: { ...legOptions?.openai, ...effort.providerOptions.openai } }
				: legOptions
			const settings = {
				...legEff.settings,
				...(effort.reasoning && { reasoning: effort.reasoning }),
				...(providerOptions && { providerOptions }),
			}
			return wrapLanguageModel({
				model: raw,
				middleware: [
					defaultSettingsMiddleware({ settings }),
					...(modelProviderOf(id) === 'google' ? [geminiFileSlicingMiddleware] : []),
					...(byok ? [answeredAsMiddleware(id)] : []),
				],
			})
		}
		const primaryModel = legModel(spec.id)
		const { id, fallbackId } = spec
		if (!fallbackId || fallbackId === id) return primaryModel
		// A BYOK primary fails closed: a missing/revoked/invalid key already threw at resolution,
		// and a provider failure surfaces instead of silently billing Unified Billing credits.
		if (spec.byok) return primaryModel
		return withReasoningFallback(primaryModel, legModel(fallbackId))
	}

	override getModel(): LanguageModel {
		const def = this.#loaded?.def ?? DEFAULTS
		// `beforeTurn` resolves BYOK legs first; this sync path only reuses that resolution.
		// With no resolution yet, run on credits (the pre-BYOK default).
		return this.languageModel(
			this.#spec(
				def.model.id,
				null,
				true,
				undefined,
				this.#cachedByok(def.model.id),
				this.#cachedByok(def.model.fallbackId),
			),
		)
	}

	override getGateway() {
		const def = this.#loaded?.def ?? DEFAULTS
		const gatewayId = resolveGatewayId(this.env, this.#cachedByok(def.model.id)?.gatewayId)
		if (!gatewayId) return undefined
		return { id: gatewayId, metadata: this.#gatewayMetadata(null) }
	}

	/** Default timezone for wall-clock schedules, following the active definition. */
	override async getDefaultTimezone() {
		return (await this.#load()).def.timezone
	}

	/** Speech-to-text for a new call, on the model `beforeCallStart` settled. */
	override createTranscriber(connection: Connection): Transcriber | null {
		const def = this.#loaded?.def ?? DEFAULTS
		const setup = this.#callSetups.get(connection.id)
		const model = setup?.sttModel ?? def.voice.stt.model
		const options = { keyterms: [...def.voice.keyterms] }
		const provider = byokProviderOf(model)
		if (provider) {
			const leg = setup?.byok
			if (leg?.kind !== 'byok') throw new ByokError(provider, 'missing')
			// Used once: from here only the transcriber holds the plaintext key.
			delete setup?.byok
			if (byokSpeechApi({ kind: 'stt', modelId: model, baseUrl: leg.baseUrl }) === 'google-live') {
				if (!leg.apiKey) throw new ByokError(provider, 'missing')
				return new GeminiLiveSTT({
					...options,
					apiKey: leg.apiKey,
					model: vendorModelId(model),
					baseUrl: leg.baseUrl,
					connect: this.geminiLiveConnect(),
				})
			}
			return new UtteranceSTT({
				...options,
				modelId: model,
				model: byokTranscription({ modelId: model, leg, fetch: this.speechFetch() }),
			})
		}
		const ai = this.getAIBinding()
		if (model === DEFAULT_STT_MODEL_ID) return new WorkersAIFluxSTT(ai, options)
		if (model === NOVA3_STT_MODEL_ID) return new WorkersAINova3STT(ai, options)
		// Whisper and the like transcribe recordings, not streams.
		return new UtteranceSTT({
			...options,
			modelId: model,
			model: createAI({ binding: ai }).transcription(model as `@cf/${string}`),
		})
	}

	/** Seam for the HTTP speech APIs so tests can play the provider; undefined uses the global `fetch`. */
	protected speechFetch(): typeof fetch | undefined {
		return undefined
	}

	/** Gemini Live socket seam so tests can play the server; undefined uses the real one. */
	protected geminiLiveConnect(): GeminiLiveConnect | undefined {
		return undefined
	}

	/** Full-duplex live voice socket seam so tests can play Google/OpenAI; undefined uses the real one. */
	protected liveSocketConnect(): LiveSocketConnect | undefined {
		return undefined
	}

	#takePendingLiveStart(connectionId: string, gen: number) {
		const pending = this.#pendingLiveStarts.get(connectionId)
		if (!pending || pending.gen !== gen) return undefined
		this.#pendingLiveStarts.delete(connectionId)
		return pending
	}

	async #handleStartCallMessage(
		connection: Connection,
		rawMessage: string,
		gen: number,
		fallback: (connection: Connection, message: string | ArrayBuffer) => void | Promise<void>,
	): Promise<void> {
		let loaded: Loaded
		try {
			loaded = await this.#load()
		} catch {
			const pending = this.#takePendingLiveStart(connection.id, gen)
			if (this.#liveStartGen.get(connection.id) !== gen) return
			await fallback(connection, rawMessage)
			if (pending && this.#liveStartGen.get(connection.id) === gen) {
				for (const chunk of pending.audio) await fallback(connection, chunk)
			}
			return
		}
		if (this.#liveStartGen.get(connection.id) !== gen) {
			this.#takePendingLiveStart(connection.id, gen)
			return
		}
		if (loaded.def.voice.mode === 'pipeline') {
			const pending = this.#takePendingLiveStart(connection.id, gen)
			await fallback(connection, rawMessage)
			if (pending && this.#liveStartGen.get(connection.id) === gen) {
				for (const chunk of pending.audio) await fallback(connection, chunk)
			}
			return
		}
		try {
			await this.#startLiveCall(connection, loaded, gen)
		} finally {
			this.#takePendingLiveStart(connection.id, gen)
		}
	}

	async #startLiveCall(connection: Connection, loaded: Loaded, gen: number): Promise<void> {
		if (this.#readSubAgentIdentity()) {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: 'Voice is disabled for sub-agents',
					retryable: false,
				}),
			)
			return
		}
		if (!loaded.def.voice.enabled || !loaded.row.voiceEnabled) {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: !loaded.def.voice.enabled
						? 'Voice is disabled for this agent'
						: 'Voice is disabled for this organization',
					retryable: false,
				}),
			)
			return
		}
		if ((await this.#gate(loaded, 'user')).action === 'refuse') {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: 'Call refused by billing limit',
					retryable: false,
				}),
			)
			return
		}
		const { mode, live, turnInstructions } = loaded.def.voice
		if (mode === 'pipeline') return
		let leg: ByokLeg
		try {
			leg = await this.#byokLeg(loaded.row.organizationId, live.model)
		} catch (error) {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: error instanceof Error ? error.message : 'Live voice key error',
					retryable: false,
				}),
			)
			return
		}
		if (leg.kind !== 'byok') {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: `Live voice model ${live.model} requires a BYOK provider key.`,
					retryable: false,
				}),
			)
			return
		}
		const api = byokLiveApi({ modelId: live.model, baseUrl: leg.baseUrl })
		if (!api) {
			connection.send(
				JSON.stringify({
					type: 'error',
					message: `Live voice model ${live.model} is not supported.`,
					retryable: false,
				}),
			)
			return
		}
		const tools = await this.#buildLiveTools(mode)
		if (this.#liveStartGen.get(connection.id) !== gen) return
		const baseInstructions = [loaded.def.instructions, turnInstructions]
			.filter(Boolean)
			.join('\n\n')
		const instructions =
			mode === 'dual'
				? [baseInstructions, live.dual.delegationInstructions].filter(Boolean).join('\n\n')
				: baseInstructions
		const call: CallMeter = {
			startedAt: Date.now(),
			lastActivity: Date.now(),
			sttModel: live.model,
			ttsChars: new Map(),
			connection,
			idleTimer: undefined,
		}
		this.#calls.set(connection.id, call)
		this.#touchCall(call)

		let transcriptQueue: Promise<void> = Promise.resolve()
		const session = new LiveVoiceSession({
			api,
			model: vendorModelId(live.model),
			speaker: live.speaker,
			instructions,
			leg,
			connection,
			tools,
			vad: live.vad,
			transcription: live.transcription,
			connect: this.liveSocketConnect(),
			onActivity: () => {
				const active = this.#calls.get(connection.id)
				if (active) this.#touchCall(active)
			},
			onTranscriptCommit: (role, text) => {
				// Think's session is the only history: persist spoken live turns into the thread in order.
				transcriptQueue = transcriptQueue
					.then(() =>
						this.addMessages([
							{
								id: crypto.randomUUID(),
								role,
								parts: [{ type: 'text', text }],
							},
						]),
					)
					.catch((error: unknown) =>
						console.error('Saving live voice transcript to Think session failed', error),
					)
			},
			onToolCall: async (name, args, signal) => {
				const active = this.#calls.get(connection.id)
				if (active) this.#touchCall(active)
				if (mode === 'dual' && name === DELEGATE_TOOL_NAME) {
					const task = typeof args.task === 'string' ? args.task : JSON.stringify(args)
					const thinkSignal = AbortSignal.any([
						signal,
						AbortSignal.timeout(live.dual.thinkTimeoutMs),
					])
					let text = ''
					for await (const delta of streamTurnText((callback) =>
						this.runTurn({
							mode: 'stream',
							input: task,
							channel: VOICE_CHANNEL,
							callback,
							signal: thinkSignal,
						}),
					)) {
						text += delta
					}
					const spoken = (loaded.def.voice.plainSpeech ? speakable(text) : text) ?? text
					return { answer: spoken || 'Done.' }
				}
				const found = this.getTools()[name]
				if (!found?.execute) return { error: `Unknown tool: ${name}` }
				return found.execute(args as never, {
					toolCallId: `live-${Date.now()}`,
					messages: [],
					abortSignal: signal,
					context: undefined as never,
				})
			},
			onFatalError: () => {
				void this.#endLiveCall(connection.id)
			},
		})
		// A setup that fails at once (no key, bad base URL) ends the session, and its call, inside the constructor:
		// registering it now would leave a dead session answering this connection's messages until it closes.
		if (session.ended) return
		this.#liveCalls.set(connection.id, session)
		const pending = this.#takePendingLiveStart(connection.id, gen)
		if (pending) {
			for (const chunk of pending.audio) session.sendAudio(chunk)
			for (const text of pending.pendingText) session.sendText(text)
			if (pending.interrupted) session.interrupt()
		}
	}

	async #buildLiveTools(mode: 'live' | 'dual'): Promise<LiveToolDeclaration[]> {
		if (mode === 'dual') {
			return [
				{
					name: DELEGATE_TOOL_NAME,
					description:
						'Delegate complex reasoning, multi-step tasks, or MCP/tool execution to Think on the voice channel and get back a concise spoken answer.',
					parameters: {
						type: 'object',
						properties: {
							task: {
								type: 'string',
								description: 'The question or task for Think to handle.',
							},
						},
						required: ['task'],
					},
				},
			]
		}
		const toolSet = this.getTools()
		const declarations: LiveToolDeclaration[] = []
		for (const [name, t] of Object.entries(toolSet)) {
			if (!t?.execute || t.needsApproval) continue
			const schema = (await asSchema(t.inputSchema).jsonSchema) as Record<string, unknown>
			declarations.push({
				name,
				description: typeof t.description === 'string' ? t.description : name,
				parameters: schema,
			})
		}
		return declarations
	}

	async #endLiveCall(connectionId: string): Promise<void> {
		const session = this.#liveCalls.get(connectionId)
		if (session) {
			this.#liveCalls.delete(connectionId)
			session.close()
		}
		await this.#endCall(connectionId)
	}

	/**
	 * Spoken turns run on a voice channel whose instructions ask for a short,
	 * plain spoken reply. Ordinary chat and reminder turns are not on it.
	 */
	override configureChannels(): ThinkChannels {
		return {
			[VOICE_CHANNEL]: {
				kind: 'voice',
				ingress: { transport: 'voice' },
				instructions: this.#loaded?.def.voice.turnInstructions ?? VOICE_TURN_INSTRUCTIONS,
			},
		}
	}

	/**
	 * Refuses the call before STT starts when the agent/org may not run, is a sub-agent, or voice is disabled.
	 * An unusable key for a BYOK speech model throws instead: the voice library logs the `ByokError` (which names
	 * the provider and the reason, never the key) and refuses the call, where `false` would log nothing.
	 */
	override async beforeCallStart(connection: Connection): Promise<boolean> {
		if (this.#readSubAgentIdentity()) return false
		// Registered before anything is awaited: a hang-up meanwhile removes it, and the key with it.
		const setup: CallSetup = {}
		this.#callSetups.set(connection.id, setup)
		let allowed = false
		try {
			let loaded: Loaded
			try {
				loaded = await this.#load()
			} catch {
				return false
			}
			if (!loaded.def.voice.enabled || !loaded.row.voiceEnabled) return false
			// Speech-to-text is charged from the call's first second, before any turn reaches the turn gate.
			if ((await this.#gate(loaded, 'user')).action === 'refuse') return false
			const { stt, tts } = loaded.def.voice
			const orgId = loaded.row.organizationId
			// Checked now, though each reply reads the key again: a call that cannot answer should not start.
			await this.#byokLeg(orgId, tts.model)
			const sttLeg = await this.#byokLeg(orgId, stt.model)
			// Connection closed while awaiting setup: do not start a call or re-populate a deleted entry.
			if (this.#callSetups.get(connection.id) !== setup) return false
			setup.byok = sttLeg
			setup.sttModel = stt.model
			allowed = true
			return true
		} finally {
			if (!allowed && this.#callSetups.get(connection.id) === setup) {
				this.#callSetups.delete(connection.id)
			}
		}
	}

	/**
	 * Guards direct calls and records call start. Refuses when the definition has
	 * voice disabled, the org has voice disabled, this is a sub-agent, or the agent/org may not run.
	 */
	override async onCallStart(connection: Connection) {
		const sttModel = this.#callSetups.get(connection.id)?.sttModel
		this.#callSetups.delete(connection.id)
		if (this.#readSubAgentIdentity()) {
			this.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for sub-agents')
		}
		this.#startingCalls.add(connection.id)
		let ended: boolean
		let loaded: Loaded
		try {
			loaded = await this.#load()
		} catch (error) {
			// The voice library keeps the call open when this throws: it would transcribe on, unmetered and with no
			// idle timer. A call that was hung up meanwhile has nothing to end.
			if (this.#startingCalls.has(connection.id)) this.forceEndCall(connection)
			throw error
		} finally {
			ended = !this.#startingCalls.delete(connection.id)
		}
		// Hung up while the agent loaded: recording the call now would leave one that never ends.
		if (ended) return
		if (!loaded.def.voice.enabled) {
			this.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for this agent')
		}
		if (!loaded.row.voiceEnabled) {
			this.forceEndCall(connection)
			throw new AgentUnavailableError('Voice is disabled for this organization')
		}
		const call: CallMeter = {
			startedAt: Date.now(),
			lastActivity: Date.now(),
			sttModel: sttModel ?? loaded.def.voice.stt.model,
			ttsChars: new Map(),
			connection,
			idleTimer: undefined,
		}
		this.#calls.set(connection.id, call)
		this.#touchCall(call)
	}

	/** Refreshes a call's idle timer; hangs up via `forceEndCall` after `VOICE_IDLE_MS` of silence. */
	#touchCall(call: CallMeter) {
		call.lastActivity = Date.now()
		if (call.idleTimer !== undefined) clearTimeout(call.idleTimer)
		call.idleTimer = setTimeout(() => {
			try {
				if (!this.#calls.has(call.connection.id)) return
				if (this.#liveCalls.has(call.connection.id)) {
					void this.#endLiveCall(call.connection.id)
				} else {
					this.forceEndCall(call.connection)
				}
			} catch (error) {
				console.error('Ending an idle voice call failed', error)
			}
		}, VOICE_IDLE_MS)
	}

	override async onCallEnd(connection: Connection) {
		await this.#endCall(connection.id)
	}

	// A dropped socket ends its call without onCallEnd.
	override async onClose(connection: Connection, code: number, reason: string, wasClean: boolean) {
		this.#liveStartGen.delete(connection.id)
		this.#pendingLiveStarts.delete(connection.id)
		await super.onClose(connection, code, reason, wasClean)
		await this.#endLiveCall(connection.id).catch((error: unknown) =>
			console.error('Charging a dropped voice call failed', error),
		)
	}

	/**
	 * Charges a finished call once (voice_sec): its seconds at the catalog price of the STT model it ran with, plus
	 * the characters spoken at the price of the TTS model that spoke them. A model on the org's own provider key is
	 * recorded but costs no credits: its provider bills the org.
	 */
	async #endCall(connectionId: string) {
		this.#startingCalls.delete(connectionId)
		const call = this.#calls.get(connectionId)
		this.#calls.delete(connectionId)
		this.#callSetups.delete(connectionId)
		if (call?.idleTimer !== undefined) {
			clearTimeout(call.idleTimer)
			call.idleTimer = undefined
		}
		if (this.#calls.size === 0) {
			this.#flushPendingEvents().catch((error: unknown) =>
				console.error('Delivering held webhook events failed', error),
			)
		}
		const loaded = this.#loaded
		if (!call || !loaded) return
		const { sttModel, ttsChars } = call
		const catalogModels = [sttModel, ...ttsChars.keys()].filter((m) => !byokProviderOf(m))
		const billing = await this.#billingFor(loaded, catalogModels)
		const seconds = Math.max(1, Math.ceil((Date.now() - call.startedAt) / 1000))
		const lines: Array<{ qty: number; price: number; per: number }> = []
		if (!byokProviderOf(sttModel)) {
			const rate = voiceRate(billing.prices.get(sttModel), 'stt')
			if (rate) lines.push({ qty: seconds, ...rate })
			else console.error(`No catalog price for STT model ${sttModel}; call seconds not charged`)
		}
		let spoken = 0
		for (const [model, qty] of ttsChars) {
			spoken += qty
			if (byokProviderOf(model)) continue
			const rate = voiceRate(billing.prices.get(model), 'tts')
			if (rate) lines.push({ qty, ...rate })
			else console.error(`No catalog price for TTS model ${model}; speech not charged`)
		}
		await this.#charge(loaded, {
			meter: 'voice_sec',
			ref: `call:${connectionId}:${call.startedAt}:voice_sec`,
			cost: exactCost(lines),
			billing,
			model: sttModel,
			qty: { seconds, ttsChars: spoken },
		})
	}

	/** The org's markup and the catalog prices of `models`, read fresh so a changed price applies. */
	async #billingFor(
		loaded: Loaded,
		models: string[],
	): Promise<{ markupBps: number; prices: Map<string, Record<string, number>> }> {
		const db = createDb(this.env.DB)
		const [bps, prices] = await Promise.all([
			markupBps(db, loaded.row.organizationId),
			catalogPrices(db, models),
		])
		return { markupBps: bps, prices }
	}

	/** The ledger gate for this agent now (plan §6); for sub-agents, checks the parent agent's gate too. */
	async #gate(
		loaded: Loaded,
		origin: TurnOrigin,
		options: { pendingMicroUsd?: number; unbilled?: boolean } = {},
	): Promise<SpendGateDecision> {
		const { pendingMicroUsd = 0, unbilled = false } = options
		const db = createDb(this.env.DB)
		const mode = parseHareMode(this.env.HARE_MODE)
		const selfDecision = await evaluateSpendGate(db, {
			pendingMicroUsd,
			unbilled,
			orgId: loaded.row.organizationId,
			agentId: loaded.row.agentId,
			// The definition allows any decimal; round to the nearest micro-USD rather than refuse every turn.
			agentCapMicroUsd: estimateToMicroUsd(loaded.def.limits.dailyCapUsd),
			capMode: loaded.def.limits.capMode,
			eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(loaded.def.limits)),
			origin,
			mode,
		})
		if (selfDecision.action === 'refuse') return selfDecision
		const sub = this.#readSubAgentIdentity()
		if (!sub) return selfDecision
		const parent = await loadAgentTurn(db, sub.parentAgentId)
		if (!parent || parent.blocked || !parent.versionId) {
			return {
				action: 'refuse',
				refusal: {
					code: 'agent_suspended',
					message: 'The parent agent is paused or unavailable.',
				},
			}
		}
		if (parent.organizationId !== loaded.row.organizationId) {
			return {
				action: 'refuse',
				refusal: {
					code: 'agent_suspended',
					message: 'Sub-agent belongs to a different organization.',
				},
			}
		}
		const parentDef = parseDefinition(parent.definition)
		const parentDecision = await evaluateSpendGate(db, {
			pendingMicroUsd,
			unbilled,
			orgId: parent.organizationId,
			agentId: parent.agentId,
			agentCapMicroUsd: estimateToMicroUsd(parentDef.limits.dailyCapUsd),
			capMode: parentDef.limits.capMode,
			eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(parentDef.limits)),
			origin,
			mode,
		})
		if (parentDecision.action === 'refuse') return parentDecision
		return {
			action: 'allow',
			downgraded: selfDecision.downgraded || parentDecision.downgraded,
		}
	}

	/**
	 * Posts one charge to the org ledger, keyed `{orgId}:{ref}` so a replay charges nothing, and adds it to the
	 * turn's cost shown in chat. Child charges include a `sub:{subAgentId}:` ref prefix and `parentAgentId`.
	 * Returns the micro-USD charged (0 on a replay).
	 */
	async #charge(
		loaded: Loaded,
		input: {
			meter: Meter
			ref: string
			cost: ExactCost
			billing: { markupBps: number }
			turn?: string
			step?: number
			model?: string
			fallback?: boolean
			gatewayLogId?: string
			qty?: Record<string, number>
			/** `byok` for a BYOK leg (recorded as `byok_fee` at zero, never billed); defaults to `credits`. */
			credential?: 'credits' | 'byok'
		},
	) {
		const identity = this.#identity()
		// Stable across eviction, so a replayed child charge keeps its ref; turn and tool-call ids keep refs unique.
		const childPrefix = identity.parentAgentId ? `sub:${loaded.row.agentId}:` : ''
		// A BYOK leg is recorded, never billed: no charge, no markup, and no base cost, whatever the catalog
		// says the model costs. The org's own provider or gateway bills it.
		const unbilled = input.credential === 'byok'
		const amount = unbilled ? 0 : chargeMicroUsd(input.cost, input.billing.markupBps)
		const charged = await charge(createDb(this.env.DB), {
			orgId: loaded.row.organizationId,
			agentId: loaded.row.agentId,
			userId: identity.userId,
			...(identity.parentAgentId && { parentAgentId: identity.parentAgentId }),
			ref: `${loaded.row.organizationId}:${childPrefix}${input.ref}`,
			chargeMicroUsd: amount,
			baseMicroUsd: unbilled ? 0 : baseMicroUsd(input.cost),
			meter: input.meter,
			fallback: input.fallback ?? false,
			...(input.gatewayLogId && { gatewayLogId: input.gatewayLogId }),
			...(input.turn && { turnId: input.turn }),
			...(input.step !== undefined && { step: input.step }),
			...(input.model && { model: input.model }),
			...(input.qty && { qty: input.qty }),
			...(input.credential && { credential: input.credential }),
		})
		if (charged && input.turn) {
			this.#ensureTurnTable()
			this.sql`UPDATE hare_turns SET cost_micro_usd = cost_micro_usd + ${amount}
				WHERE request_id = ${input.turn}`
		}
		return charged ? amount : 0
	}

	/**
	 * Speaks replies without markdown or emoji when `voice.plainSpeech` is on. Characters are metered here, not in
	 * `tts.synthesize`, because only the hooks know which call is speaking; the library synthesizes every
	 * non-empty result, so speech that then fails or is cut off counts too.
	 */
	override beforeSynthesize(text: string, connection: Connection) {
		const voice = (this.#loaded?.def ?? DEFAULTS).voice
		const spoken = voice.plainSpeech ? speakable(text) : text
		const call = this.#calls.get(connection.id)
		if (call && spoken) {
			const { model } = voice.tts
			call.ttsChars.set(model, (call.ttsChars.get(model) ?? 0) + spoken.length)
			this.#touchCall(call)
		}
		return spoken
	}

	/** A spoken turn is a Think turn; its streamed reply text is what gets spoken. */
	override async onTurn(transcript: string, context: VoiceTurnContext) {
		const call = this.#calls.get(context.connection.id)
		if (call) this.#touchCall(call)
		// The turn gate refuses the reply, but speech-to-text is charged until the call ends.
		try {
			await this.#load()
		} catch (error) {
			if (error instanceof AgentUnavailableError) this.forceEndCall(context.connection)
			throw error
		}
		return streamTurnText((callback) =>
			this.runTurn({
				mode: 'stream',
				input: transcript,
				channel: VOICE_CHANNEL,
				callback,
				signal: context.signal,
			}),
		)
	}

	override afterTranscribe(transcript: string, connection: Connection) {
		const call = this.#calls.get(connection.id)
		if (call) this.#touchCall(call)
		const min = this.#loaded?.def.voice.minTranscriptChars ?? DEFAULTS.voice.minTranscriptChars
		return transcript.trim().length < min ? null : transcript
	}

	// Think's session is the only history: voice stores nothing of its own.
	override saveMessage() {}

	override getConversationHistory() {
		return []
	}

	override async configureContext(): Promise<ContextConfig[]> {
		const def = (await this.#peek()) ?? DEFAULTS
		this.#blockVersions = contextBlockVersions(def)
		return this.#contextBlocks(def)
	}

	#contextBlocks(def: AgentDefinition): ContextConfig[] {
		const blocks: ContextConfig[] = [
			{
				label: 'role',
				description: "The agent's standing instructions, set by its owner",
				// Read per turn; a new version's instructions reach the next turn without breaking the cached prefix.
				provider: { get: async () => (await this.#peek())?.instructions ?? '' },
				whenChanged: 'remind',
			},
		]
		if (def.memory.enabled) {
			blocks.push({
				label: 'memory',
				description:
					'Durable facts about the user: people, projects, preferences. Keep it current; it outlasts the conversation history',
				maxTokens: def.memory.maxTokens,
			})
		}
		for (const block of def.blocks) {
			blocks.push({
				label: block.label,
				description: block.description,
				maxTokens: block.maxTokens,
				...(block.writable
					? block.initial && {
							provider: seededBlockProvider({
								store: new AgentContextProvider(
									this,
									contextBlockKey({ label: block.label, sessionId: this.session.sessionId }),
								),
								initial: block.initial,
							}),
						}
					: { provider: { get: async () => block.initial } }),
			})
		}
		return blocks
	}

	/**
	 * Brings the context blocks in line with the current definition. Think asks for them once, at start: before
	 * a sub-agent knows which agent it is, and before any version saved while this instance lives. The versions
	 * the prompt was last rendered from are stored, as a thread keeps its prompt across restarts.
	 */
	#syncContextBlocks(): Promise<void> {
		const sync = this.#blockSync.then(async () => {
			const def = await this.#peek()
			if (!def) return
			const versions = contextBlockVersions(def)
			for (const [label, version] of this.#blockVersions) {
				if (versions.get(label) === version) continue
				this.context.removeBlock(label)
				this.#blockVersions.delete(label)
			}
			for (const block of this.#contextBlocks(def)) {
				const version = versions.get(block.label)
				if (version === undefined || this.#blockVersions.has(block.label)) continue
				await this.context.addBlock(block)
				this.#blockVersions.set(block.label, version)
			}
			const rendered = JSON.stringify([...versions])
			if (this.ctx.storage.kv.get(RENDERED_BLOCKS_KEY) === rendered) return
			await this.context.refreshSystemPrompt()
			this.ctx.storage.kv.put(RENDERED_BLOCKS_KEY, rendered)
		})
		this.#blockSync = sync.catch(() => undefined)
		return sync
	}

	override async configureSession(session: ThinkSession) {
		const def = (await this.#peek()) ?? DEFAULTS
		this.#applySessionCompaction(session, def)
		return session
	}

	/**
	 * Installs one wrapper per session: explicit `compact()` calls (overflow/proactive/background) are let
	 * through to the compaction function; auto-compaction from an append is deferred instead.
	 */
	#compactionControlFor(session: ThinkSession): CompactionControl {
		const existing = this.#compactionControls.get(session)
		if (existing) return existing
		const rawCompact = session.compact.bind(session)
		const control: CompactionControl = { rawCompact, allowed: new Set<symbol>() }
		this.#compactionControls.set(session, control)
		session.compact = async (leafId?: string | null) => {
			const token = Symbol('compact')
			control.allowed.add(token)
			try {
				return await rawCompact(leafId)
			} finally {
				control.allowed.delete(token)
			}
		}
		return control
	}

	/**
	 * Arms Think's native session compaction for this definition, or disarms every layer when the agent's
	 * kill switch is off. Called at start and again whenever the active version changes, so a saved setting
	 * applies from the next message.
	 */
	#applySessionCompaction(session: ThinkSession, def: AgentDefinition) {
		const control = this.#compactionControlFor(session)
		applySessionCompaction({
			session,
			compaction: effectiveCompaction(def.session),
			compact: (messages) => {
				const allowed = control.allowed.values().next().value
				if (allowed === undefined) {
					// Auto-compaction runs inside Session.appendMessage before the reply commit settles. Returning
					// null now and summarizing on waitUntil lets the reply finalize and its done frame go out first.
					this.#scheduleBackgroundCompaction(session, control)
					return Promise.resolve(null)
				}
				control.allowed.delete(allowed)
				// Built per compaction, so a changed keep-recent size applies to the next one.
				return createCompactFunction({
					summarize: (prompt) => this.#summarize(prompt),
					keepRecentTokens: (this.#loaded?.def ?? DEFAULTS).session.keepRecentTokens,
				})(messages)
			},
			onError: (error) => this.#reportPostTurnFailure('compaction', error),
		})
	}

	/** Runs an append-triggered compaction after the turn's reply is committed, bounded and visibly reported. */
	#scheduleBackgroundCompaction(session: ThinkSession, control: CompactionControl) {
		if (control.background) return
		const task = (async () => {
			// Yield a task so the reply's commit and done frame settle before the summary model call starts.
			await new Promise<void>((resolve) => setTimeout(resolve, 0))
			const token = Symbol('background-compact')
			control.allowed.add(token)
			let run: Promise<unknown>
			try {
				run = control.rawCompact()
			} catch (error) {
				control.allowed.delete(token)
				control.background = undefined
				this.#reportPostTurnFailure('compaction', error)
				return
			}
			const settled = run
				.then(
					() => undefined,
					(error: unknown) => this.#reportPostTurnFailure('compaction', error),
				)
				.finally(() => {
					control.allowed.delete(token)
					if (control.background === settled) control.background = undefined
				})
			control.background = settled
			let timer: ReturnType<typeof setTimeout> | undefined
			try {
				const timeout = new Promise<'timeout'>((resolve) => {
					timer = setTimeout(() => resolve('timeout'), POST_TURN_COMPACTION_TIMEOUT_MS)
				})
				const outcome = await Promise.race([settled.then(() => 'done' as const), timeout])
				if (outcome === 'timeout') {
					control.allowed.delete(token)
					this.#reportPostTurnFailure(
						'compaction',
						new Error(`Session compaction timed out after ${POST_TURN_COMPACTION_TIMEOUT_MS}ms`),
					)
				}
			} finally {
				if (timer !== undefined) clearTimeout(timer)
			}
		})()
		control.background = task
		try {
			this.ctx.waitUntil(task)
		} catch (error) {
			this.#reportPostTurnFailure('hook', error)
		}
	}

	/** Writes a compaction summary with the fallback model and charges it on the `compaction` meter. */
	async #summarize(prompt: string): Promise<string> {
		const loaded = this.#loaded
		const fallback = (loaded?.def ?? DEFAULTS).model.fallbackId
		const tracing = this.#tracingInstance
		const fallbackByok = loaded
			? (await this.#resolveByokLegs(loaded.row.organizationId, [fallback])).get(fallback)
			: undefined
		if (loaded && fallbackByok?.kind !== 'byok') {
			// A thread on the org's own key was not gated on its balance, but this summary runs on credits.
			if (this.#byokCache.get(loaded.def.model.id)?.kind === 'byok') {
				await this.#assertCanSpend('user')
			}
			const prices = await catalogPrices(createDb(this.env.DB), [fallback])
			if (!prices.has(fallback)) {
				throw new AgentUnavailableError(
					`Model ${fallback} has no catalog price and cannot run compaction.`,
				)
			}
		}
		const result = await generateText({
			// Sampling shapes the agent's replies. A summary must not end at a user's stop sequence or output cap.
			model: this.languageModel({
				...this.#spec(
					fallback,
					null,
					false,
					undefined,
					fallbackByok?.kind === 'byok' ? fallbackByok : undefined,
				),
				sampling: undefined,
			}),
			prompt,
			abortSignal: AbortSignal.timeout(COMPACTION_SUMMARY_TIMEOUT_MS),
			...(tracing && {
				telemetry: {
					isEnabled: true,
					integrations: cloudflareTelemetry({
						tracing,
						content: (loaded?.def ?? DEFAULTS).tracing.content,
					}),
				},
			}),
		})
		await this.#chargeCompaction(fallback, result)
		return result.text
	}

	/** Charges a compaction summary (meter `compaction`) at the summarizing model's catalog price. */
	async #chargeCompaction(model: string, result: { usage: unknown; providerMetadata?: unknown }) {
		const loaded = this.#loaded
		if (!loaded) return
		const answeredBy = answeringModel(result.providerMetadata) ?? model
		const gatewayLogId = gatewayLogIdOf(result.providerMetadata)
		const billing = await this.#billingFor(loaded, [answeredBy])
		const price = billing.prices.get(answeredBy) as TokenPrice | undefined
		const byok =
			this.#byokCache.get(answeredBy)?.kind === 'byok' ||
			this.#byokCache.get(model)?.kind === 'byok'
		if (!price && !byok) {
			console.error(`No catalog price for ${answeredBy}; compaction not charged`)
			return
		}
		const turn = this.activeTurn?.requestId
		await this.#charge(loaded, {
			meter: 'compaction',
			ref: `compaction:${crypto.randomUUID()}:0:compaction`,
			cost: price && !byok ? tokenCost(usageOf(result.usage), price) : exactCost([]),
			billing,
			model: answeredBy,
			...(gatewayLogId && { gatewayLogId }),
			...(turn && { turn }),
			...(byok && { credential: 'byok' as const }),
		})
	}

	override async getConnectionTags(connection: Connection, ctx: ConnectionContext) {
		const tags = await super.getConnectionTags(connection, ctx)
		return new URL(ctx.request.url).searchParams.has(ELICITATION_CLIENT_PARAM)
			? [...tags, ELICITATION_CLIENT_PARAM]
			: [...tags]
	}

	override async onStart() {
		await super.onStart()
		// Every turn asks for the context's tools before it reads the blocks, so the sync goes there.
		const contextTools = this.context.tools.bind(this.context)
		this.context.tools = async () => {
			await this.#syncContextBlocks()
			return contextTools()
		}
		// A turn left without an end by an eviction or deploy is over: close it so it does not read as still
		// running. A recovered turn rewrites its row when it answers.
		this.#sweepIncompleteTurns()
		this.mcp.configureOAuthCallback({
			customHandler: (result) =>
				result.authSuccess
					? new Response(OAUTH_DONE_PAGE, {
							headers: { 'content-type': 'text/html; charset=utf-8' },
						})
					: // The provider's error text is untrusted: send it as plain text only.
						new Response(`Sign-in failed: ${result.authError}`, {
							status: 400,
							headers: { 'content-type': 'text/plain; charset=utf-8' },
						}),
		})
		if (this.#calls.size === 0) {
			await this.#flushPendingEvents().catch((error: unknown) =>
				console.error('Delivering held webhook events on start failed', error),
			)
		}
		// onStart is the input gate: a throw here drops the frame or alarm that woke the agent, so the
		// schedule reconcile reports its own failures instead of raising them.
		await this.#reconcileSchedulesOnStart()
		await this.#reconcileAsyncToolsOnStart()
	}

	/**
	 * Registers the chat prompt handlers while any server may prompt. Each server is told only the modes
	 * its setting allows; the check here also declines a server that asks for more than it was told.
	 */
	#configureElicitation(def: AgentDefinition) {
		this.#elicitationModes = new Map(def.mcp.servers.map((s) => [s.name, s.elicitation]))
		if (def.mcp.servers.every((s) => s.elicitation === 'off')) {
			this.mcp.configureElicitationHandlers(undefined)
			return
		}
		const handler =
			(kind: 'form' | 'url') =>
			async (request: { params: unknown }, serverId: string, signal?: AbortSignal) => {
				const mode = this.#elicitationModes.get(serverId) ?? 'off'
				const parsed = elicitationAllows(mode, kind) ? parseElicitation(request.params) : null
				if (!parsed) return { action: 'decline' as const }
				return this.#elicitations.ask({ server: serverId, request: parsed, signal })
			}
		this.mcp.configureElicitationHandlers({ form: handler('form'), url: handler('url') })
	}

	/**
	 * A tool call to a server that may stop to ask the member something. The SDK's own tool gives a call
	 * 60 s and ignores the turn's abort; this one waits out the prompt, and Stop ends it, so a stopped
	 * server cannot ask again.
	 */
	async #callElicitingTool({
		serverId,
		tool,
		input,
		signal,
	}: {
		serverId: string
		tool: string
		input: unknown
		signal?: AbortSignal
	}) {
		const cancel = () => this.#elicitations.cancel(serverId)
		signal?.addEventListener('abort', cancel)
		try {
			const result = await this.mcp.callTool(
				{ serverId, name: tool, arguments: input as Record<string, unknown> },
				{ signal, timeout: ELICITATION_TIMEOUT_MS + 60_000 },
			)
			if (result.isError) throw new Error(toolErrorText(result))
			return result
		} catch (error) {
			// A call that ended (timed out, say) takes its prompt with it.
			cancel()
			throw error
		} finally {
			signal?.removeEventListener('abort', cancel)
		}
	}

	/** The prompts MCP servers are waiting on, for a client that connects while one is open. */
	@callable()
	getElicitations() {
		return this.#elicitations.list()
	}

	/** The member's answer; `content` is a form's values, checked against what the server asked for. */
	@callable()
	answerElicitation(id: string, answer: ElicitationAnswer) {
		if (typeof id !== 'string' || !ELICITATION_ACTIONS.includes(answer?.action)) {
			throw new Error('Expected a prompt id and accept, decline or cancel')
		}
		this.#elicitations.answer(id, answer)
	}

	#hareHosts(): { hareHosts: string[] } | string {
		const origin = this.env.HARE_WEB_ORIGIN?.trim()
		if (!origin) return 'HARE_WEB_ORIGIN is not configured on hare-agents.'
		let hostname: string
		try {
			hostname = new URL(origin).hostname
		} catch {
			return `HARE_WEB_ORIGIN is not a valid URL: ${origin}`
		}
		const agentsOrigin = this.env.HARE_AGENTS_ORIGIN?.trim()
		return { hareHosts: agentsOrigin ? [hostname, agentsOrigin] : [hostname] }
	}

	/** Why hare refuses a server's URL, or null; hare-web and hare-agents hosts are hare's own. */
	#mcpProblem(url: string) {
		const hosts = this.#hareHosts()
		return typeof hosts === 'string' ? hosts : mcpUrlProblem(url, hosts)
	}

	/** Why hare refuses an OTLP endpoint URL, or null. */
	#otlpProblem(url: string) {
		const hosts = this.#hareHosts()
		return typeof hosts === 'string' ? hosts : otlpEndpointProblem(url, hosts)
	}

	#runtimeSecrets(): string[] {
		const env = this.env as Env & {
			HARE_CONNECT_SECRET?: string
			CF_ANALYTICS_TOKEN?: string
		}
		return [env.HARE_CONNECT_SECRET, env.VAPID_PRIVATE_KEY, env.CF_ANALYTICS_TOKEN].filter(
			(s): s is string => typeof s === 'string' && s.length > 0,
		)
	}

	/** The transport a stored MCP server was registered with; the SDK default is `auto`. */
	#registeredMcpTransport(serverOptions: string | null): string {
		if (!serverOptions) return 'auto'
		try {
			const parsed = JSON.parse(serverOptions) as { transport?: { type?: unknown } }
			return typeof parsed.transport?.type === 'string' ? parsed.transport.type : 'auto'
		} catch {
			return 'unknown'
		}
	}

	#ensureMcpSecretStateTable() {
		if (this.#mcpSecretStateReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_mcp_secret_state (
			server_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)`
		this.#mcpSecretStateReady = true
	}

	#mcpFingerprint(serverId: string): string | null {
		this.#ensureMcpSecretStateTable()
		const [row] = this.sql<{ fingerprint: string }>`SELECT fingerprint FROM hare_mcp_secret_state
			WHERE server_id = ${serverId}`
		return row?.fingerprint ?? null
	}

	#setMcpFingerprint(serverId: string, fingerprint: string) {
		this.#ensureMcpSecretStateTable()
		this
			.sql`INSERT INTO hare_mcp_secret_state (server_id, fingerprint) VALUES (${serverId}, ${fingerprint})
			ON CONFLICT(server_id) DO UPDATE SET fingerprint = excluded.fingerprint`
	}

	#clearMcpFingerprint(serverId: string) {
		this.#ensureMcpSecretStateTable()
		this.sql`DELETE FROM hare_mcp_secret_state WHERE server_id = ${serverId}`
	}

	/** Keeps secret values out of connection-error logs. */
	#redactMcpSecrets(error: unknown, secrets: string[]): string {
		let message = error instanceof Error ? error.message : String(error)
		for (const secret of secrets) {
			if (secret) message = message.split(secret).join('[redacted]')
		}
		return message
	}

	/**
	 * Makes this instance's MCP connections match the definition: a server whose name, URL, transport,
	 * or configured header secret left or changed is removed (its tools and stored token with it), and a
	 * server that is new or changed is added under its name as id, so changes take effect. Adding waits
	 * at most `mcp.connectTimeoutMs`; a server still connecting or waiting for sign-in finishes later.
	 * The OAuth callback returns to hare-web's origin, which passes `/agents/*` here.
	 */
	async #reconcileMcp(def: AgentDefinition, organizationId: string) {
		// A facet holds no connections or tokens of its own (see subagent-mcp.ts).
		if (this.#readSubAgentIdentity()) return
		// One at a time, so a turn and the settings page never add the same server twice.
		const run = this.#mcpSync.then(() => this.#syncMcp(def, organizationId))
		this.#mcpSync = run.catch(() => undefined)
		await run
	}

	async #syncMcp(def: AgentDefinition, organizationId: string) {
		const db = createDb(this.env.DB)
		const { agentId } = this.#identity()
		const kek = this.env.MCP_SECRET_KEK?.trim() || this.env.WEBHOOK_KEK?.trim()
		this.#configureElicitation(def)
		const wanted = new Map<
			string,
			{
				url: string
				transport: AgentDefinition['mcp']['servers'][number]['transport']
				headers?: Record<string, string>
				elicitation: McpElicitationMode
				fingerprint: string
			}
		>()
		for (const s of def.mcp.servers) {
			if (this.#mcpProblem(s.url)) continue
			const url = new URL(s.url).href
			const secret = await getMcpServerSecret(db, { agentId, serverName: s.name })
			let headers: Record<string, string> | undefined
			let fingerprint = 'none'
			if (secret) {
				const stamp = secret.updatedAt.toISOString()
				if (!kek) {
					console.error(
						`MCP server ${s.name} header secret is unavailable: missing MCP_SECRET_KEK or WEBHOOK_KEK`,
					)
					fingerprint = `secret:${secret.headerName}:${stamp}:unavailable`
				} else {
					try {
						const value = await decryptMcpHeaderSecret({
							kek,
							ciphertext: secret.ciphertext,
							iv: secret.iv,
							aad: mcpHeaderSecretAad({ organizationId, agentId, serverName: s.name }),
						})
						headers = { [secret.headerName]: value }
						fingerprint = `secret:${secret.headerName}:${stamp}:ok`
					} catch {
						console.error(
							`MCP server ${s.name} header secret could not be decrypted; connecting without it`,
						)
						fingerprint = `secret:${secret.headerName}:${stamp}:unavailable`
					}
				}
			}
			// What a server is told it may ask is fixed at its handshake, so a changed setting reconnects it.
			if (s.elicitation !== 'off') fingerprint += `|elicitation:${s.elicitation}`
			const { transport, elicitation } = s
			wanted.set(s.name, { url, transport, headers, elicitation, fingerprint })
		}
		const registered = new Map(this.mcp.listServers().map((server) => [server.id, server]))
		for (const [id, server] of Object.entries(this.getMcpServers().servers)) {
			const want = wanted.get(id)
			const row = registered.get(id)
			if (
				!want ||
				new URL(server.server_url).href !== want.url ||
				!row ||
				this.#registeredMcpTransport(row.server_options) !== want.transport ||
				(this.#mcpFingerprint(id) ?? 'none') !== want.fingerprint
			) {
				await this.removeMcpServer(id)
				this.#clearMcpFingerprint(id)
			}
		}
		const current = this.getMcpServers().servers
		const adds = [...wanted]
			.filter(([name]) => !current[name])
			.map(([name, want]) => {
				const capability = elicitationCapability(want.elicitation)
				return this.addMcpServer(name, want.url, {
					id: name,
					callbackHost: this.env.HARE_WEB_ORIGIN,
					transport: {
						type: want.transport,
						...(want.headers && { headers: want.headers }),
					},
					...(capability && { client: { capabilities: { elicitation: capability } } }),
				}).catch((error: unknown) =>
					console.error(
						`MCP server ${name} did not connect: ${this.#redactMcpSecrets(error, Object.values(want.headers ?? {}))}`,
					),
				)
			})
		if (adds.length === 0) return
		let timer: ReturnType<typeof setTimeout> | undefined
		await Promise.race([
			Promise.all(adds),
			new Promise((r) => {
				timer = setTimeout(r, def.mcp.connectTimeoutMs)
			}),
		])
		clearTimeout(timer)
		const present = this.getMcpServers().servers
		for (const [name, want] of wanted) {
			if (present[name] && (this.#mcpFingerprint(name) ?? 'none') !== want.fingerprint)
				this.#setMcpFingerprint(name, want.fingerprint)
		}
	}

	/** Connects the definition's servers, waiting at most `mcp.connectTimeoutMs` for them to be ready. */
	async #readyMcp(def: AgentDefinition, organizationId: string) {
		await this.#reconcileMcp(def, organizationId)
		if (def.mcp.connectTimeoutMs > 0 && def.mcp.servers.length > 0)
			await this.mcp.waitForConnections({ timeout: def.mcp.connectTimeoutMs })
	}

	/** This instance's MCP tools; a sub-agent facet's come from its own member instance. */
	#mcpToolSet(): ToolSet {
		return this.#readSubAgentIdentity() ? this.#proxiedMcp.tools : this.mcp.getAITools()
	}

	#mcpEntries(): Array<{ serverId: string; name: string; annotations?: McpToolAnnotations }> {
		return this.#readSubAgentIdentity() ? this.#proxiedMcp.descriptors : this.mcp.listTools()
	}

	/** The top-level instance holding one of this member's agents' MCP servers. */
	#memberInstance(options: { agentId: string; userId: string }) {
		return getAgentByName(this.env.HareChat, connectInstanceName(options.agentId, options.userId))
	}

	/**
	 * Fetches a facet's MCP tools from the sub-agent's own member instance. A failure leaves the turn
	 * without them rather than failing the delegated task.
	 */
	async #loadProxiedMcp(sub: SubAgentIdentity, def: AgentDefinition) {
		this.#proxiedMcp = { descriptors: [], tools: {} }
		if (def.mcp.servers.length === 0) return
		try {
			const stub = await this.#memberInstance({ agentId: sub.subAgentId, userId: sub.userId })
			const owner = stub as unknown as McpOwner
			const descriptors = await owner.listMcpToolDescriptors(sub.orgId)
			const tools = proxiedMcpTools({
				descriptors,
				call: (input) => owner.callMcpTool(sub.orgId, input),
			})
			this.#proxiedMcp = { descriptors, tools }
		} catch (error) {
			console.error(`Sub-agent ${sub.subAgentId} could not reach its MCP servers`, error)
		}
	}

	/** Loads this top-level instance for a facet's request, checked against the facet's org. */
	async #loadForFacet(orgId: string): Promise<Loaded> {
		if (this.#readSubAgentIdentity())
			throw new Error('MCP servers are served by top-level instances')
		const loaded = await this.#load()
		if (loaded.row.organizationId !== orgId) throw new Error('Agent not found')
		await this.#readyMcp(loaded.def, orgId)
		return loaded
	}

	/**
	 * For a sub-agent facet, over Durable Object RPC only: the tools of this member's connected servers.
	 * Deliberately not `@callable()`.
	 */
	async listMcpToolDescriptors(orgId: string): Promise<McpToolDescriptor[]> {
		const { def } = await this.#loadForFacet(orgId)
		const offered = new Set(
			def.mcp.servers
				.filter((s) => s.approval !== 'never' && !this.#mcpProblem(s.url))
				.map((s) => s.name),
		)
		return this.mcp
			.listTools()
			.filter((t) => offered.has(t.serverId))
			.map(({ serverId, name, title, description, inputSchema, annotations }) => ({
				serverId,
				name,
				title: title ?? annotations?.title,
				description,
				inputSchema,
				annotations,
			}))
	}

	/**
	 * Runs one MCP tool for a sub-agent facet. Not `@callable()`: a browser must not get around the
	 * approval decision the facet makes before calling.
	 */
	async callMcpTool(
		orgId: string,
		{ serverId, name, args }: { serverId: string; name: string; args: Record<string, unknown> },
	) {
		const { def } = await this.#loadForFacet(orgId)
		const server = def.mcp.servers.find((s) => s.name === serverId)
		if (!server || server.approval === 'never' || this.#mcpProblem(server.url))
			throw new Error(`MCP server ${serverId} is not available`)
		if (server.elicitation !== 'off')
			return this.#callElicitingTool({ serverId, tool: name, input: args })
		const result = await this.mcp.callTool({ serverId, name, arguments: args })
		if (result.isError) throw new Error(toolErrorText(result))
		return result
	}

	/**
	 * Replaces sign-in links whose OAuth state has expired. The SDK refuses such a callback but keeps offering
	 * the dead link until the server is reconnected; a live link is left alone.
	 */
	async #renewExpiredSignIns(def: AgentDefinition) {
		const servers = this.getMcpServers().servers
		await Promise.all(
			def.mcp.servers.map(async ({ name }) => {
				const server = servers[name]
				if (server?.state !== 'authenticating' || !server.auth_url) return
				const state = new URL(server.auth_url).searchParams.get('state')
				const provider = this.mcp.mcpConnections[name]?.options.transport.authProvider
				if (!state || !provider || (await provider.checkState(state)).valid) return
				await this.reconnectMcpServer(name).catch((error: unknown) =>
					console.error(`MCP server ${name} did not renew its sign-in link`, error),
				)
			}),
		)
	}

	/** The definition's servers with this member's connection state. */
	#mcpStatus(def: AgentDefinition): McpServerStatus[] {
		const mcpState = this.getMcpServers()
		const servers = mcpState.servers
		const toolsByServer = new Map<string, string[]>()
		for (const tool of mcpState.tools ?? []) {
			const list = toolsByServer.get(tool.serverId)
			if (list) list.push(tool.name)
			else toolsByServer.set(tool.serverId, [tool.name])
		}
		const checkedAt = new Date().toISOString()
		return def.mcp.servers.map(({ name, url, transport }) => {
			const problem = this.#mcpProblem(url)
			const server = problem ? undefined : servers[name]
			const state = problem ? 'rejected' : (server?.state ?? 'connecting')
			const authUrl = server?.state === 'authenticating' ? httpsOnly(server.auth_url) : null
			const serverTools = problem ? [] : (toolsByServer.get(name) ?? [])
			const authState =
				state === 'authenticating'
					? 'authenticating'
					: server?.auth_url
						? 'authenticated'
						: state === 'ready' || state === 'connected'
							? 'none'
							: undefined
			return {
				name,
				url,
				state,
				authUrl,
				error: problem ?? server?.error ?? null,
				transport,
				...(authState ? { authState } : {}),
				lastCheckedAt: checkedAt,
				...(state === 'ready' || state === 'connected' ? { lastConnectedAt: checkedAt } : {}),
				toolCount: serverTools.length,
				tools: serverTools,
			}
		})
	}

	/** Loads the active definition (throwing when the agent may not run) and builds the turn's model. */
	protected async turnModel(turn: string | null) {
		const loaded = await this.#load()
		const byokLegs = await this.#resolveByokLegs(loaded.row.organizationId, [
			loaded.def.model.id,
			loaded.def.model.fallbackId,
		])
		const byokOf = (id: string): ModelSpec['byok'] | undefined => {
			const leg = byokLegs.get(id)
			return leg?.kind === 'byok' ? leg : undefined
		}
		return {
			loaded,
			model: this.languageModel(
				this.#spec(
					loaded.def.model.id,
					turn,
					true,
					undefined,
					byokOf(loaded.def.model.id),
					byokOf(loaded.def.model.fallbackId),
				),
			),
		}
	}

	/**
	 * Tools of the agent's own, alongside Think's. Their definitions never change;
	 * which ones are enabled and reachable is decided per turn in beforeTurn.
	 */
	override getTools(): ToolSet {
		return {
			...createToolSearchTools(
				() => this.#reachable,
				(name) => this.#renderers.get(name),
			),
			...createReadToolOutputTool({
				vault: this.#toolVault,
				maxResultChars: () => (this.#loaded?.def ?? DEFAULTS).tools.maxResultChars,
			}),
			...this.#asyncControlTools(),
			...createSkillTools({
				db: () => createDb(this.env.DB),
				owner: async () => {
					const loaded = this.#loaded ?? (await this.#load())
					return {
						organizationId: loaded.row.organizationId,
						agentId: loaded.row.agentId,
						userId: this.#identity().userId,
					}
				},
				secrets: () => this.#runtimeSecrets(),
				scheduleBackground: (task) => this.ctx.waitUntil(task),
			}),
			search_history: tool({
				description:
					'Full-text search over the whole conversation with the user, including earlier parts no longer in your context. Matches the query as a phrase; use a distinctive word or two. Returns matching messages, best first, with a short snippet and when each was written.',
				inputSchema: z.object({
					query: z.string().describe('Word or phrase to find'),
					limit: z
						.number()
						.int()
						.min(1)
						.max(MAX_SEARCH_LIMIT)
						.optional()
						.describe('Most matches to return; default 10'),
				}),
				execute: async ({ query, limit }) => ({
					query: query.trim(),
					matches: (await this.searchHistory(query, limit)).map((match) => ({
						...match,
						createdAt: match.createdAt === null ? null : new Date(match.createdAt).toISOString(),
					})),
				}),
			}),
		}
	}

	/** Per-turn subrequest budget config; overridable in tests or via env vars. */
	protected subrequestBudgetConfig(): Required<SubrequestBudgetOptions> {
		const env = this.env as Env & {
			HARE_SUBREQUEST_LIMIT?: string
			HARE_SUBREQUEST_RESERVE?: string
		}
		return parseSubrequestBudgetConfig(env)
	}

	/** Snapshot of the last completed turn's subrequest budget, for diagnostics and tests. */
	protected lastTurnBudgetSnapshot(): SubrequestBudgetSnapshot | null {
		return this.#lastBudgetSnapshot
	}

	#currentBudget(): SubrequestBudget | undefined {
		const turn = this.activeTurn?.requestId
		return turn ? this.#turnBudgets.get(turn) : undefined
	}

	#consumeToolSubrequest(options: { toolName: string; isMcp?: boolean }) {
		const budget = this.#currentBudget()
		if (!budget) return
		const spec = toolSubrequestCost(options)
		if (!spec) return
		budget.consume({ cost: spec.cost, kind: spec.kind, label: options.toolName })
	}

	/**
	 * Definition-driven turn tools (plan §5, ported from Tern `#turnTools`).
	 * Disabled tools are omitted from both `activeTools` and tool search, and
	 * every enabled tool's result is capped at `def.tools.maxResultChars`.
	 */
	#turnTools(
		ctx: TurnContext,
		def: AgentDefinition,
		activeTools: string[] | undefined,
		origin: TurnOrigin,
	): Pick<TurnConfig, 'tools' | 'activeTools' | 'instructions'> {
		const own = this.#definitionTools(def)
		// Read after reconciling, so a server the definition dropped offers nothing this turn.
		const mcp: ToolSet = { ...this.#mcpToolSet() }
		const mcpMeta = new Map<
			string,
			{ serverId: string; tool: string; annotations?: McpToolAnnotations }
		>()
		for (const entry of this.#mcpEntries()) {
			const key = mcpToolKey(entry)
			mcpMeta.set(key, {
				serverId: entry.serverId,
				tool: entry.name,
				annotations: entry.annotations,
			})
		}
		for (const [name, meta] of mcpMeta) {
			const found = mcp[name]
			if (!found || (this.#elicitationModes.get(meta.serverId) ?? 'off') === 'off') continue
			mcp[name] = {
				...found,
				execute: (input: unknown, options: { abortSignal?: AbortSignal }) =>
					this.#callElicitingTool({ ...meta, input, signal: options.abortSignal }),
			}
		}
		const all: ToolSet = { ...ctx.tools, ...mcp, ...own }
		const enabledMap: Record<string, boolean> = {
			web_search: def.tools.webSearch,
			web_fetch: def.tools.webFetch,
			schedule_reminder: def.tools.reminders,
			list_reminders: def.tools.reminders,
			cancel_reminder: def.tools.reminders,
			search_history: def.tools.historySearch,
			browser: def.tools.browser,
			tool_status: def.tools.async.enabled,
			tool_cancel: def.tools.async.enabled,
		}
		for (const name of WORKSPACE_TOOL_NAMES) enabledMap[name] = def.tools.workspace

		const approvalOf = this.#approvalResolver(def)

		const catalog: Record<string, Tool> = {}
		const direct: string[] = []
		const candidateNames = new Set([
			...(activeTools ?? Object.keys(ctx.tools)),
			...Object.keys(own),
			...Object.keys(mcp),
		])
		for (const name of candidateNames) {
			const found = all[name]
			if (!found || (SEARCH_TOOL_NAMES as readonly string[]).includes(name)) continue
			if (name in enabledMap && !enabledMap[name]) continue
			// MCP tools are named `tool_{serverId}_{tool}`; one not in the current set is from a removed server.
			if (name.startsWith('tool_') && !(name in mcp)) continue
			const mode = approvalOf(name)
			if (mode === 'never') continue
			if (CATALOG_TOOL_NAMES.has(name) || name in mcp) {
				catalog[name] = mode === 'ask' ? { ...found, needsApproval: true } : found
			} else {
				direct.push(name)
			}
		}

		this.#reachable = catalog
		for (const [name, found] of Object.entries(catalog)) this.#renderers.set(name, found)

		const active = def.tools.toolSearch
			? [...direct, ...SEARCH_TOOL_NAMES]
			: [...direct, ...Object.keys(catalog)]
		const exposed = new Set([...active, ...Object.keys(catalog)])
		const max = def.tools.maxResultChars
		const capped: ToolSet = {}
		for (const name of exposed) {
			const found = all[name]
			if (!found?.execute) continue
			const mode = approvalOf(name)
			if (mode === 'never') continue
			const execute = found.execute
			const needsApproval = mode === 'ask' ? true : found.needsApproval
			if (
				name === READ_TOOL_OUTPUT_TOOL_NAME ||
				(ASYNC_TOOL_NAMES as readonly string[]).includes(name)
			) {
				capped[name] = {
					...found,
					...(needsApproval !== undefined && { needsApproval }),
				}
				continue
			}
			const ownToModelOutput = found.toModelOutput
			capped[name] = {
				...found,
				...(needsApproval !== undefined && { needsApproval }),
				execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
					const isCallTool =
						name === 'call_tool' &&
						typeof (input as { name?: unknown } | undefined)?.name === 'string'
					const targetName = isCallTool ? (input as { name: string }).name : name
					const targetInput = isCallTool ? (input as { input?: unknown }).input : input
					const asyncDecision = resolveAsyncToolCall({
						def,
						toolName: targetName,
						input: targetInput,
					})
					if (asyncDecision.async) {
						const serverId = mcpMeta.get(targetName)?.serverId ?? null
						if (serverId) {
							const status = this.#mcpStatus(def).find((s) => s.name === serverId)
							const refusal = mcpToolRefusalReason(status)
							if (refusal) return { error: refusal }
						}
						const nextInput = isCallTool
							? { ...(input as Record<string, unknown>), input: asyncDecision.cleanInput }
							: asyncDecision.cleanInput
						return this.#startAsyncToolRun({
							def,
							toolName: targetName,
							toolCallId: options?.toolCallId ?? '',
							serverId,
							turnId: this.activeTurn?.requestId ?? null,
							run: async (signal) => {
								this.#consumeToolSubrequest({
									toolName: targetName,
									isMcp: mcpMeta.has(targetName),
								})
								const output: unknown = await execute(nextInput as never, {
									...options,
									abortSignal: signal,
								})
								if (isAsyncIterable(output)) return output
								return persistAndCapToolResult({
									output,
									maxChars: max,
									secrets: this.#runtimeSecrets(),
									toolCallId: options?.toolCallId ?? '',
									toolName: targetName,
									turnId: this.activeTurn?.requestId ?? null,
									vault: this.#toolVault,
								}).output
							},
						})
					}
					const cleanCallInput = isCallTool
						? { ...(input as Record<string, unknown>), input: asyncDecision.cleanInput }
						: asyncDecision.cleanInput
					this.#consumeToolSubrequest({
						toolName: targetName,
						isMcp: mcpMeta.has(targetName),
					})
					const output: unknown = await execute(cleanCallInput as never, options)
					if (isAsyncIterable(output)) return output
					return persistAndCapToolResult({
						output,
						maxChars: max,
						secrets: this.#runtimeSecrets(),
						toolCallId: options?.toolCallId ?? '',
						toolName: targetName,
						turnId: this.activeTurn?.requestId ?? null,
						vault: this.#toolVault,
					}).output
				},
				...(ownToModelOutput && {
					toModelOutput: async (arg: Parameters<typeof ownToModelOutput>[0]) =>
						attachToolOutputHandleToModelOutput({
							output: arg.output,
							rendered: await ownToModelOutput(arg),
						}),
				}),
			}
		}

		const codeApproval = approvalOf(CODE_EXECUTION_TOOL_NAME)
		const code = codeApproval === 'never' ? null : this.#codeExecution(def, origin)
		if (code) {
			const codeExecute = code.tool.execute
			capped[CODE_EXECUTION_TOOL_NAME] = {
				...code.tool,
				...(codeApproval === 'ask' && { needsApproval: true }),
				...(codeExecute && {
					execute: async (input: unknown, options: Parameters<typeof codeExecute>[1]) => {
						const asyncDecision = resolveAsyncToolCall({
							def,
							toolName: CODE_EXECUTION_TOOL_NAME,
							input,
						})
						if (asyncDecision.async) {
							return this.#startAsyncToolRun({
								def,
								toolName: CODE_EXECUTION_TOOL_NAME,
								toolCallId: options?.toolCallId ?? '',
								serverId: null,
								turnId: this.activeTurn?.requestId ?? null,
								run: () => codeExecute(asyncDecision.cleanInput, options),
							})
						}
						return codeExecute(asyncDecision.cleanInput, options)
					},
				}),
			}
			active.push(CODE_EXECUTION_TOOL_NAME)
		}

		return {
			tools: capped,
			activeTools: active,
			// Think describes the workspace tools whenever they are in the tool set; drop that line when they are off.
			...(!def.tools.workspace &&
				ctx.system.includes(WORKSPACE_CAPABILITY_LINE) && {
					instructions: ctx.system.replace(WORKSPACE_CAPABILITY_LINE, ''),
				}),
		}
	}

	/**
	 * How each tool may run under a definition: built-in groups by name, MCP tools by server and annotations.
	 * A sub-agent has nobody to ask, and a run that waits for approval ends with no answer, so there a tool
	 * that would ask is withheld.
	 */
	#approvalResolver(def: AgentDefinition) {
		const mcpMeta = new Map<string, { serverId: string; annotations?: McpToolAnnotations }>()
		for (const entry of this.#mcpEntries()) {
			const key = mcpToolKey(entry)
			mcpMeta.set(key, {
				serverId: entry.serverId,
				annotations: entry.annotations,
			})
		}
		const unattended = this.#readSubAgentIdentity() !== undefined
		return (name: string) => {
			const meta = mcpMeta.get(name)
			const mode = approvalFor({
				def,
				toolName: name,
				mcpServerId: meta?.serverId,
				mcpAnnotations: meta?.annotations,
			})
			return mode === 'ask' && unattended ? 'never' : mode
		}
	}

	/**
	 * The code runtime over the tools the definition allows now, also set as Think's `codemode` so its approval
	 * flow finds paused runs. Null without the LOADER binding, and in a sub-agent, where nobody could approve.
	 * With no definition it reaches no tools, which is enough to list and reject paused runs.
	 */
	#codeExecution(def: AgentDefinition | null, origin: TurnOrigin): CodeExecution | null {
		const loader = this.env.LOADER
		if (!loader || this.parentPath.length > 0) return null
		const code = createCodeExecution({
			ctx: this.ctx,
			loader,
			tools: def ? this.#sandboxTools(def, origin) : {},
			maxChars: (def ?? DEFAULTS).tools.maxResultChars,
			secrets: () => this.#runtimeSecrets(),
			persistOutput: ({ output, maxChars, toolCallId, toolName }) =>
				persistAndCapToolResult({
					output,
					maxChars,
					secrets: this.#runtimeSecrets(),
					toolCallId,
					toolName,
					turnId: this.activeTurn?.requestId ?? null,
					vault: this.#toolVault,
				}).output,
		})
		this.codemode = code.runtime
		return code
	}

	/**
	 * Tools sandboxed code may call, under the same policy as the model's own calls: Off tools are absent and Ask
	 * tools pause the run. Built from sources that exist outside a turn too, so an approval after hibernation
	 * resumes with the same set; that leaves out Think's workspace tools. Sub-agents are left out as well: their
	 * runs are tracked by a tool call in the thread, which a call from code does not have.
	 */
	#sandboxTools(def: AgentDefinition, origin: TurnOrigin): ToolSet {
		const approvalOf = this.#approvalResolver(def)
		const available: ToolSet = {
			...this.getTools(),
			...this.mcp.getAITools(),
			...this.#builtinTools(def),
		}
		const tools: ToolSet = {}
		for (const [name, found] of Object.entries(available)) {
			if (!found.execute || (SEARCH_TOOL_NAMES as readonly string[]).includes(name)) continue
			// The browser runs code of its own with the network open; from here it would undo the sandbox's isolation.
			if (name === 'browser') continue
			const mode = approvalOf(name)
			if (mode === 'never') continue
			const hasSubrequestCost = toolSubrequestCost({ toolName: name }) !== null
			const needsBeforeCall = name === 'web_search' || hasSubrequestCost
			tools[name] = sandboxTool({
				tool: found,
				needsApproval: mode === 'ask' ? true : found.needsApproval,
				secrets: () => this.#runtimeSecrets(),
				// Enforce both the subrequest budget and (for web_search) the spend gate per sandboxed call.
				...(needsBeforeCall && {
					beforeCall: async () => {
						if (name === 'web_search') await this.#assertCanSpend(origin)
						this.#consumeToolSubrequest({ toolName: name })
					},
				}),
			})
		}
		return tools
	}

	/**
	 * Throws the ledger's notice when the agent may not spend now. Always the billed gate: what it guards
	 * (a web search, a summary on a credits model) is paid by hare even in a turn on the org's own key.
	 */
	async #assertCanSpend(origin: TurnOrigin) {
		const decision = await this.#gate(this.#loaded ?? (await this.#load()), origin)
		if (decision.action === 'refuse') throw new SpendRefusedError(decision.refusal)
	}

	/** Runs one approval or rejection at a time. */
	#decideCode<T>(decide: () => Promise<T>): Promise<T> {
		const run = this.#codeDecision.then(decide)
		this.#codeDecision = run.catch(() => undefined)
		return run
	}

	/** Code runs waiting for approval, with the full arguments of the action each is waiting on. */
	@callable()
	override async pendingExecutions(executionId?: string) {
		if (!this.codemode) this.#codeExecution(null, 'user')
		return super.pendingExecutions(executionId)
	}

	/**
	 * Approves the action a code run is waiting on and resumes the run. `seq` is that action's, from
	 * `pendingExecutions`. The definition is read again first, so a tool turned off since the run paused stays off.
	 */
	@callable()
	override async approveExecution(executionId: string, seq?: number): Promise<unknown> {
		return this.#decideCode(async () => {
			const problem = await this.#codeApprovalProblem(executionId, seq)
			return problem === null
				? super.approveExecution(executionId)
				: { status: 'error', executionId, error: problem }
		})
	}

	/** Rejects the action a code run is waiting on, which ends the run. Works while the agent is suspended. */
	@callable()
	override async rejectExecution(
		executionId: string,
		reason?: string,
		options?: Parameters<Think<Env>['rejectExecution']>[2],
	): Promise<unknown> {
		return this.#decideCode(async () => {
			if (!this.codemode) this.#codeExecution(null, 'user')
			return super.rejectExecution(executionId, reason, options)
		})
	}

	/** Checks an approval against the agent as it is now and rebuilds the runtime for it; null when it may run. */
	async #codeApprovalProblem(executionId: string, seq: number | undefined) {
		try {
			const loaded = await this.#load()
			const { def, row } = loaded
			if (this.#approvalResolver(def)(CODE_EXECUTION_TOOL_NAME) === 'never')
				return 'Code execution is turned off for this agent.'
			await this.#assertCanSpend('user')
			await this.#readyMcp(def, row.organizationId)
			const code = this.#codeExecution(def, 'user')
			if (!code) return 'Code execution is not available here.'
			return approvalProblem(await code.runtime.pending(executionId), seq)
		} catch (error) {
			if (error instanceof AgentUnavailableError) return error.message
			throw error
		}
	}

	/** Switchable tools built per turn according to the agent definition, and its sub-agents. */
	#definitionTools(def: AgentDefinition): ToolSet {
		const tools = this.#builtinTools(def)
		if (
			!this.#readSubAgentIdentity() &&
			(def.subAgents.agents.length > 0 || def.subAgents.workers.length > 0)
		) {
			Object.assign(tools, this.#subAgentTools(def))
		}
		return tools
	}

	#builtinTools(def: AgentDefinition): ToolSet {
		const tools: ToolSet = {}
		if (def.tools.webSearch) {
			const search = this.webSearchTool()
			const execute = search.execute
			tools.web_search = {
				...search,
				...(execute && {
					// Charged per call that returns, at the platform price (HARE_WEB_SEARCH_MICRO_USD) plus markup.
					execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
						// A turn on the org's own key skips the spend gate, but a search is paid by hare.
						const turn = this.activeTurn?.requestId
						const billing = turn ? this.#billing.get(turn) : undefined
						if (billing?.unbilled) await this.#assertCanSpend(billing.origin)
						const output: unknown = await execute(input, options)
						await this.#chargeWebSearch(options.toolCallId)
						return output
					},
				}),
			}
		}
		if (def.tools.webFetch) {
			tools.web_fetch = webFetchTool({ binding: this.getAIBinding() })
		}
		if (def.tools.browser) {
			const browser = this.browserTool(def.tools.browserEngine)
			if (browser) tools.browser = browser
		}
		if (def.tools.reminders) {
			Object.assign(tools, this.#reminderTools(def))
		}
		return tools
	}

	/** The declared sub-agents a top-level parent may delegate to. */
	#usableSubAgents({ def, row }: Loaded) {
		return def.subAgents.agents.flatMap((entry) => {
			const summary = this.#subAgents.get(entry.agentId)
			return entry.agentId !== row.agentId &&
				summary &&
				summary.organizationId === row.organizationId &&
				summary.status !== 'suspended'
				? [{ entry, summary }]
				: []
		})
	}

	/**
	 * One tool per declared sub-agent (depth 1). The target id, parent id, user id, and org id are bound
	 * from the parent's loaded definition and identity — never taken from model input.
	 */
	#subAgentTools(def: AgentDefinition): ToolSet {
		const loaded = this.#loaded
		if (!loaded) return {}
		const identity = this.#identity()
		const ChildClass = this.constructor as ChatCapableAgentClass
		const inputSchema = z.object({
			task: z.string().min(1).describe('The task to delegate to this sub-agent'),
		})
		const tools: ToolSet = {}
		const used = new Set<string>()
		for (const { entry, summary } of this.#usableSubAgents(loaded)) {
			const baseName = `ask_${subAgentSlug(summary.name, summary.agentId)}`
			let toolName = baseName
			for (let n = 2; used.has(toolName); n++) toolName = `${baseName}_${n}`
			used.add(toolName)
			const description = [
				`Delegate a task to ${summary.name}.`,
				summary.description,
				entry.mode === 'background'
					? 'Runs in the background and posts its result back here when finished.'
					: '',
			]
				.filter(Boolean)
				.join(' ')
			const wrapInput = (task: string): SubAgentInput => ({
				__hareSubAgent: true,
				task,
				subAgentId: summary.agentId,
				parentAgentId: loaded.row.agentId,
				userId: identity.userId,
				orgId: loaded.row.organizationId,
			})
			if (entry.mode === 'wait') {
				const base = agentTool(ChildClass, {
					description,
					displayName: summary.name,
					inputSchema,
				})
				const baseExecute = base.execute
				if (!baseExecute) throw new Error(`Sub-agent tool ${toolName} has no execute handler`)
				tools[toolName] = {
					...base,
					execute: async (
						input: { task: string },
						execOptions: Parameters<typeof baseExecute>[1],
					) => {
						const budget = this.#consumeSubAgentSpawns(1, def.subAgents.threadMaxSpawns)
						if (!budget.allowed) {
							return `Sub-agent spawn budget exceeded for this thread (${budget.used}/${def.subAgents.threadMaxSpawns}).`
						}
						return baseExecute(wrapInput(input.task), execOptions)
					},
				}
			} else {
				tools[toolName] = tool({
					description,
					inputSchema,
					execute: async (input: { task: string }, execOptions) => {
						const budget = this.#consumeSubAgentSpawns(1, def.subAgents.threadMaxSpawns)
						if (!budget.allowed) {
							return `Sub-agent spawn budget exceeded for this thread (${budget.used}/${def.subAgents.threadMaxSpawns}).`
						}
						const runId = execOptions.toolCallId
							? `agent-tool:${execOptions.toolCallId}`
							: undefined
						return this.runAgentTool(ChildClass, {
							input: wrapInput(input.task),
							runId,
							parentToolCallId: execOptions.toolCallId,
							display: { name: summary.name },
							detached: subAgentDetachedConfig(def, entry),
						})
					},
				})
			}
		}

		for (const worker of def.subAgents.workers) {
			const slug = subAgentSlug(worker.name, 'worker')
			const perKindMax = worker.maxConcurrent ?? def.subAgents.maxConcurrent
			const inlineWorker: InlineWorkerConfig = {
				name: worker.name,
				instructions:
					worker.instructions ??
					`You are worker "${worker.name}". Complete the delegated task concisely and report the result.`,
				...(worker.modelId && { modelId: worker.modelId }),
				toolsAllowlist: [...worker.toolsAllowlist],
			}
			const wrapWorkerInput = (task: string): SubAgentInput => ({
				__hareSubAgent: true,
				task,
				subAgentId: loaded.row.agentId,
				parentAgentId: loaded.row.agentId,
				userId: identity.userId,
				orgId: loaded.row.organizationId,
				inlineWorker,
			})

			let askName = `ask_${slug}`
			for (let n = 2; used.has(askName); n++) askName = `ask_${slug}_${n}`
			used.add(askName)

			let spawnName = `spawn_${slug}`
			for (let n = 2; used.has(spawnName); n++) spawnName = `spawn_${slug}_${n}`
			used.add(spawnName)

			const singleBase = agentTool(ChildClass, {
				description: `Delegate a task to inline worker ${worker.name}. ${worker.description}`,
				displayName: worker.name,
				inputSchema,
			})
			const singleExecute = singleBase.execute
			if (!singleExecute) throw new Error(`Inline worker tool ${askName} has no execute handler`)

			tools[askName] =
				worker.mode === 'wait'
					? {
							...singleBase,
							execute: async (
								input: { task: string },
								execOptions: Parameters<typeof singleExecute>[1],
							) => {
								const budget = this.#consumeSubAgentSpawns(1, def.subAgents.threadMaxSpawns)
								if (!budget.allowed) {
									return `Sub-agent spawn budget exceeded for this thread (${budget.used}/${def.subAgents.threadMaxSpawns}).`
								}
								return singleExecute(wrapWorkerInput(input.task), execOptions)
							},
						}
					: tool({
							description: `Delegate a background task to inline worker ${worker.name}. ${worker.description}`,
							inputSchema,
							execute: async (input: { task: string }, execOptions) => {
								const budget = this.#consumeSubAgentSpawns(1, def.subAgents.threadMaxSpawns)
								if (!budget.allowed) {
									return `Sub-agent spawn budget exceeded for this thread (${budget.used}/${def.subAgents.threadMaxSpawns}).`
								}
								const runId = execOptions.toolCallId
									? `agent-tool:${execOptions.toolCallId}`
									: undefined
								return this.runAgentTool(ChildClass, {
									input: wrapWorkerInput(input.task),
									runId,
									parentToolCallId: execOptions.toolCallId,
									display: { name: worker.name },
									detached: subAgentDetachedConfig(def, { mode: 'background' }),
								})
							},
						})

			const batchSchema = z.object({
				tasks: z
					.array(z.string().min(1))
					.min(1)
					.max(perKindMax)
					.describe(`Up to ${perKindMax} independent tasks to run in parallel on ${worker.name}`),
			})
			tools[spawnName] = tool({
				description: `Spawn up to ${perKindMax} parallel "${worker.name}" workers. ${worker.description}`,
				inputSchema: batchSchema,
				execute: async (input: { tasks: string[] }, execOptions) => {
					const budget = this.#consumeSubAgentSpawns(
						input.tasks.length,
						def.subAgents.threadMaxSpawns,
					)
					if (!budget.allowed) {
						return `Sub-agent spawn budget exceeded for this thread (${budget.used}/${def.subAgents.threadMaxSpawns}).`
					}
					if (worker.mode === 'background') {
						return Promise.all(
							input.tasks.map((task, idx) =>
								this.runAgentTool(ChildClass, {
									input: wrapWorkerInput(task),
									runId: execOptions.toolCallId
										? `agent-tool:${execOptions.toolCallId}:${idx}`
										: undefined,
									parentToolCallId: execOptions.toolCallId,
									display: { name: `${worker.name} #${idx + 1}` },
									detached: subAgentDetachedConfig(def, { mode: 'background' }),
								}),
							),
						)
					}
					return Promise.all(
						input.tasks.map((task, idx) =>
							singleExecute(wrapWorkerInput(task), {
								...execOptions,
								toolCallId: execOptions.toolCallId
									? `${execOptions.toolCallId}:${idx}`
									: `worker:${idx}`,
							}),
						),
					)
				},
			})
		}
		return tools
	}

	/** The web search tool, through the named gateway when configured. */
	protected webSearchTool(): Tool {
		const gateway = resolveGatewayId(this.env)
		return webSearchTool({
			binding: this.getAIBinding(),
			...(gateway && { gateway }),
		})
	}

	/**
	 * Registers this thread's Chromium browser, which keeps its tabs and logins between turns. It opens nothing
	 * until the tool runs, so a Kitesurf agent never starts it. Lifecycle capabilities can only be added at
	 * construction, before the definition is known.
	 */
	#installBrowser(): Browser | undefined {
		if (!this.env.BROWSER || !this.env.LOADER) return undefined
		const browser = new Browser({ provider: browserRun(this.env.BROWSER) })
		this.lifecycle.use(browser)
		return browser
	}

	/** The browser tool on `engine`, or undefined on a deployment without the `BROWSER` and `LOADER` bindings. */
	protected browserTool(engine: BrowserEngine): Tool | undefined {
		const { BROWSER: binding, LOADER: loader } = this.env
		if (engine === 'kitesurf') {
			return binding && loader ? kitesurfTool({ binding, loader }) : undefined
		}
		const browser = this.#browser
		if (!browser || !loader) return undefined
		return withoutScreenshots(browserTool({ browser, loader }))
	}

	async #chargeWebSearch(toolCallId: string) {
		const loaded = this.#loaded
		if (!loaded) return
		const turn = this.activeTurn?.requestId
		const billing = (turn && this.#billing.get(turn)) || (await this.#billingFor(loaded, []))
		const price = parseWebSearchMicroUsd(this.env.HARE_WEB_SEARCH_MICRO_USD)
		await this.#charge(loaded, {
			meter: 'web_search',
			ref: `${turn ?? 'no-turn'}:${toolCallId}:web_search`,
			cost: exactCost([{ qty: 1, price, per: 1 }]),
			billing,
			qty: { calls: 1 },
			...(turn && { turn }),
		})
	}

	#reminderTools(def: AgentDefinition): ToolSet {
		const view = (s: Schedule<ReminderPayload>) => ({
			id: s.id,
			description: s.payload.description,
			type: s.type,
			nextAt: new Date(s.time * 1000).toISOString(),
			...(s.type === 'cron' && { cron: s.cron }),
		})
		const reminders = () =>
			this.getSchedules<ReminderPayload>().filter((s) => s.callback === REMINDER_CALLBACK)
		return {
			schedule_reminder: tool({
				description:
					'Set a reminder or a recurring check-in. When it comes due it wakes you as a new turn carrying its description. ' +
					'Use `delayed` for a relative time (in 20 minutes), `scheduled` for a date and time (ISO 8601 with an offset; list_reminders gives the current time and agent timezone), or `cron` for a recurring one (five fields, always UTC — convert from the agent timezone first).',
				inputSchema: scheduleSchema,
				execute: async ({ description, when }) => {
					checkReminderLimit({ existingCount: reminders().length, when })
					let at: Date | string | number
					if (when.type === 'scheduled') at = new Date(when.date)
					else if (when.type === 'delayed') at = when.delayInSeconds
					else if (when.type === 'cron') at = when.cron
					else throw new Error('Say when the reminder should come due')
					return view(await this.schedule<ReminderPayload>(at, REMINDER_CALLBACK, { description }))
				},
			}),
			list_reminders: tool({
				description:
					'List the reminders and recurring check-ins you have set, with the current time and timezone.',
				inputSchema: z.object({}),
				execute: async () => ({
					now: new Date().toISOString(),
					timezone: def.timezone,
					reminders: reminders().map(view),
				}),
			}),
			cancel_reminder: tool({
				description: 'Cancel a reminder or recurring check-in by its id, from list_reminders.',
				inputSchema: z.object({ id: z.string() }),
				execute: async ({ id }) => {
					if (!reminders().some((s) => s.id === id)) throw new Error(`No reminder with id ${id}`)
					return { cancelled: await this.cancelSchedule(id) }
				},
			}),
		}
	}

	/** A reminder came due: submit it as a new turn, idempotent on the schedule id and fire time. */
	async runReminder(payload: ReminderPayload, schedule: Schedule<ReminderPayload>) {
		// Turned off: nothing runs, and a recurring reminder resumes if the setting is turned back on. An agent
		// that cannot load is refused, with its reason, in beforeTurn.
		if ((await this.#peek())?.tools.reminders === false) return
		// The turn is gated and charged in beforeTurn and onStepEnd like any other.
		const message = {
			id: crypto.randomUUID(),
			role: 'user' as const,
			parts: [
				{
					type: 'text' as const,
					text: reminderPrompt({
						description: payload.description,
						recurring: schedule.type === 'cron' || schedule.type === 'interval',
					}),
				},
			],
			metadata: {
				source: 'schedule',
				scheduleId: schedule.id,
				firedAt: Date.now(),
			},
		}
		try {
			await this.runTurn({
				mode: 'submit',
				input: message,
				idempotencyKey: `schedule:${schedule.id}:${schedule.time}`,
				metadata: { source: 'schedule', scheduleId: schedule.id },
			})
		} catch (error) {
			if (!(error instanceof AgentUnavailableError)) throw error
			console.warn(`Reminder ${schedule.id} not run: ${error.message}`)
		}
	}

	/**
	 * Accepts a verified Standard Webhooks event for this agent's main thread.
	 * Verifies `orgId` matches D1 before running or holding. While a voice call is active,
	 * events are persisted in `hare_pending_events` and delivered after hangup. A workflow with a webhook
	 * trigger takes the event instead, call or not: its steps run in threads of their own.
	 */
	async handleEvent(event: {
		webhookId: string
		timestamp: number
		body: string
		orgId: string
	}): Promise<{ status: 'queued' | 'held' | 'started' }> {
		const loaded = await this.#load()
		if (loaded.row.organizationId !== event.orgId) {
			throw new AgentUnavailableError('Webhook event organization does not match agent')
		}
		const workflow = loaded.def.workflows.find((w) => w.triggers.webhook)
		if (workflow) {
			await this.#workflowRuns.trigger({
				owner: this.#runOwner(loaded),
				definition: workflow,
				trigger: 'webhook',
				input: eventInput(event),
				idempotencyKey: event.webhookId,
			})
			return { status: 'started' }
		}
		const receivedAt = Date.now()
		const prompt = formatEventPrompt({
			webhookId: event.webhookId,
			timestamp: event.timestamp,
			body: event.body,
		})
		const metadata = {
			origin: 'event' as const,
			webhookId: event.webhookId,
			receivedAt,
		}
		if (this.#calls.size > 0) {
			this.#ensurePendingEventsTable()
			this.sql`INSERT OR IGNORE INTO hare_pending_events (webhook_id, prompt, metadata, received_at)
				VALUES (${event.webhookId}, ${prompt}, ${JSON.stringify(metadata)}, ${receivedAt})`
			return { status: 'held' }
		}
		await this.#submitEventTurn({ webhookId: event.webhookId, prompt, metadata })
		return { status: 'queued' }
	}

	#runOwner(loaded: Loaded) {
		const { agentId, userId } = this.#identity()
		return { orgId: loaded.row.organizationId, agentId, userId }
	}

	async #submitEventTurn(event: {
		webhookId: string
		prompt: string
		metadata: { origin: 'event'; webhookId: string; receivedAt: number }
	}) {
		await this.runTurn({
			mode: 'submit',
			input: {
				id: crypto.randomUUID(),
				role: 'user' as const,
				parts: [{ type: 'text' as const, text: event.prompt }],
				metadata: event.metadata,
			},
			idempotencyKey: `webhook:${event.webhookId}`,
			metadata: { origin: 'event', webhookId: event.webhookId },
		})
	}

	#ensurePendingEventsTable() {
		if (this.#pendingEventsReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_pending_events (
			webhook_id TEXT PRIMARY KEY,
			prompt TEXT NOT NULL,
			metadata TEXT NOT NULL,
			received_at INTEGER NOT NULL)`
		this.#pendingEventsReady = true
	}

	async #flushPendingEvents() {
		if (this.#calls.size > 0) return
		this.#ensurePendingEventsTable()
		const rows = this.sql<{
			webhookId: string
			prompt: string
			metadata: string
			receivedAt: number
		}>`SELECT webhook_id AS webhookId, prompt, metadata, received_at AS receivedAt
			FROM hare_pending_events ORDER BY received_at ASC`
		for (const row of rows) {
			if (this.#calls.size > 0) return
			let metadata: { origin: 'event'; webhookId: string; receivedAt: number }
			try {
				metadata = JSON.parse(row.metadata) as typeof metadata
			} catch {
				metadata = { origin: 'event', webhookId: row.webhookId, receivedAt: row.receivedAt }
			}
			try {
				await this.#submitEventTurn({
					webhookId: row.webhookId,
					prompt: row.prompt,
					metadata,
				})
				this.sql`DELETE FROM hare_pending_events WHERE webhook_id = ${row.webhookId}`
			} catch (error) {
				if (error instanceof AgentUnavailableError) {
					console.warn(`Held webhook event ${row.webhookId} not run: ${error.message}`)
					this.sql`DELETE FROM hare_pending_events WHERE webhook_id = ${row.webhookId}`
					continue
				}
				throw error
			}
		}
	}

	static readonly #SCHEDULE_GROUP = 'hare'
	/** A throwaway group for checking one row at a time; it never keeps a job. */
	static readonly #SCHEDULE_PROBE_GROUP = 'hare-validate'

	#schedulesTableReady = false

	#ensureSchedulesTable() {
		if (this.#schedulesTableReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_schedules (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			prompt TEXT NOT NULL,
			schedule TEXT NOT NULL,
			timezone TEXT,
			enabled INTEGER NOT NULL DEFAULT 1,
			last_run_at INTEGER,
			last_error TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			workflow TEXT
		)`
		// Tables made before scheduled workflows lack the column.
		const columns = this.sql<{ name: string }>`PRAGMA table_info(hare_schedules)`
		if (!columns.some((c) => c.name === 'workflow'))
			this.sql`ALTER TABLE hare_schedules ADD COLUMN workflow TEXT`
		this.#schedulesTableReady = true
	}

	/** The named workflow of the active definition; a scheduled task may name only one that exists. */
	#requireWorkflow(def: AgentDefinition, name: string) {
		const workflow = def.workflows.find((w) => w.name === name)
		if (!workflow) throw new Error(`This agent has no workflow named "${name}".`)
		return workflow
	}

	/** The caller's org role for this agent, or null when not a member. */
	async #scheduleRole(loaded: Loaded): Promise<string | null> {
		const { userId } = this.#identity()
		return memberRoleForOrg(createDb(this.env.DB), {
			organizationId: loaded.row.organizationId,
			userId,
		})
	}

	#declaredSchedulesSource(): DeclaredSchedules {
		this.#ensureSchedulesTable()
		const rows = this.sql<{
			id: string
			schedule: string
			timezone: string | null
		}>`SELECT id, schedule, timezone FROM hare_schedules WHERE enabled = 1`
		const declared: DeclaredSchedules = {}
		for (const row of rows) {
			declared[row.id] = {
				schedule: row.schedule as DeclaredScheduleExpression,
				...(row.timezone ? { timezone: row.timezone } : {}),
				run: (ctx) => this.#runDeclaredSchedule(row.id, ctx),
			}
		}
		return declared
	}

	/**
	 * Declares the enabled rows to the SDK, which rejects the whole set when any one row is invalid.
	 * The default timezone is a plain string because the SDK resolves it again at every occurrence, and
	 * every row that needs a zone stores its own.
	 */
	async #reconcileSchedules(defaultTimezone: string) {
		await declareSchedules(this.scheduler, () => this.#declaredSchedulesSource(), {
			group: HareChat.#SCHEDULE_GROUP,
			defaultTimezone,
		})
	}

	/**
	 * Re-arms the schedules when the agent wakes. It runs in onStart, where a throw drops the frame or
	 * alarm that woke the agent, so it never throws and reads nothing from D1.
	 */
	async #reconcileSchedulesOnStart() {
		try {
			const [table] = this.sql<{ name: string }>`
				SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hare_schedules'
			`
			if (!table) return
			const count =
				this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM hare_schedules WHERE enabled = 1`.at(0)
					?.n ?? 0
			if (count === 0) return
			try {
				await this.#reconcileSchedules(DEFAULTS.timezone)
			} catch (error) {
				console.error('Reconciling scheduled tasks on start failed, checking each one', error)
				await this.#disableRejectedSchedules()
				await this.#reconcileSchedules(DEFAULTS.timezone).catch((again: unknown) => {
					// No single row was at fault: keep them enabled and show the owner why none is armed.
					const message = again instanceof Error ? again.message : String(again)
					this.sql`UPDATE hare_schedules SET last_error = ${message} WHERE enabled = 1`
					throw again
				})
			}
		} catch (error) {
			console.error('Reconciling scheduled tasks on start failed', error)
		}
	}

	/**
	 * Finds the rows the SDK rejects by declaring each alone, and turns them off with the reason. One
	 * bad row would otherwise stop every schedule, and the SDK's error does not name it. The flag is
	 * durable because the SDK reads the rows again at every occurrence; turning a row back on goes
	 * through `updateScheduledTask`, which validates it.
	 */
	async #disableRejectedSchedules() {
		const problemWith = (row: { id: string; schedule: string; timezone: string | null }) =>
			declareSchedules(
				this.scheduler,
				{
					[row.id]: {
						schedule: row.schedule as DeclaredScheduleExpression,
						...(row.timezone ? { timezone: row.timezone } : {}),
						run: async () => {},
					},
				},
				{ group: HareChat.#SCHEDULE_PROBE_GROUP, defaultTimezone: DEFAULTS.timezone },
			).then(
				() => null,
				(error: unknown) => (error instanceof Error ? error.message : String(error)),
			)
		try {
			// A known-good schedule goes first. If that is rejected too, the failure is not about any
			// row (storage, the alarm), so no row is turned off for it.
			const controlFails = async () =>
				(await problemWith({ id: 'control', schedule: 'every 1 hour', timezone: null })) !== null
			if (await controlFails()) return
			const rows = this.sql<{ id: string; schedule: string; timezone: string | null }>`
				SELECT id, schedule, timezone FROM hare_schedules WHERE enabled = 1`
			for (const row of rows) {
				const problem = await problemWith(row)
				if (problem === null) continue
				// Checked again after each rejection, so a failure that began midway is not blamed on a row.
				if (await controlFails()) return
				console.error(`Scheduled task ${row.id} disabled on start: ${problem}`)
				this.sql`UPDATE hare_schedules SET enabled = 0,
					last_error = ${`Schedule disabled: ${problem}`}, updated_at = ${Date.now()}
					WHERE id = ${row.id}`
			}
		} finally {
			// An empty declaration cancels whatever the checks armed in the throwaway group.
			await declareSchedules(this.scheduler, {}, { group: HareChat.#SCHEDULE_PROBE_GROUP }).catch(
				(error: unknown) => console.error('Clearing the schedule check group failed', error),
			)
		}
	}

	#armedSchedulesById() {
		const map = new Map<string, { nextRunAt: number; timezone?: string }>()
		for (const info of listDeclaredSchedules(this.scheduler)) {
			if (info.group !== HareChat.#SCHEDULE_GROUP) continue
			map.set(info.name, { nextRunAt: info.nextRunAt, timezone: info.timezone })
		}
		return map
	}

	@callable()
	async listScheduledTasks() {
		await this.#load()
		this.#ensureSchedulesTable()
		const armedById = this.#armedSchedulesById()
		const rows = this.sql<{
			id: string
			name: string
			prompt: string
			schedule: string
			timezone: string | null
			enabled: number
			lastRunAt: number | null
			lastError: string | null
			createdAt: number
			workflow: string | null
		}>`SELECT id, name, prompt, schedule, timezone, enabled, workflow,
			last_run_at AS lastRunAt, last_error AS lastError, created_at AS createdAt
			FROM hare_schedules`
		return rows
			.map((r) => {
				const armed = r.enabled === 1 ? armedById.get(r.id) : undefined
				return {
					id: r.id,
					name: r.name,
					prompt: r.prompt,
					schedule: r.schedule,
					timezone: armed?.timezone ?? r.timezone,
					enabled: r.enabled === 1,
					nextRunAt: armed?.nextRunAt ?? null,
					lastRunAt: r.lastRunAt,
					lastError: r.lastError,
					workflow: r.workflow,
					_createdAt: r.createdAt,
				}
			})
			.sort((a, b) => {
				if (a.nextRunAt === null && b.nextRunAt !== null) return 1
				if (a.nextRunAt !== null && b.nextRunAt === null) return -1
				if (a.nextRunAt !== null && b.nextRunAt !== null && a.nextRunAt !== b.nextRunAt) {
					return a.nextRunAt - b.nextRunAt
				}
				return a._createdAt - b._createdAt
			})
			.map(({ _createdAt: _, ...rest }) => rest)
	}

	@callable()
	async createScheduledTask(input: {
		name: string
		prompt: string
		schedule: string
		timezone?: string
		/** Runs this workflow with `prompt` as its input, instead of a chat turn. */
		workflow?: string | null
	}) {
		const loaded = await this.#load()
		const def = loaded.def
		const role = await this.#scheduleRole(loaded)
		if (role !== 'owner') throw new Error('Only the organization owner can add scheduled tasks.')
		if (!def.schedules.enabled) throw new Error('Scheduled tasks are turned off for this agent.')
		const name = input.name.trim()
		const prompt = input.prompt.trim()
		const schedule = input.schedule.trim()
		if (!name || name.length > 80)
			throw new Error('A schedule needs a name of at most 80 characters.')
		if (!prompt || prompt.length > 2000)
			throw new Error('A schedule needs a prompt of at most 2000 characters.')
		if (!schedule) throw new Error('A schedule expression is required.')
		const intervalProblem = checkScheduleMinInterval(schedule, def.schedules.minIntervalMinutes)
		if (intervalProblem) throw new Error(intervalProblem)
		const workflow = input.workflow ?? null
		if (workflow !== null) this.#requireWorkflow(def, workflow)
		const timezone =
			isIntervalScheduleExpression(schedule) || hasInlineTimezone(schedule)
				? null
				: input.timezone?.trim() || def.timezone
		this.#ensureSchedulesTable()
		const count = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM hare_schedules`.at(0)?.n ?? 0
		if (count >= def.schedules.maxPerAgent)
			throw new Error(`This agent already has ${def.schedules.maxPerAgent} scheduled tasks.`)
		const id = crypto.randomUUID()
		const now = Date.now()
		this
			.sql`INSERT INTO hare_schedules (id, name, prompt, schedule, timezone, enabled, created_at, updated_at, workflow)
			VALUES (${id}, ${name}, ${prompt}, ${schedule}, ${timezone}, 1, ${now}, ${now}, ${workflow})`
		try {
			await this.#reconcileSchedules(def.timezone)
		} catch (error) {
			this.sql`DELETE FROM hare_schedules WHERE id = ${id}`
			throw error
		}
		const armed = this.#armedSchedulesById().get(id)
		return {
			id,
			name,
			prompt,
			schedule,
			timezone: armed?.timezone ?? timezone,
			enabled: true,
			nextRunAt: armed?.nextRunAt ?? null,
			lastRunAt: null,
			lastError: null,
			workflow,
		}
	}

	@callable()
	async updateScheduledTask(input: {
		id: string
		name?: string
		prompt?: string
		schedule?: string
		timezone?: string
		enabled?: boolean
		/** Null goes back to a chat turn; omitted keeps what the task has. */
		workflow?: string | null
	}) {
		const loaded = await this.#load()
		const def = loaded.def
		const role = await this.#scheduleRole(loaded)
		if (role !== 'owner') throw new Error('Only the organization owner can edit scheduled tasks.')
		this.#ensureSchedulesTable()
		const [row] = this.sql<{
			id: string
			name: string
			prompt: string
			schedule: string
			timezone: string | null
			enabled: number
			lastRunAt: number | null
			lastError: string | null
			workflow: string | null
		}>`SELECT id, name, prompt, schedule, timezone, enabled, workflow,
			last_run_at AS lastRunAt, last_error AS lastError
			FROM hare_schedules WHERE id = ${input.id}`
		if (!row) throw new Error('No such scheduled task.')
		const name = input.name?.trim() ?? row.name
		const prompt = input.prompt?.trim() ?? row.prompt
		const schedule = input.schedule?.trim() ?? row.schedule
		const enabled = input.enabled ?? row.enabled === 1
		const workflow = input.workflow === undefined ? row.workflow : input.workflow
		if (!name || name.length > 80)
			throw new Error('A schedule needs a name of at least 1 and at most 80 characters.')
		if (!prompt || prompt.length > 2000)
			throw new Error('A schedule needs a prompt of at most 2000 characters.')
		if (!schedule) throw new Error('A schedule expression is required.')
		if (enabled) {
			if (!def.schedules.enabled) throw new Error('Scheduled tasks are turned off for this agent.')
			const intervalProblem = checkScheduleMinInterval(schedule, def.schedules.minIntervalMinutes)
			if (intervalProblem) throw new Error(intervalProblem)
		}
		// A task whose workflow is gone can still be paused and edited, but not turned on again.
		if (workflow !== null && (workflow !== row.workflow || (enabled && row.enabled !== 1)))
			this.#requireWorkflow(def, workflow)
		const timezone =
			isIntervalScheduleExpression(schedule) || hasInlineTimezone(schedule)
				? null
				: input.timezone !== undefined
					? input.timezone.trim() || def.timezone
					: row.timezone || def.timezone
		// A task armed afresh (turned on, or given a new time or workflow) no longer has the problem last recorded.
		const rearmed =
			enabled &&
			(row.enabled !== 1 ||
				schedule !== row.schedule ||
				timezone !== row.timezone ||
				workflow !== row.workflow)
		const now = Date.now()
		this.sql`UPDATE hare_schedules SET name = ${name}, prompt = ${prompt}, schedule = ${schedule},
			timezone = ${timezone}, enabled = ${enabled ? 1 : 0}, updated_at = ${now}, workflow = ${workflow}
			WHERE id = ${row.id}`
		try {
			await this.#reconcileSchedules(def.timezone)
		} catch (error) {
			this.sql`UPDATE hare_schedules SET name = ${row.name}, prompt = ${row.prompt},
				schedule = ${row.schedule}, timezone = ${row.timezone}, enabled = ${row.enabled},
				workflow = ${row.workflow}
				WHERE id = ${row.id}`
			throw error
		}
		if (rearmed) this.sql`UPDATE hare_schedules SET last_error = NULL WHERE id = ${row.id}`
		const armed = enabled ? this.#armedSchedulesById().get(row.id) : undefined
		return {
			id: row.id,
			name,
			prompt,
			schedule,
			timezone: armed?.timezone ?? timezone,
			enabled,
			nextRunAt: armed?.nextRunAt ?? null,
			lastRunAt: row.lastRunAt,
			lastError: rearmed ? null : row.lastError,
			workflow,
		}
	}

	@callable()
	async deleteScheduledTask(input: { id: string }) {
		const loaded = await this.#load()
		const role = await this.#scheduleRole(loaded)
		if (role !== 'owner') throw new Error('Only the organization owner can delete scheduled tasks.')
		this.#ensureSchedulesTable()
		const [row] = this.sql<{ id: string }>`SELECT id FROM hare_schedules WHERE id = ${input.id}`
		if (!row) throw new Error('No such scheduled task.')
		this.sql`DELETE FROM hare_schedules WHERE id = ${row.id}`
		await this.#reconcileSchedules(loaded.def.timezone)
		return { deleted: true }
	}

	/** Fires one scheduled task via the Agents SDK Scheduler: a gated, metered turn, or a workflow run. */
	async #runDeclaredSchedule(id: string, ctx: DeclaredScheduleContext) {
		this.#ensureSchedulesTable()
		const [row] = this.sql<{
			name: string
			prompt: string
			enabled: number
			workflow: string | null
		}>`SELECT name, prompt, enabled, workflow FROM hare_schedules WHERE id = ${id}`
		if (!row || row.enabled !== 1) return
		const firedAt = Date.now()
		let lastError: string | null = null
		try {
			const loaded = await this.#load()
			if (!loaded.def.schedules.enabled) {
				lastError = 'Scheduled tasks are turned off for this agent.'
			} else {
				const decision = await this.#gate(loaded, 'event', {
					unbilled: await this.#runsOnOwnKey(loaded),
				})
				if (decision.action === 'refuse') {
					lastError = decision.refusal.message
				} else if (row.workflow !== null) {
					await this.#workflowRuns.trigger({
						owner: this.#runOwner(loaded),
						definition: this.#requireWorkflow(loaded.def, row.workflow),
						trigger: 'schedule',
						input: row.prompt,
						idempotencyKey: ctx.idempotencyKey,
					})
				} else {
					const message = {
						id: crypto.randomUUID(),
						role: 'user' as const,
						parts: [{ type: 'text' as const, text: row.prompt }],
						metadata: {
							source: 'schedule',
							scheduleId: id,
							scheduleName: row.name,
							firedAt,
							scheduledFor: ctx.scheduledFor,
						},
					}
					await this.runTurn({
						mode: 'submit',
						input: message,
						idempotencyKey: ctx.idempotencyKey,
						metadata: { source: 'schedule', scheduleId: id },
					})
				}
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error)
		}
		this
			.sql`UPDATE hare_schedules SET last_run_at = ${firedAt}, last_error = ${lastError} WHERE id = ${id}`
	}

	/** Test hook to invoke a declared schedule occurrence directly inside workerd. */
	async runScheduledTaskForTest(id: string, scheduledFor = Date.now()) {
		await this.#runDeclaredSchedule(id, {
			name: id,
			scheduledFor,
			scheduledForDate: new Date(scheduledFor),
			occurrenceKey: `${id}:${scheduledFor}`,
			idempotencyKey: `schedule:test:${id}:${scheduledFor}`,
			schedule: 'every day at 09:00',
			scheduleKind: 'wall-clock',
		})
	}

	/** Reloads the definition and refuses the turn when the agent may not run. Runs for every attempt. */
	override async beforeTurn(ctx: TurnContext): Promise<TurnConfig | void> {
		try {
			return await this.#beforeTurnInner(ctx)
		} catch (error) {
			if (ctx.requestId) this.#turnBudgets.delete(ctx.requestId)
			const refusal = runRefusalOf(error)
			if (refusal && ctx.requestId && isApiChannel(this.activeTurn?.channel))
				this.#runRefusals.set(ctx.requestId, refusal)
			throw error
		}
	}

	async #beforeTurnInner(ctx: TurnContext): Promise<TurnConfig | void> {
		const turn = ctx.requestId ?? null
		const origin = turnOriginFor({
			trigger: ctx.trigger,
			channel: this.activeTurn?.channel,
			voiceChannel: VOICE_CHANNEL,
		})
		const loaded = await this.#load()
		const { def, row } = loaded
		this.#turnMaxSteps = def.loop.maxSteps
		// A turn whose model runs on the org's own provider key or gateway is not billed, so it is not
		// gated on the balance or a spend cap either. A voice turn is the exception: hare pays for its
		// speech. A stored key that cannot be used does not unlock the gate; it fails the turn below.
		const ownKey =
			this.activeTurn?.channel !== VOICE_CHANNEL &&
			(await this.#runsOnOwnKey(loaded).catch((error: unknown) => {
				if (error instanceof ByokError) return false
				throw error
			}))
		const decision = await this.#gate(loaded, origin, { unbilled: ownKey })
		if (decision.action === 'refuse') throw new SpendRefusedError(decision.refusal)
		const turnModelId = decision.downgraded ? def.model.fallbackId : def.model.id
		const checkFallback = !decision.downgraded && def.model.fallbackId !== turnModelId
		const [{ markupBps: bps, prices }, byokLegs] = await Promise.all([
			this.#billingFor(loaded, [def.model.id, def.model.fallbackId]),
			// Resolve BYOK legs fail-closed before any model call: a missing, revoked, or invalid
			// key throws here, so the turn never falls through to Unified Billing credits.
			this.#resolveByokLegs(row.organizationId, [
				turnModelId,
				...(checkFallback ? [def.model.fallbackId] : []),
			]),
		])
		const turnLeg = byokLegs.get(turnModelId)
		const turnByok = turnLeg?.kind === 'byok'
		// No unmetered spend: refuse the turn if the selected model has no catalog price and no BYOK key.
		// A BYOK leg needs no price: the org's own key or gateway pays the provider, and its steps are
		// recorded as zero `byok_fee` rows with credential `byok`, priced in the catalog or not.
		if (!prices.has(turnModelId) && !turnByok) {
			const provider = byokProviderOf(turnModelId)
			throw new AgentUnavailableError(
				`Model ${turnModelId} has no catalog price and cannot run turns.${
					provider
						? ` Save a provider key (BYOK) for ${provider} to run it on your own key or gateway.`
						: ''
				}`,
			)
		}
		const billing: TurnBilling = {
			markupBps: bps,
			prices,
			modelId: turnModelId,
			byokModelIds: new Set(),
			unbilled: ownKey && turnByok,
			origin,
		}
		const fallbackByok = byokLegs.get(def.model.fallbackId)?.kind === 'byok'
		const allowFallback = checkFallback && (prices.has(def.model.fallbackId) || fallbackByok)
		const byokOf = (id: string): ModelSpec['byok'] | undefined => {
			const leg = byokLegs.get(id)
			return leg?.kind === 'byok' ? leg : undefined
		}
		for (const [id, leg] of byokLegs) if (leg.kind === 'byok') billing.byokModelIds.add(id)
		const model = this.languageModel(
			this.#spec(
				turnModelId,
				turn,
				allowFallback,
				origin,
				byokOf(turnModelId),
				allowFallback ? byokOf(def.model.fallbackId) : undefined,
			),
		)
		if (turn) {
			this.#billing.set(turn, billing)
			this.#turnBudgets.set(turn, createSubrequestBudget(this.subrequestBudgetConfig()))
			this.#ensureTurnTable()
			this.sql`INSERT OR IGNORE INTO hare_turns (request_id, version_id, model, origin, started_at)
				VALUES (${turn}, ${row.versionId}, ${turnModelId}, ${origin}, ${Date.now()})`
			const run = {
				id: this.#runId(turn),
				orgId: row.organizationId,
				agentId: row.agentId,
				trigger: this.#runTrigger(ctx.trigger),
				model: turnModelId,
				at: new Date(),
			}
			this.#logRun((db) => startAgentRun(db, run))
		}
		const sub = this.#readSubAgentIdentity()
		if (sub) await this.#loadProxiedMcp(sub, def)
		else await this.#readyMcp(def, row.organizationId)
		const config = await super.beforeTurn(ctx)
		const tools = this.#turnTools(ctx, def, config?.activeTools, origin)
		const db = createDb(this.env.DB)
		const now = Date.now()
		const { skills: activeSkills, staleSlugs } = await listAgentSkills(db, {
			agentId: row.agentId,
			status: 'active',
			now,
		})
		if (staleSlugs.length > 0) {
			this.ctx.waitUntil(
				archiveStaleAgentSkills(db, now, { agentId: row.agentId }).catch((error: unknown) =>
					console.error('Archiving stale agent skills failed', error),
				),
			)
		}
		const skillsPrompt = formatSkillsPromptSection(activeSkills)
		const turnInstructions = skillsPrompt
			? `${tools.instructions ?? ctx.system}\n\n${skillsPrompt}`
			: tools.instructions
		const invokedSkill = await applyInvokedSkillToTurnMessages({
			db,
			agentId: row.agentId,
			messages: ctx.messages,
			activeSkills,
			now,
		})
		const nonChat = isNonChatTurn({
			trigger: ctx.trigger,
			channel: isApiChannel(this.activeTurn?.channel) ? API_CHANNEL : this.activeTurn?.channel,
			voiceChannel: VOICE_CHANNEL,
		})
		const structuredOutput =
			nonChat && def.responseSchema !== null ? buildStructuredOutput(def.responseSchema) : undefined
		if (turn && structuredOutput) {
			this.#structuredTurns.set(turn, { wait: isApiChannel(this.activeTurn?.channel) })
		}
		// Step gate: after each charged step, stop when the balance or a cap is exhausted. A step starts only with
		// a positive balance, so the overdraft is at most one step per turn in flight.
		// Think checks stop conditions as a step settles, before onStepEnd charges it, so the gate counts that
		// step's cost as pending, at the dearer of the two models that may have answered it.
		const stepGate = async ({ steps }: { steps: ReadonlyArray<{ usage?: unknown }> }) => {
			const last = steps.at(-1)
			const charged = this.#chargedSteps.has(`${turn}:${steps.length - 1}`)
			const pending =
				last && !charged
					? Math.max(
							...[def.model.id, def.model.fallbackId].map((id) => {
								// A BYOK leg's step costs nothing here, listed price or not.
								if (billing.byokModelIds.has(id)) return 0
								const price = billing.prices.get(id) as TokenPrice | undefined
								return price
									? chargeMicroUsd(tokenCost(usageOf(last.usage), price), billing.markupBps)
									: 0
							}),
						)
					: 0
			const gate = await this.#gate(loaded, origin, {
				pendingMicroUsd: pending,
				unbilled: billing.unbilled,
			})
			return gate.action === 'refuse'
		}
		// Hard backstop: only stops the loop if even reserved final-reply headroom is spent.
		// Regular exhaustion winds down gracefully in `beforeStep` with tools disabled.
		const budgetHardStop = () => {
			const budget = turn ? this.#turnBudgets.get(turn) : undefined
			return budget ? budget.remainingTotal() <= 0 : false
		}
		const attachments = await resolveModelMessageAttachments({
			messages: invokedSkill?.messages ?? ctx.messages,
			orgId: row.organizationId,
			agentId: row.agentId,
			workspaceEnabled: def.tools.workspace,
			readFile: (fileId) =>
				this.#readAttachmentForTurn({
					orgId: row.organizationId,
					agentId: row.agentId,
					fileId,
				}),
		})
		const overrideMessages = attachments.changed ? attachments.messages : invokedSkill?.messages
		return {
			...config,
			...tools,
			...(turnInstructions !== undefined && { instructions: turnInstructions }),
			...(overrideMessages ? { messages: overrideMessages } : {}),
			model,
			...(def.loop.maxSteps !== undefined ? { maxSteps: def.loop.maxSteps } : {}),
			// Mirror requestTimeoutMs onto AI SDK timeout when no AI Gateway is configured (self-host parity).
			// A BYOK leg that calls its provider directly skips the gateway, so it needs the same.
			...((!resolveGatewayId(this.env) ||
				(turnLeg?.kind === 'byok' && isDirectByokLeg(turnLeg))) && {
				timeout: { firstChunkMs: def.model.requestTimeoutMs },
			}),
			stopWhen: [...(config?.stopWhen ? [config.stopWhen].flat() : []), stepGate, budgetHardStop],
			...(structuredOutput !== undefined ? { output: structuredOutput } : {}),
		}
	}

	/**
	 * Force a final text answer on the last allowed step (or when the outbound subrequest budget is spent),
	 * instead of letting the model start another tool call and hit maxSteps or Cloudflare's subrequest ceiling
	 * with no assistant text at all. Clearing `activeTools` alongside `toolChoice: 'none'` causes Think / AI SDK
	 * to omit `tools` from the model payload at the schema level.
	 */
	override async beforeStep(ctx: PrepareStepContext) {
		// A recovered or retried turn starts its model calls again at step 0: forget the charges of the attempt
		// that was cut off so the step gate does not count this attempt's first step as already charged.
		if (ctx.stepNumber === 0) this.#forgetChargedSteps(this.activeTurn?.requestId)
		const maxSteps = this.#turnMaxSteps ?? this.maxSteps
		const budget = this.#currentBudget()
		const atStepLimit = maxSteps > 0 && ctx.stepNumber >= maxSteps - 1
		const budgetExhausted = budget ? budget.isExhausted() : false
		if (atStepLimit || budgetExhausted) {
			budget?.tryConsume({ cost: 1, kind: 'llm', label: 'final-step', allowReserve: true })
			return {
				activeTools: [],
				toolChoice: 'none' as const,
				messages: [
					...ctx.messages,
					{
						role: 'user' as const,
						content: budgetExhausted ? BUDGET_EXHAUSTED_NOTE : LAST_STEP_NOTE,
					},
				],
			}
		}
		if (budget) {
			const debit = budget.tryConsume({ cost: 1, kind: 'llm', label: `step-${ctx.stepNumber}` })
			if (!debit.ok) {
				budget.tryConsume({ cost: 1, kind: 'llm', label: 'final-step', allowReserve: true })
				return {
					activeTools: [],
					toolChoice: 'none' as const,
					messages: [...ctx.messages, { role: 'user' as const, content: BUDGET_EXHAUSTED_NOTE }],
				}
			}
		}
	}

	/** Records the model that answered (the fallback when the chat model failed first) and charges the step. */
	override async onStepEnd(ctx: StepContext) {
		await super.onStepEnd(ctx)
		const turn =
			(ctx as StepContext & { requestId?: string }).requestId ?? this.activeTurn?.requestId
		const answeredBy = answeringModel(ctx.providerMetadata)
		const gatewayLogId = gatewayLogIdOf(ctx.providerMetadata)
		if (turn && answeredBy) {
			this.#ensureTurnTable()
			this.sql`UPDATE hare_turns SET answered_by = ${answeredBy},
				fallback = CASE WHEN model = ${answeredBy} THEN 0 ELSE 1 END
				WHERE request_id = ${turn}`
		}
		if (turn) {
			const { input, output } = usageOf(ctx.usage)
			this.#updateRun(turn, { inputTokens: input, outputTokens: output })
		}
		const loaded = this.#loaded
		const billing = turn ? this.#billing.get(turn) : undefined
		const step = (ctx as { stepNumber?: number }).stepNumber ?? 0
		if (turn && loaded && billing) {
			const model = answeredBy ?? billing.modelId
			const price = billing.prices.get(model) as TokenPrice | undefined
			const byok = billing.byokModelIds.has(model)
			if (price || byok) {
				const meter = byok ? 'byok_fee' : 'tokens'
				const charged = this.#charge(loaded, {
					// A BYOK step is recorded at zero even when the catalog lists a price for its model.
					meter,
					ref: this.#stepChargeRef(turn, meter, gatewayLogId),
					cost: price && !byok ? tokenCost(usageOf(ctx.usage), price) : exactCost([]),
					billing,
					turn,
					step,
					model,
					fallback: model !== loaded.def.model.id,
					...(gatewayLogId && { gatewayLogId }),
					...(byok && { credential: 'byok' as const }),
				})
				await charged
				this.#chargedSteps.add(`${turn}:${step}`)
			} else {
				console.error(`No catalog price for ${model}; step not charged`)
			}
		}
	}

	override onChatError(error: unknown) {
		return formatModelChatError(error)
	}

	/** Counts the call for the org's activity; an MCP tool is counted under its server and own name. */
	override async afterToolCall(ctx: ToolCallResultContext) {
		await super.afterToolCall(ctx)
		const turn = ctx.requestId ?? this.activeTurn?.requestId
		if (!turn) return
		// `call_tool` runs a tool found by search: count the tool it ran.
		const target = (ctx.input as { name?: unknown } | undefined)?.name
		const name =
			ctx.toolName === 'call_tool' && typeof target === 'string' && target in this.#reachable
				? target
				: ctx.toolName
		const mcp = this.#mcpEntries().find((entry) => mcpToolKey(entry) === name)
		const [server, tool] = mcp ? [mcp.serverId, mcp.name] : ['', name]
		const counts = this.#toolCounts.get(turn) ?? []
		this.#toolCounts.set(turn, counts)
		let count = counts.find((c) => c.server === server && c.tool === tool)
		if (!count) {
			count = { server, tool, calls: 0, failures: 0 }
			counts.push(count)
		}
		count.calls += 1
		if (ctx.toolOutput.type === 'tool-error') count.failures += 1
	}

	/** A run's id in `agent_runs`. */
	#runId(turn: string) {
		return `${this.#identity().agentId}:${turn}`
	}

	/** What started the active turn. A schedule or webhook marks the message it submits. */
	#runTrigger(trigger: string | undefined): RunTrigger {
		if (this.#readSubAgentIdentity()) return 'sub_agent'
		const channel = this.activeTurn?.channel
		if (channel === API_CHANNEL) return 'api'
		if (channel === VOICE_CHANNEL) return 'voice'
		if (trigger === 'scheduled') return 'schedule'
		if (trigger !== 'submission') return 'chat'
		const metadata = this.messages.filter((m) => m.role === 'user').at(-1)?.metadata as
			{ source?: unknown; webhookId?: unknown } | undefined
		if (metadata?.source === 'schedule') return 'schedule'
		return metadata?.webhookId ? 'webhook' : 'chat'
	}

	/** Adds a turn's usage and tool calls so far to `agent_runs`, closing the run when `status` is given. */
	#updateRun(
		turn: string,
		update: Pick<Parameters<typeof updateAgentRun>[1], 'inputTokens' | 'outputTokens' | 'status'>,
	) {
		const tools = this.#toolCounts.get(turn)
		this.#toolCounts.delete(turn)
		const at = new Date()
		this.#logRun((db) =>
			updateAgentRun(db, { id: this.#runId(turn), at, ...update, ...(tools && { tools }) }),
		)
	}

	/** Mirrors a run to D1 in order and off the turn's path: a failure is logged and never fails the turn. */
	#logRun(write: (db: ReturnType<typeof createDb>) => Promise<void>) {
		this.#runLog = this.#runLog
			.then(async () => write(createDb(this.env.DB)))
			.catch((error: unknown) => console.error('Could not record agent run', error))
		this.ctx.waitUntil(this.#runLog)
	}

	override async onChatResponse(result: ChatResponseResult) {
		try {
			await super.onChatResponse(result)
		} catch (error) {
			this.#reportPostTurnFailure('hook', error)
		}
		try {
			this.#updateRun(result.requestId, { status: result.status })
		} catch (error) {
			this.#reportPostTurnFailure('hook', error)
		}
		try {
			this.#billing.delete(result.requestId)
			const budget = this.#turnBudgets.get(result.requestId)
			if (budget) {
				this.#lastBudgetSnapshot = budget.snapshot()
				this.#turnBudgets.delete(result.requestId)
			}
			this.#forgetChargedSteps(result.requestId)
			const structured = this.#structuredTurns.get(result.requestId)
			this.#structuredTurns.delete(result.requestId)
			let structuredJson: string | null = null
			if (structured && !structured.wait && result.status === 'completed') {
				const output = this.harness.operationOutput(this.harness.session().id, result.requestId)
				if (output !== undefined) structuredJson = JSON.stringify(output)
			}
			this.#ensureTurnTable()
			if (structuredJson !== null) {
				this.sql`UPDATE hare_turns SET status = ${result.status}, ended_at = ${Date.now()},
					structured_output = ${structuredJson}
					WHERE request_id = ${result.requestId}`
			} else {
				this.sql`UPDATE hare_turns SET status = ${result.status}, ended_at = ${Date.now()}
					WHERE request_id = ${result.requestId}`
			}
		} catch (error) {
			this.#reportPostTurnFailure('hook', error)
		}
		// Single push trigger point: only when a top-level turn completes with no connected client
		// (a connected client already sees the reply; sub-agent child facets never push directly). An isolated
		// run answers its caller, and its reply is not in the chat the push would open.
		if (
			result.status === 'completed' &&
			!this.#readSubAgentIdentity() &&
			!this.#isIsolatedRun() &&
			![...this.getConnections()].length
		) {
			this.#notifyPush(() => ({
				title: this.#loaded?.def.name || 'Hare',
				previewText: result.message.parts
					.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
					.map((part) => part.text)
					.join(' '),
				url: `/chat/${encodeURIComponent(this.#identity().agentId)}`,
			}))
		}
	}

	/** Tells the member that a workflow waits for them. Open chats do not show runs, so it does not look for one. */
	#notifyApproval({ runId, workflow, message }: ApprovalNeeded) {
		this.#notifyPush(() => ({
			title: `Approval needed: ${workflow}`,
			previewText: message,
			url: `/workflows/${encodeURIComponent(this.#identity().agentId)}?run=${encodeURIComponent(runId)}`,
		}))
	}

	/** Sends the member a Web Push in the background, when the platform has keys for it. */
	#notifyPush(notification: () => PushNotification) {
		const vapid = this.vapidConfig()
		if (!vapid.privateKey || !vapid.publicKey || !vapid.subject) return
		this.#runPostTurnTask('push', () => this.#deliverPush(notification(), vapid))
	}

	/** Bounded per request; reports the failures that the push helper itself only logs as warnings. */
	async #deliverPush(
		notification: PushNotification,
		vapid: { publicKey?: string; privateKey?: string; subject?: string },
	) {
		const failures: unknown[] = []
		const boundedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const controller = new AbortController()
			const timeoutError = new Error(
				`Push notification timed out after ${POST_TURN_PUSH_TIMEOUT_MS}ms`,
			)
			let timer: ReturnType<typeof setTimeout> | undefined
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort(timeoutError)
					reject(timeoutError)
				}, POST_TURN_PUSH_TIMEOUT_MS)
			})
			try {
				const response = await Promise.race([
					this.pushFetch(input, { ...init, signal: controller.signal }),
					timeout,
				])
				if (!response.ok && response.status !== 404 && response.status !== 410) {
					failures.push(new Error(`Push endpoint returned ${response.status}`))
				}
				return response
			} catch (error) {
				failures.push(error)
				throw error
			} finally {
				if (timer !== undefined) clearTimeout(timer)
			}
		}
		try {
			const hareHosts = [this.env.HARE_WEB_ORIGIN, this.env.HARE_AGENTS_ORIGIN].filter(
				(v): v is string => Boolean(v?.trim()),
			)
			await notifyUser({
				db: createDb(this.env.DB),
				userId: this.#identity().userId,
				...notification,
				vapidPublicKey: vapid.publicKey!,
				vapidPrivateKey: vapid.privateKey!,
				vapidSubject: vapid.subject!,
				allowEndpoint: (endpoint) => mcpUrlProblem(endpoint, { hareHosts }) === null,
				fetch: boundedFetch,
			})
		} catch (error) {
			failures.push(error)
		}
		for (const failure of failures) this.#reportPostTurnFailure('push', failure)
	}

	/** Runs post-turn work on waitUntil so it never delays the reply or a following turn. */
	#runPostTurnTask(kind: PostTurnErrorKind, task: () => Promise<void>) {
		const run = (async () => {
			try {
				await task()
			} catch (error) {
				this.#reportPostTurnFailure(kind, error)
			}
		})()
		try {
			this.ctx.waitUntil(run)
		} catch (error) {
			this.#reportPostTurnFailure('hook', error)
		}
	}

	/** Logs and records a post-turn failure and tells connected clients, never throwing into the turn path. */
	#reportPostTurnFailure(kind: PostTurnErrorKind, error: unknown) {
		const message = error instanceof Error ? error.message : String(error)
		if (kind === 'compaction') console.error('Session compaction failed', error)
		else if (kind === 'push') console.error('Push notification failed', error)
		else console.error('Post-turn hook failed', error)
		const createdAt = Date.now()
		try {
			this.#ensurePostTurnErrorsTable()
			this.sql`INSERT INTO hare_post_turn_errors (kind, message, created_at)
				VALUES (${kind}, ${message}, ${createdAt})`
		} catch (recordError) {
			console.error('Post-turn failure could not be recorded', recordError)
		}
		try {
			this.broadcast(JSON.stringify({ type: 'hare_post_turn_error', kind, message, createdAt }))
		} catch (broadcastError) {
			console.error('Post-turn failure could not be broadcast', broadcastError)
		}
	}

	#ensurePostTurnErrorsTable() {
		if (this.#postTurnErrorsReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_post_turn_errors (
			id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, message TEXT NOT NULL,
			created_at INTEGER NOT NULL)`
		this.#postTurnErrorsReady = true
	}

	/** Recent post-turn failures, newest first, so compaction/push errors are visible even with no client. */
	@callable()
	getPostTurnErrors(limit = 20) {
		this.#ensurePostTurnErrorsTable()
		const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100)
		return this.sql<{ kind: PostTurnErrorKind; message: string; createdAt: number }>`
			SELECT kind, message, created_at AS createdAt FROM hare_post_turn_errors
			ORDER BY id DESC LIMIT ${n}`
	}

	/** VAPID configuration from Worker env; no-op when unconfigured. */
	protected vapidConfig(): {
		publicKey?: string
		privateKey?: string
		subject?: string
	} {
		return {
			publicKey: this.env.VAPID_PUBLIC_KEY?.trim() || undefined,
			privateKey: this.env.VAPID_PRIVATE_KEY?.trim() || undefined,
			subject: this.env.VAPID_SUBJECT?.trim() || defaultVapidSubject(this.env.HARE_WEB_ORIGIN),
		}
	}

	/** Outgoing fetch seam for Web Push delivery so tests can mock push endpoints at the boundary. */
	protected pushFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
		return fetch(input, init)
	}

	/** Forgets the steps charged in an attempt of one turn, so a retry's steps are counted fresh. */
	#forgetChargedSteps(turn: string | undefined) {
		if (!turn) return
		for (const key of this.#chargedSteps)
			if (key.startsWith(`${turn}:`)) this.#chargedSteps.delete(key)
	}

	/**
	 * The ledger ref for one model call's charge: the AI Gateway log id when the provider reported one, so a
	 * call that is reported twice charges once; otherwise the turn's persisted `charge_seq` counter, so a
	 * recovered turn's retried step gets a ref of its own instead of colliding with the dropped attempt.
	 */
	#stepChargeRef(turn: string, meter: 'tokens' | 'byok_fee', gatewayLogId: string | undefined) {
		if (gatewayLogId) return `${turn}:log:${gatewayLogId}:${meter}`
		this.#ensureTurnTable()
		const seq = this.sql<{ charge_seq: number }>`UPDATE hare_turns SET charge_seq = charge_seq + 1
			WHERE request_id = ${turn} RETURNING charge_seq`.at(0)?.charge_seq
		// No turn row (a turn that never reached beforeTurn): a random ref still keeps the charge unique.
		return seq === undefined
			? `${turn}:call:${crypto.randomUUID()}:${meter}`
			: `${turn}:seq:${seq}:${meter}`
	}

	/** Closes turns left without an end by an eviction or deploy; they are no longer running. */
	#sweepIncompleteTurns() {
		this.#ensureTurnTable()
		const swept = this.sql<{ requestId: string }>`UPDATE hare_turns
			SET status = 'interrupted', ended_at = ${Date.now()} WHERE ended_at IS NULL
			RETURNING request_id AS requestId`
		for (const { requestId } of swept) this.#updateRun(requestId, { status: 'interrupted' })
	}

	#ensureTurnTable() {
		if (this.#turnTableReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_turns (
			request_id TEXT PRIMARY KEY, version_id TEXT NOT NULL, model TEXT NOT NULL,
			answered_by TEXT, fallback INTEGER NOT NULL DEFAULT 0, status TEXT,
			started_at INTEGER NOT NULL, ended_at INTEGER, cost_micro_usd INTEGER NOT NULL DEFAULT 0,
			origin TEXT NOT NULL DEFAULT 'user', structured_output TEXT, charge_seq INTEGER NOT NULL DEFAULT 0)`
		// Tables made before the ledger lack the cost column.
		const columns = this.sql<{ name: string }>`PRAGMA table_info(hare_turns)`
		if (!columns.some((c) => c.name === 'cost_micro_usd'))
			this.sql`ALTER TABLE hare_turns ADD COLUMN cost_micro_usd INTEGER NOT NULL DEFAULT 0`
		if (!columns.some((c) => c.name === 'origin'))
			this.sql`ALTER TABLE hare_turns ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'`
		if (!columns.some((c) => c.name === 'structured_output'))
			this.sql`ALTER TABLE hare_turns ADD COLUMN structured_output TEXT`
		if (!columns.some((c) => c.name === 'charge_seq'))
			this.sql`ALTER TABLE hare_turns ADD COLUMN charge_seq INTEGER NOT NULL DEFAULT 0`
		this.#turnTableReady = true
	}

	/**
	 * Recent turns, newest first: the model asked, the model that answered, whether it was the fallback, and
	 * what the turn was charged in micro-USD (markup included).
	 */
	@callable()
	getTurns(limit = 20) {
		this.#ensureTurnTable()
		const n = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100)
		return this.sql<{
			requestId: string
			versionId: string
			model: string
			answeredBy: string | null
			fallback: number
			status: string | null
			startedAt: number
			endedAt: number | null
			costMicroUsd: number
			origin: TurnOrigin
			structuredOutput: string | null
		}>`SELECT request_id AS requestId, version_id AS versionId, model, answered_by AS answeredBy,
			fallback, status, started_at AS startedAt, ended_at AS endedAt, cost_micro_usd AS costMicroUsd,
			origin, structured_output AS structuredOutput
			FROM hare_turns ORDER BY started_at DESC LIMIT ${n}`.map((t) => ({
			...t,
			fallback: t.fallback === 1,
			structuredOutput:
				t.structuredOutput !== null ? (JSON.parse(t.structuredOutput) as unknown) : null,
		}))
	}

	/**
	 * Runs a non-chat API turn (`channel: 'api'`), enforcing `def.responseSchema` when defined.
	 * Invalid model output surfaces as `status: 'error'` rather than being silently coerced.
	 * With an `idempotencyKey`, a repeat of the same prompt gets the first run's result and runs nothing.
	 */
	async runAgentTurn(input: {
		prompt: string
		files?: ReadonlyArray<{ url: string; mediaType: string; filename?: string }>
		idempotencyKey?: string
		origin?: 'api' | 'event'
	}): Promise<AgentRunOutcome> {
		const { prompt, files, idempotencyKey: key } = input
		const channel = input.origin === 'event' ? API_EVENT_CHANNEL : API_CHANNEL
		const turnInput: string | UIMessage =
			files && files.length > 0
				? {
						id: crypto.randomUUID(),
						role: 'user',
						parts: [
							...(prompt.trim() ? [{ type: 'text' as const, text: prompt }] : []),
							...files.map((file) => ({
								type: 'file' as const,
								url: file.url,
								mediaType: file.mediaType,
								...(file.filename ? { filename: file.filename } : {}),
							})),
						],
					}
				: prompt
		const fingerprint = files && files.length > 0 ? JSON.stringify({ prompt, files }) : prompt
		if (!key) {
			return this.#finishRun(await this.runTurn({ mode: 'wait', input: turnInput, channel }))
		}
		this.#ensureRunKeysTable()
		const [known] = this.sql<{ prompt: string; result: string | null }>`
			SELECT prompt, result FROM hare_run_keys WHERE key = ${key}`
		if (known && known.prompt !== fingerprint) {
			return {
				ok: false,
				kind: 'unavailable',
				status: 'CONFLICT',
				message: 'This idempotency key was already used with a different prompt.',
			}
		}
		if (known?.result) return JSON.parse(known.result) as AgentRunOutcome
		const running = this.#keyedRuns.get(key)
		if (running) return running
		this.sql`INSERT OR IGNORE INTO hare_run_keys (key, prompt, created_at)
			VALUES (${key}, ${fingerprint}, ${Date.now()})`
		const run = this.#runKeyed({ input: turnInput, key, channel }).finally(() =>
			this.#keyedRuns.delete(key),
		)
		this.#keyedRuns.set(key, run)
		return run
	}

	/**
	 * Runs a keyed turn once. The submission is durable, so a retry after an eviction waits for the same turn.
	 * A turn that failed or was refused frees its key, so the next retry runs again.
	 */
	async #runKeyed(run: {
		input: string | UIMessage
		key: string
		channel: string
	}): Promise<AgentRunOutcome> {
		const { input, key, channel } = run
		const submit = async () => {
			if (await this.ctx.storage.get(RUN_STOPPED_KEY)) return undefined
			const submission = await this.runTurn({
				mode: 'submit',
				input,
				channel,
				idempotencyKey: `${API_CHANNEL}:${key}`,
			})
			// Stopped while submitting: end the turn the stop could not see.
			if (await this.ctx.storage.get(RUN_STOPPED_KEY))
				await this.cancelSubmission(submission.submissionId)
			return submission
		}
		let submission = await submit()
		// Failed in an earlier life of this instance, before its key could be freed.
		if (submission && !submission.accepted && submission.status === 'error') {
			await this.deleteSubmission(submission.submissionId)
			submission = await submit()
		}
		if (!submission) return RUN_STOPPED
		const { submissionId } = submission
		const session = this.harness.session()
		const settled = await session.wait(submissionId)
		const done = settled.status === 'done'
		const message = done ? this.messages.find((m) => m.id === settled.messageId) : undefined
		const output = done ? this.harness.operationOutput(session.id, submissionId) : undefined
		const stopped =
			settled.status !== 'done' && (settled.reason === 'aborted' || settled.reason === 'withdrawn')
		let outcome: AgentRunOutcome | undefined
		try {
			outcome = await this.#finishRun({
				requestId: submissionId,
				status: done ? 'completed' : stopped ? 'aborted' : 'error',
				continuation: false,
				...(message && { message }),
				...(output !== undefined && { output }),
			})
			return outcome
		} finally {
			// Nobody stops an isolated run by hand, so one cut short there is worth running again.
			if (outcome?.ok && (done || !this.#isIsolatedRun())) {
				this.sql`UPDATE hare_run_keys SET result = ${JSON.stringify(outcome)} WHERE key = ${key}`
			} else {
				await this.deleteSubmission(submissionId)
				this.sql`DELETE FROM hare_run_keys WHERE key = ${key}`
			}
		}
	}

	#isIsolatedRun() {
		return this.name.includes('.api:')
	}

	/** Everything this instance has spent. In an isolated run's instance that is the run, failed attempts included. */
	#totalCost() {
		this.#ensureTurnTable()
		return (
			this.sql<{
				cost: number
			}>`SELECT COALESCE(SUM(cost_micro_usd), 0) AS cost FROM hare_turns`.at(0)?.cost ?? 0
		)
	}

	#ensureRunKeysTable() {
		this.sql`CREATE TABLE IF NOT EXISTS hare_run_keys (
			key TEXT PRIMARY KEY, prompt TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL)`
	}

	/** A settled API turn as the caller sees it: its reply, or why it was refused. Throws when it failed. */
	async #finishRun(waitResult: TurnResult): Promise<AgentRunOutcome> {
		const refusal = this.#runRefusals.get(waitResult.requestId)
		this.#runRefusals.delete(waitResult.requestId)
		if (waitResult.status === 'error') {
			if (refusal) return { ok: false, ...refusal }
			throw new Error('Agent turn failed.')
		}
		const outputJson = waitResult.output !== undefined ? JSON.stringify(waitResult.output) : null
		if (waitResult.status === 'completed' && outputJson !== null) {
			this.#ensureTurnTable()
			this.sql`UPDATE hare_turns SET structured_output = ${outputJson}
				WHERE request_id = ${waitResult.requestId}`
		}
		this.#ensureTurnTable()
		const [turnRow] = this.sql<{
			model: string
			answeredBy: string | null
			fallback: number
			costMicroUsd: number
		}>`SELECT model, answered_by AS answeredBy, fallback, cost_micro_usd AS costMicroUsd
			FROM hare_turns WHERE request_id = ${waitResult.requestId} LIMIT 1`
		const text =
			waitResult.message?.parts
				.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
				.map((p) => p.text)
				.join('') ?? ''
		return {
			ok: true,
			result: {
				requestId: waitResult.requestId,
				status: waitResult.status,
				text,
				outputJson,
				model: turnRow?.model ?? null,
				answeredBy: turnRow?.answeredBy ?? null,
				fallback: turnRow ? turnRow.fallback === 1 : false,
				costMicroUsd: this.#isIsolatedRun() ? this.#totalCost() : (turnRow?.costMicroUsd ?? 0),
			},
		}
	}

	/** For an isolated run's own instance: stops its turn, refuses any more, and returns all it spent. */
	async stopIsolatedRun(): Promise<number> {
		this.#stepFence.enter(this.name)
		try {
			await this.ctx.storage.put(RUN_STOPPED_KEY, true)
			for (const { submissionId } of await this.listSubmissions({ status: ['pending', 'running'] }))
				await this.cancelSubmission(submissionId)
			for (const row of this.#asyncTools.list(this.session.sessionId)) {
				if (row.status === 'running') {
					await this.#cancelAsyncToolRun(row.handleId)
				}
			}
			return this.#totalCost()
		} finally {
			this.#stepFence.leave(this.name)
		}
	}

	#asyncControlTools(): ToolSet {
		return {
			tool_status: tool({
				description:
					'Check the status and result of a background tool run started earlier in this thread.',
				inputSchema: z.object({
					handleId: z
						.string()
						.min(1)
						.describe('The handleId returned when the background tool started'),
				}),
				execute: async ({ handleId }) => {
					const row = this.#asyncTools.get(handleId)
					if (!row || row.threadId !== this.session.sessionId) {
						return { found: false, error: `No background tool run found for "${handleId}".` }
					}
					const elapsedMs = (row.endedAt ?? Date.now()) - row.startedAt
					return {
						found: true,
						handleId: row.handleId,
						toolCallId: row.toolCallId,
						toolName: row.toolName,
						status: row.status,
						startedAt: row.startedAt,
						deadlineAt: row.deadlineAt,
						elapsedMs,
						...(row.endedAt !== null && row.endedAt !== undefined && { endedAt: row.endedAt }),
						...(row.summary !== null && row.summary !== undefined && { summary: row.summary }),
						...(row.error !== null && row.error !== undefined && { error: row.error }),
					}
				},
			}),
			tool_cancel: tool({
				description: 'Cancel a running background tool by its handleId.',
				inputSchema: z.object({
					handleId: z.string().min(1).describe('The handleId of the background tool run to cancel'),
				}),
				execute: async ({ handleId }) => {
					const row = this.#asyncTools.get(handleId)
					if (!row || row.threadId !== this.session.sessionId) {
						return {
							handleId,
							cancelled: false,
							error: `No background tool run found for "${handleId}".`,
						}
					}
					const cancelled = await this.#cancelAsyncToolRun(handleId)
					return { handleId, status: cancelled ? 'cancelled' : row.status, cancelled }
				},
			}),
		}
	}

	#summarizeAsyncToolOutput(output: unknown): string {
		if (typeof output === 'string') return output
		try {
			return JSON.stringify(output, null, 2)
		} catch {
			return String(output)
		}
	}

	async #startAsyncToolRun(options: {
		def: AgentDefinition
		toolName: string
		toolCallId: string
		serverId: string | null
		turnId: string | null
		run: (signal: AbortSignal) => Promise<unknown>
	}): Promise<{ handleId: string; toolCallId: string; status: 'running' } | { error: string }> {
		const threadId = this.session.sessionId
		if (this.#asyncTools.countRunning(threadId) >= options.def.tools.async.maxConcurrent) {
			return {
				error: `Too many background tools running (max ${options.def.tools.async.maxConcurrent}). Wait for one to finish or cancel one with tool_cancel.`,
			}
		}
		const handleId = `tool_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
		const startedAt = Date.now()
		const config = toolDetachedConfig(options.def, options.toolName)
		const deadlineAt = startedAt + config.maxBudgetMs
		const schedule = await this.schedule<{ handleId: string }>(
			new Date(deadlineAt),
			'onAsyncToolDeadline',
			{ handleId },
		)
		this.#asyncTools.insert({
			handleId,
			threadId,
			toolCallId: options.toolCallId,
			toolName: options.toolName,
			serverId: options.serverId,
			startedAt,
			deadlineAt,
			scheduleId: schedule.id,
		})
		const controller = new AbortController()
		this.#asyncToolAborts.set(handleId, controller)
		this.broadcast(
			JSON.stringify(
				makeAsyncToolEventFrame({
					handleId,
					threadId,
					toolCallId: options.toolCallId,
					toolName: options.toolName,
					serverId: options.serverId,
					status: 'running',
					startedAt,
					deadlineAt,
				}),
			),
		)

		const task = (async () => {
			try {
				const output = await options.run(controller.signal)
				const endedAt = Date.now()
				const summary = this.#summarizeAsyncToolOutput(output)
				if (!this.#asyncTools.finish({ handleId, status: 'completed', endedAt, summary })) {
					return
				}
				await this.cancelSchedule(schedule.id).catch(() => false)
				this.broadcast(
					JSON.stringify(
						makeAsyncToolEventFrame({
							handleId,
							threadId,
							toolCallId: options.toolCallId,
							toolName: options.toolName,
							serverId: options.serverId,
							status: 'completed',
							startedAt,
							deadlineAt,
							endedAt,
							summary,
						}),
					),
				)
				await this.#deliverAsyncToolCompletion(
					{ handleId, threadId, toolName: options.toolName },
					{ status: 'completed', summary },
				)
			} catch (err) {
				if (controller.signal.aborted) return
				const endedAt = Date.now()
				const error =
					err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
				if (!this.#asyncTools.finish({ handleId, status: 'failed', endedAt, error })) {
					return
				}
				await this.cancelSchedule(schedule.id).catch(() => false)
				this.broadcast(
					JSON.stringify(
						makeAsyncToolEventFrame({
							handleId,
							threadId,
							toolCallId: options.toolCallId,
							toolName: options.toolName,
							serverId: options.serverId,
							status: 'failed',
							startedAt,
							deadlineAt,
							endedAt,
							error,
						}),
					),
				)
				await this.#deliverAsyncToolCompletion(
					{ handleId, threadId, toolName: options.toolName },
					{ status: 'failed', error },
				)
			} finally {
				this.#asyncToolAborts.delete(handleId)
			}
		})()

		this.ctx.waitUntil(task)
		return {
			handleId,
			toolCallId: options.toolCallId,
			status: 'running',
		}
	}

	/** Scheduled DO alarm callback enforcing `maxBudgetMs` on background tool runs even across hibernation. */
	async onAsyncToolDeadline(payload: { handleId: string }) {
		const row = this.#asyncTools.get(payload.handleId)
		if (!row || row.status !== 'running') return
		this.#asyncToolAborts.get(payload.handleId)?.abort('budget-exceeded')
		this.#asyncToolAborts.delete(payload.handleId)
		const endedAt = Date.now()
		if (!this.#asyncTools.finish({ handleId: payload.handleId, status: 'timed_out', endedAt })) {
			return
		}
		this.broadcast(
			JSON.stringify(
				makeAsyncToolEventFrame({
					handleId: row.handleId,
					threadId: row.threadId,
					toolCallId: row.toolCallId,
					toolName: row.toolName,
					serverId: row.serverId,
					status: 'timed_out',
					startedAt: row.startedAt,
					deadlineAt: row.deadlineAt,
					endedAt,
				}),
			),
		)
		await this.#deliverAsyncToolCompletion(row, { status: 'timed_out' })
	}

	async #cancelAsyncToolRun(handleId: string): Promise<boolean> {
		const row = this.#asyncTools.get(handleId)
		if (!row || row.status !== 'running') return false
		this.#asyncToolAborts.get(handleId)?.abort('cancelled')
		this.#asyncToolAborts.delete(handleId)
		const endedAt = Date.now()
		if (!this.#asyncTools.finish({ handleId, status: 'cancelled', endedAt })) return false
		if (row.scheduleId) {
			await this.cancelSchedule(row.scheduleId).catch(() => false)
		}
		this.broadcast(
			JSON.stringify(
				makeAsyncToolEventFrame({
					handleId: row.handleId,
					threadId: row.threadId,
					toolCallId: row.toolCallId,
					toolName: row.toolName,
					serverId: row.serverId,
					status: 'cancelled',
					startedAt: row.startedAt,
					deadlineAt: row.deadlineAt,
					endedAt,
				}),
			),
		)
		return true
	}

	async #deliverAsyncToolCompletion(
		run: { handleId: string; threadId: string; toolName: string },
		result: {
			status: Exclude<AsyncToolRunStatus, 'running'>
			summary?: string | null
			error?: string | null
		},
	) {
		const text = formatAsyncToolCompletion(run, result)
		if (!text) return
		// Isolated workflow step turns must never start a post-step turn after stopping or settling.
		if (this.#isIsolatedRun()) {
			if (await this.ctx.storage.get(RUN_STOPPED_KEY)) return
			const pending = await this.harness.session().pending()
			if (!pending.some((op) => op.status === 'running')) return
		}
		if (this.#stepFence.isFenced) {
			this.#asyncTools.queueDelivery(run.handleId, text)
			return
		}
		await this.#submitAsyncToolCompletion(run.handleId, text)
	}

	async #submitAsyncToolCompletion(handleId: string, text: string) {
		await this.#stepFence.runBehindFence(async () => {
			const session = this.harness.session()
			for (const op of await session.pending()) {
				if (op.status === 'running') await session.wait(op.operationId)
			}
			await this.submitMessages(
				[
					{
						id: crypto.randomUUID(),
						role: 'user',
						parts: [{ type: 'text', text }],
					},
				],
				{
					idempotencyKey: `async-tool-finish:${handleId}`,
					metadata: {
						source: 'async-tool',
						handleId,
					},
				},
			)
			this.#asyncTools.clearPendingDelivery(handleId)
		})
	}

	async #flushPendingAsyncToolDeliveries() {
		if (this.#stepFence.isFenced) return
		for (const item of this.#asyncTools.listPendingDeliveries(this.session.sessionId)) {
			await this.#submitAsyncToolCompletion(item.handleId, item.text).catch((err: unknown) =>
				console.error('Delivering fenced async tool completion failed', err),
			)
		}
	}

	async #reconcileAsyncToolsOnStart() {
		try {
			const now = Date.now()
			for (const row of this.#asyncTools.list(this.session.sessionId)) {
				if (row.status === 'running' && row.deadlineAt <= now) {
					await this.onAsyncToolDeadline({ handleId: row.handleId })
				}
			}
			await this.#flushPendingAsyncToolDeliveries()
		} catch (error) {
			console.error('Reconciling async tools on start failed', error)
		}
	}

	// Chat file attachments stored in this DO's SQLite workspace (`/workspace/uploads/...`).
	// None is callable from a client socket: all access is authorized by `hare-web` + `HareAgents` RPC.

	#ensureFilesTable() {
		if (this.#filesTableReady) return
		this.sql`CREATE TABLE IF NOT EXISTS hare_files (
			id TEXT PRIMARY KEY,
			org_id TEXT NOT NULL,
			agent_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			filename TEXT NOT NULL,
			media_type TEXT NOT NULL,
			size_bytes INTEGER NOT NULL,
			workspace_path TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`
		this.sql`CREATE INDEX IF NOT EXISTS hare_files_owner_created_idx
			ON hare_files (org_id, agent_id, user_id, created_at DESC)`
		this.#filesTableReady = true
	}

	async #readWorkspaceBytes(path: string): Promise<Uint8Array | null> {
		try {
			const result = await this.workspace.fs.readFile(path)
			if (result instanceof Uint8Array) return result
			const chunks: Uint8Array[] = []
			let total = 0
			for await (const chunk of result) {
				chunks.push(chunk)
				total += chunk.byteLength
			}
			if (chunks.length === 1 && chunks[0]) return chunks[0]
			const merged = new Uint8Array(total)
			let offset = 0
			for (const chunk of chunks) {
				merged.set(chunk, offset)
				offset += chunk.byteLength
			}
			return merged
		} catch (error) {
			if (
				typeof error === 'object' &&
				error !== null &&
				'code' in error &&
				(error as { code?: unknown }).code === 'ENOENT'
			) {
				return null
			}
			throw error
		}
	}

	async #readAttachmentForTurn(options: {
		orgId: string
		agentId: string
		fileId: string
	}): Promise<ResolvedStoredAttachment | null> {
		if (!isValidAttachmentId(options.fileId)) return null
		this.#ensureFilesTable()
		const [row] = this.sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size, workspace_path AS workspacePath
			FROM hare_files
			WHERE id = ${options.fileId} AND org_id = ${options.orgId} AND agent_id = ${options.agentId}
			LIMIT 1`
		if (!row) return null
		const bytes = await this.#readWorkspaceBytes(row.workspacePath)
		if (!bytes) return null
		return { ...row, bytes }
	}

	async storeAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		filename: string
		mediaType: string
		bytes: Uint8Array
	}): Promise<
		| {
				ok: true
				file: {
					id: string
					filename: string
					mediaType: string
					size: number
					workspacePath: string
					createdAt: string
				}
		  }
		| { ok: false; message: string }
	> {
		const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes)
		if (bytes.byteLength === 0) return { ok: false, message: 'File is empty.' }
		if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
			return { ok: false, message: 'File exceeds the 10 MB limit.' }
		}
		this.#ensureFilesTable()
		const used =
			this.sql<{ total: number }>`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM hare_files`.at(
				0,
			)?.total ?? 0
		if (used + bytes.byteLength > MAX_THREAD_FILE_BYTES) {
			return {
				ok: false,
				message: 'This thread has reached its attachment storage limit. Delete older files first.',
			}
		}
		const id = `file_${crypto.randomUUID()}`
		const safeFilename = sanitizeAttachmentFilename(input.filename, input.mediaType)
		const dir = `/workspace/uploads/${id}`
		const workspacePath = `${dir}/${safeFilename}`
		const createdAtMs = Date.now()
		await this.workspace.fs.mkdir(dir, { recursive: true })
		await this.workspace.fs.writeFile(workspacePath, bytes)
		this.sql`INSERT INTO hare_files (
			id, org_id, agent_id, user_id, filename, media_type, size_bytes, workspace_path, created_at
		) VALUES (
			${id}, ${input.orgId}, ${input.agentId}, ${input.userId}, ${safeFilename},
			${input.mediaType}, ${bytes.byteLength}, ${workspacePath}, ${createdAtMs}
		)`
		return {
			ok: true,
			file: {
				id,
				filename: safeFilename,
				mediaType: input.mediaType,
				size: bytes.byteLength,
				workspacePath,
				createdAt: new Date(createdAtMs).toISOString(),
			},
		}
	}

	async readAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{
		meta: {
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: string
		}
		bytes: Uint8Array
	} | null> {
		if (!isValidAttachmentId(input.fileId)) return null
		this.#ensureFilesTable()
		const [row] = this.sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: number
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size,
			workspace_path AS workspacePath, created_at AS createdAt
			FROM hare_files
			WHERE id = ${input.fileId}
				AND org_id = ${input.orgId}
				AND agent_id = ${input.agentId}
				AND user_id = ${input.userId}
			LIMIT 1`
		if (!row) return null
		const bytes = await this.#readWorkspaceBytes(row.workspacePath)
		if (!bytes) return null
		return {
			meta: {
				id: row.id,
				filename: row.filename,
				mediaType: row.mediaType,
				size: row.size,
				workspacePath: row.workspacePath,
				createdAt: new Date(row.createdAt).toISOString(),
			},
			bytes,
		}
	}

	async listAttachments(input: { orgId: string; agentId: string; userId: string }): Promise<
		Array<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: string
		}>
	> {
		this.#ensureFilesTable()
		return this.sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: number
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size,
			workspace_path AS workspacePath, created_at AS createdAt
			FROM hare_files
			WHERE org_id = ${input.orgId} AND agent_id = ${input.agentId} AND user_id = ${input.userId}
			ORDER BY created_at DESC
			LIMIT 200`.map((row) => ({
			id: row.id,
			filename: row.filename,
			mediaType: row.mediaType,
			size: row.size,
			workspacePath: row.workspacePath,
			createdAt: new Date(row.createdAt).toISOString(),
		}))
	}

	async deleteAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{ deleted: boolean; id: string }> {
		if (!isValidAttachmentId(input.fileId)) return { deleted: false, id: input.fileId }
		this.#ensureFilesTable()
		const [row] = this.sql<{ id: string }>`SELECT id FROM hare_files
			WHERE id = ${input.fileId}
				AND org_id = ${input.orgId}
				AND agent_id = ${input.agentId}
				AND user_id = ${input.userId}
			LIMIT 1`
		if (!row) return { deleted: false, id: input.fileId }
		await this.workspace.fs
			.rm(`/workspace/uploads/${input.fileId}`, { recursive: true, force: true })
			.catch(() => undefined)
		this.sql`DELETE FROM hare_files WHERE id = ${input.fileId}`
		return { deleted: true, id: input.fileId }
	}

	// Workflow runs (src/workflows/member-runs.ts). None is callable from a client socket: the first five serve
	// the Worker entrypoint, the rest the run's own Workflow.

	async startWorkflowRun(input: StartRunInput) {
		return this.#workflowRuns.start(input)
	}

	async getWorkflowRun(runId: string) {
		return this.#workflowRuns.get(runId)
	}

	async listWorkflowRuns(limit: number) {
		return this.#workflowRuns.list(limit)
	}

	async cancelWorkflowRun(runId: string) {
		return this.#workflowRuns.cancel(runId)
	}

	async decideWorkflowApproval(input: Parameters<MemberWorkflowRuns['decide']>[0]) {
		return this.#workflowRuns.decide(input)
	}

	async beginWorkflowStep(input: Parameters<MemberWorkflowRuns['begin']>[0]) {
		const key = stepTurnKey(input.runId, input.stepId)
		this.#stepFence.enter(key)
		try {
			return await this.#workflowRuns.begin(input)
		} finally {
			this.#stepFence.leave(key)
			void this.#flushPendingAsyncToolDeliveries()
		}
	}

	async completeWorkflowStep(input: Parameters<MemberWorkflowRuns['complete']>[0]) {
		const key = stepTurnKey(input.runId, input.stepId)
		this.#stepFence.enter(key)
		try {
			this.#workflowRuns.complete(input)
		} finally {
			this.#stepFence.leave(key)
			void this.#flushPendingAsyncToolDeliveries()
		}
	}

	async skipWorkflowStep(input: Parameters<MemberWorkflowRuns['skip']>[0]) {
		const key = stepTurnKey(input.runId, input.stepId)
		this.#stepFence.enter(key)
		try {
			this.#workflowRuns.skip(input)
		} finally {
			this.#stepFence.leave(key)
			void this.#flushPendingAsyncToolDeliveries()
		}
	}

	async failWorkflowStep(input: Parameters<MemberWorkflowRuns['fail']>[0]) {
		const key = stepTurnKey(input.runId, input.stepId)
		this.#stepFence.enter(key)
		try {
			return await this.#workflowRuns.fail(input)
		} finally {
			this.#stepFence.leave(key)
			void this.#flushPendingAsyncToolDeliveries()
		}
	}

	async closeWorkflowApproval(input: Parameters<MemberWorkflowRuns['closeApproval']>[0]) {
		return this.#workflowRuns.closeApproval(input)
	}

	async completeWorkflowRun(runId: string) {
		this.#workflowRuns.finish(runId)
	}

	async checkWorkflowRun(runId: string) {
		await this.#workflowRuns.check(runId)
	}

	override async onWorkflowError(workflowName: string, workflowId: string, error: string) {
		if (workflowName !== WORKFLOW_BINDING)
			return super.onWorkflowError(workflowName, workflowId, error)
		console.error(`Workflow run ${workflowId} failed`, error)
		await this.#workflowRuns.onWorkflowError(workflowId)
	}

	/** The models offered, each with the effort actually sent, and the active definition as it runs (L1). */
	@callable()
	async getSettings(): Promise<z.input<typeof hareSettingsResponse>> {
		const db = createDb(this.env.DB)
		const loaded = await this.#load().catch(() => undefined)
		const chosen = loaded?.def.model.reasoningEffort ?? PROVIDER_DEFAULT
		const [rows, fetchedAt] = await Promise.all([offeredModels(db, 'chat'), catalogFetchedAt(db)])
		const usd = (micro: number | undefined) => (micro ?? 0) / 1_000_000
		const version = this.env.CF_VERSION_METADATA
		return {
			models: rows.map((m) => {
				const efforts = (m.efforts ?? []) as ReasoningEffort[]
				const effort = effectiveEffort({ model: { id: m.id, reasoningEffort: chosen } }, [
					{ id: m.id, efforts },
				])
				return {
					id: m.id,
					label: m.label,
					price: m.price
						? {
								input: usd(m.price.input),
								cachedInput: usd(m.price.cachedInput),
								output: usd(m.price.output),
							}
						: null,
					contextWindow: m.contextWindow,
					deprecationDate: m.deprecationDate,
					efforts,
					effort: effort === PROVIDER_DEFAULT ? null : effort,
				}
			}),
			catalog: {
				source: fetchedAt ? 'live' : 'seed',
				fetchedAt: fetchedAt?.getTime() ?? null,
				lastError: null,
				lastAttemptAt: null,
			},
			ttsModels: [],
			sttModels: [],
			version: { id: version.id, tag: version.tag, timestamp: version.timestamp },
			agent: loaded && {
				id: loaded.row.agentId,
				versionId: loaded.row.versionId,
				versionNumber: loaded.row.versionNumber,
				model: loaded.def.model.id,
				fallbackModel: loaded.def.model.fallbackId,
				effort: loaded.efforts[loaded.def.model.id] ?? PROVIDER_DEFAULT,
				fallbackEffort: loaded.efforts[loaded.def.model.fallbackId] ?? PROVIDER_DEFAULT,
				requestTimeoutMs: loaded.def.model.requestTimeoutMs,
				messageConcurrency: loaded.def.loop.messageConcurrency,
				voiceEnabled: loaded.def.voice.enabled && loaded.row.voiceEnabled,
				voiceMode: loaded.def.voice.mode,
				liveModel: loaded.def.voice.mode === 'pipeline' ? null : loaded.def.voice.live.model,
				voiceInterruptOnSpeech: loaded.def.voice.live.vad.interruptOnSpeech,
				gatewayEnabled: Boolean(resolveGatewayId(this.env)),
				gatewayLogPayloads: false,
				gatewayMaxAttempts:
					resolveGatewayId(this.env) && loaded.def.model.fallbackId !== loaded.def.model.id
						? 1
						: null,
				hasResponseSchema: loaded.def.responseSchema !== null,
				promptCaching: effectivePromptCaching({
					modelId: loaded.def.model.id,
					sessionAffinity: loaded.def.model.sessionAffinity,
				}),
				sampling: {
					primary: effectiveSampling({
						modelId: loaded.def.model.id,
						contextWindow: loaded.contextWindows[loaded.def.model.id] ?? null,
						sampling: loaded.def.model.sampling,
					}).effective,
					fallback: effectiveSampling({
						modelId: loaded.def.model.fallbackId,
						contextWindow: loaded.contextWindows[loaded.def.model.fallbackId] ?? null,
						sampling: loaded.def.model.sampling,
					}).effective,
				},
				...(() => {
					const state = this.#tracingState(loaded.def)
					return {
						tracingEnabled: state.source !== 'none',
						tracingContent: state.source !== 'none' && loaded.def.tracing.content,
						tracingSource: state.source,
					}
				})(),
				compaction: effectiveCompaction(loaded.def.session),
			},
		}
	}

	/** The definition's MCP servers and this member's connection to each, after reconciling. */
	@callable()
	async getMcpStatus(): Promise<McpServerStatus[]> {
		const { def, row } = await this.#load()
		await this.#reconcileMcp(def, row.organizationId)
		await this.#renewExpiredSignIns(def)
		return this.#mcpStatus(def)
	}

	/**
	 * Connects one of the definition's servers for this member: the sign-in URL while it needs one, else a
	 * fresh connection attempt. The OAuth callback finishes the sign-in; every open socket hears the result
	 * through the MCP update broadcast.
	 */
	@callable()
	async connectMcpServer(name: string): Promise<McpServerStatus> {
		const { def, row } = await this.#load()
		await this.#reconcileMcp(def, row.organizationId)
		await this.#renewExpiredSignIns(def)
		const status = this.#mcpStatus(def).find((s) => s.name === name)
		if (!status) throw new Error(`No MCP server named ${name}`)
		if (status.state === 'rejected' || status.authUrl) return status
		if (this.getMcpServers().servers[name]) {
			await this.reconnectMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} did not reconnect`, error),
			)
		}
		return this.#mcpStatus(def).find((s) => s.name === name) ?? status
	}

	/** Lists persisted background tool runs for this thread. */
	@callable()
	async listAsyncTools(limit = 50): Promise<AsyncToolRunInfo[]> {
		return this.#asyncTools.list(this.session.sessionId, limit)
	}

	/** Cancels a running background tool run for this thread. */
	@callable()
	async cancelAsyncTool(handleId: string): Promise<{ handleId: string; cancelled: boolean }> {
		const row = this.#asyncTools.get(handleId)
		if (!row || row.threadId !== this.session.sessionId) {
			return { handleId, cancelled: false }
		}
		return { handleId, cancelled: await this.#cancelAsyncToolRun(handleId) }
	}

	/** Disconnects one of the definition's MCP servers for this member without removing it. */
	@callable()
	async disconnectMcpServer(name: string): Promise<McpServerStatus> {
		const { def } = await this.#load()
		const entry = def.mcp.servers.find((s) => s.name === name)
		if (!entry) throw new Error(`No MCP server named ${name}`)
		for (const row of this.#asyncTools.listRunningByServer(name)) {
			await this.#cancelAsyncToolRun(row.handleId)
		}
		if (this.getMcpServers().servers[name]) {
			await this.removeMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} did not disconnect`, error),
			)
		}
		return {
			name: entry.name,
			url: entry.url,
			state: 'failed',
			authUrl: null,
			error: 'Disconnected by user.',
			transport: entry.transport,
			lastCheckedAt: new Date().toISOString(),
			toolCount: 0,
			tools: [],
		}
	}

	/** Refreshes tool discovery for one of the definition's MCP servers. */
	@callable()
	async refreshMcpTools(name: string): Promise<McpServerStatus> {
		return this.connectMcpServer(name)
	}

	/** Clears the active OAuth/session connection for an MCP server while keeping its definition. */
	@callable()
	async signOutMcpServer(name: string): Promise<McpServerStatus> {
		const { def, row } = await this.#load()
		const entry = def.mcp.servers.find((s) => s.name === name)
		if (!entry) throw new Error(`No MCP server named ${name}`)
		for (const asyncRow of this.#asyncTools.listRunningByServer(name)) {
			await this.#cancelAsyncToolRun(asyncRow.handleId)
		}
		if (this.getMcpServers().servers[name]) {
			await this.removeMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} sign-out failed`, error),
			)
		}
		await this.#reconcileMcp(def, row.organizationId)
		return (
			this.#mcpStatus(def).find((s) => s.name === name) ?? {
				name: entry.name,
				url: entry.url,
				state: 'authenticating',
				authUrl: null,
				error: null,
				transport: entry.transport,
				authState: 'authenticating',
				lastCheckedAt: new Date().toISOString(),
				toolCount: 0,
				tools: [],
			}
		)
	}

	/**
	 * This member's connection to each sub-agent's MCP servers, so the parent's chat can offer the sign-in.
	 * Each status comes from the sub-agent's own member instance, which keeps the connection and token.
	 */
	@callable()
	async getSubAgentMcpStatus(): Promise<SubAgentMcpStatus[]> {
		if (this.#readSubAgentIdentity()) return []
		const loaded = await this.#load()
		const { userId } = this.#identity()
		const db = createDb(this.env.DB)
		const results = await Promise.all(
			this.#usableSubAgents(loaded).map(async ({ summary }) => {
				try {
					const row = await loadAgentTurn(db, summary.agentId)
					// Without servers there is nothing to sign in to, so the instance is left asleep.
					if (!row?.definition || parseDefinition(row.definition).mcp.servers.length === 0)
						return []
					const owner = await this.#memberInstance({ agentId: summary.agentId, userId })
					const servers: McpServerStatus[] = await owner.getMcpStatus()
					return [{ agentId: summary.agentId, agentName: summary.name, servers }]
				} catch (error) {
					console.error(`Sub-agent ${summary.agentId} MCP status is unavailable`, error)
					return []
				}
			}),
		)
		return results.flat()
	}

	/** `connectMcpServer` for one of a sub-agent's servers. */
	@callable()
	async connectSubAgentMcpServer(agentId: string, name: string): Promise<McpServerStatus> {
		if (this.#readSubAgentIdentity()) throw new Error('A sub-agent has no sub-agents')
		const loaded = await this.#load()
		if (!this.#usableSubAgents(loaded).some(({ summary }) => summary.agentId === agentId))
			throw new Error('Not one of this agent’s sub-agents')
		const owner = await this.#memberInstance({ agentId, userId: this.#identity().userId })
		return owner.connectMcpServer(name)
	}

	/** Stored messages newest first, including those a compaction summary covers. */
	/** This member's memory block; empty when the agent keeps no memory. */
	@callable()
	async getMemory() {
		await this.#syncContextBlocks()
		return this.context.getBlock('memory')?.content ?? ''
	}

	/** Replaces this member's memory; the next turn reads the new text. */
	@callable()
	async setMemory(text: string) {
		if (typeof text !== 'string') throw new Error('Expected text')
		await this.#syncContextBlocks()
		if (!this.context.getBlock('memory')) throw new Error('This agent keeps no memory')
		return (await this.context.setBlock('memory', text)).content
	}

	@callable()
	getHistoryPage(request: HistoryPageRequest = {}) {
		return pageRawHistory(this.#historyStore(), request)
	}

	/** When the given messages were written. */
	@callable()
	getMessageTimes(messageIds: string[]) {
		if (!Array.isArray(messageIds)) throw new Error('Expected a list of message ids')
		return messageTimes(
			this.#historyStore(),
			messageIds.filter((id): id is string => typeof id === 'string'),
		)
	}

	/** Full-text search over the whole thread, including messages a compaction summary covers. */
	@callable()
	searchHistory(query: string, limit?: number) {
		return searchThread(this.session, this.#historyStore(), query, limit)
	}

	/** Reads a bounded slice of a persisted large tool output from this thread's DO SQLite vault. */
	@callable()
	async readToolOutput(input: {
		id: string
		offset?: number
		limit?: number
		startLine?: number
		endLine?: number
		query?: string
	}) {
		const loaded = await this.#load()
		const record = this.#toolVault.get(input.id)
		if (!record) return null
		return readToolOutputSlice({
			record,
			offset: input.offset,
			limit: input.limit,
			startLine: input.startLine,
			endLine: input.endLine,
			query: input.query,
			maxLimit: Math.min(
				Math.max(loaded.def.tools.maxResultChars, DEFAULT_READ_TOOL_OUTPUT_CHARS),
				MAX_READ_TOOL_OUTPUT_CHARS,
			),
		})
	}

	#historyStore() {
		return sqlHistoryStore(this.sql.bind(this), this.session.sessionId)
	}

	/** Stops the reply in progress; messages queued behind it keep their turns. False when none runs. */
	@callable()
	stopReply() {
		const running = this.activeTurn?.requestId
		if (!running) return false
		this.cancelChat(running)
		return true
	}

	/** Withdraws a message still waiting for its turn (L6); false once its turn has started. */
	@callable()
	async cancelQueued(messageId: string) {
		for (const { operationId, status } of await this.harness.session().pending()) {
			if (status !== 'queued') continue
			const waiting = await this.inspectSubmission(operationId)
			const chat = waiting?.metadata?.chat as { messageIds?: unknown } | undefined
			if (Array.isArray(chat?.messageIds) && chat.messageIds.includes(messageId)) {
				this.cancelChat(operationId)
				return true
			}
		}
		return false
	}
}

function parseVoiceControl(raw: string): { type: string; text?: unknown } | null {
	try {
		const parsed = JSON.parse(raw) as unknown
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			!Array.isArray(parsed) &&
			'type' in parsed &&
			typeof parsed.type === 'string'
		) {
			return parsed as { type: string; text?: unknown }
		}
		return null
	} catch {
		return null
	}
}
