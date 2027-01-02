// The hosted chat agent (plan §5). Hook bodies follow Tern `src/agent/tern.ts`; every setting comes from the
// agent's active definition version in D1, read each turn, so a saved version applies from the next turn.
import { AsyncLocalStorage } from 'node:async_hooks'
import {
	type ChatRecoveryConfig,
	type ChatResponseResult,
	defaultContextOverflowClassifier,
	type PrepareStepContext,
	type StepContext,
	Think,
	type ThinkChannels,
	type ThinkSession,
	type ChatRecoveryContext,
	type ToolCallContext,
	type ToolCallDecision,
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
	getMcpServerSecrets,
	type McpServerSecretRecord,
	listAgentSkills,
	loadAgentTurn,
	loadSubAgentSummaries,
	type Meter,
	markupBps,
	isAccountClosing,
	memberRoleForOrg,
	offeredModels,
	getOrgProviderKeyForRequest,
	getOrgProviderKeysForRequest,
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
	type ElicitationRequest,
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
	modelProviderOf,
	type SubAgentMcpStatus,
	mcpUrlProblem,
	parseElicitation,
	otlpEndpointProblem,
	PROVIDER_DEFAULT,
	parseDefinition,
	SELF_SETTINGS_WRITE_TOOL,
	summaryEffort,
} from '@hare/definition'
import { connectInstanceName } from '@hare/data/connect'
import {
	ACCOUNT_CLOSING_MESSAGE,
	API_CHANNEL,
	answeringModel,
	applySessionCompaction,
	boundSummaryRound,
	capSummaryPrompt,
	midTurnSummaryTimeoutMs,
	planSummaryRound,
	summarySpeedAfter,
	attachToolOutputHandleToModelOutput,
	buildStructuredOutput,
	chargeMicroUsd,
	checkReminderLimit,
	nextCronOccurrence,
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
	isNonChatTurn,
	MAX_READ_TOOL_OUTPUT_CHARS,
	MAX_SEARCH_LIMIT,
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
	tokenQty,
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
	type ChatCapableAgentClass,
} from 'agents/agent-tools'
import { Browser, browserRun } from 'agents/browser'
import { browserTool } from 'agents/browser/ai-sdk'
import { AgentContextProvider, type ContextConfig } from 'agents/context'
import { type DeclaredScheduleContext } from 'agents/internal'
import { HareScheduleStore } from './hare-chat-schedules'
import { type CloudflareLanguageModelId, createAI, type ModelOptions } from 'agents/models/ai-sdk'
import { type OTLPSink, type OTLPTracing, otlpTracing } from 'agents/observability'
import { cloudflareTelemetry } from 'agents/observability/ai'
import { scheduleSchema } from 'agents/schedule'
import { createCompactFunction } from 'agents/sessions'
import { HareAttachmentStore, type StoredAttachmentMeta } from './hare-chat-attachments'
import {
	type StreamingTTSProvider,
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
	InvalidToolInputError,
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
import { mcpUnavailableNote } from './mcp-notice'
import {
	buildVendorModel,
	ByokError,
	type ByokLeg,
	byokProviderOf,
	byokFallbackApplies,
	byokReasoningSettings,
	gatewayCustomProviderOf,
	isDirectByokLeg,
	resolveByokLeg,
	vendorModelId,
} from './byok'
import {
	approvalProblem,
	type CodeExecution,
	createCodeExecution,
	isToolErrorResult,
	sandboxTool,
} from './code-execution'
import {
	answeredAsMiddleware,
	buildAIOptions,
	customProviderFetch,
	DEFAULT_GATEWAY_HEADERS,
	type GatewayMetadata,
	resolveGatewayId,
} from './gateway'
import { describeError } from './describe-error'
import { type ElicitationAnswer, ElicitationBroker, type ElicitationReply } from './elicitation'
import { geminiFileSlicingMiddleware } from './google-file-slicing'
import { type GeminiLiveConnect, GeminiLiveSTT } from './google-live'
import { GPT_LIVE_DELEGATION_INSTRUCTIONS, GptLiveSession, type LiveCall } from './gptlive-session'
import { kitesurfTool } from './kitesurf'
import { HareMcpSecretStateStore, mcpToolRefusalReason } from './mcp'
import { revokeMcpGrants } from './mcp-revoke'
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
import { createSelfSettingsTools } from './self-settings-tools'
import { ByokTTS, byokTranscription, UtteranceSTT } from './speech'
import { canStreamSpeech, streamWorkersAiSpeech } from './streaming-tts'
import { warnIfSlow } from './voice-timing'
import { decidedTurnId, ToolCallLedger } from './tool-call-ledger'
import { describeToolFailure, NOT_RECORDED } from './tool-failure'
import {
	callOnOwner,
	type McpOwner,
	type McpToolDescriptor,
	mcpToolKey,
	proxiedMcpTools,
} from './subagent-mcp'
import {
	type ApprovalNeeded,
	MemberWorkflowRuns,
	type StartRunInput,
	WORKFLOW_BINDING,
} from './workflows/member-runs'
import { StepBoundaryFence, stepTurnKey } from './workflows/step-turns'
import { eventInput } from './workflows/triggers'

import {
	AgentUnavailableError,
	type AgentUnavailableStatus,
	API_EVENT_CHANNEL,
	type AgentRunOutcome,
	RUN_STOPPED,
	RUN_STOPPED_KEY,
	type RunRefusal,
	runRefusalOf,
	SpendRefusedError,
	turnOriginFor,
} from './hare-chat-errors'
import {
	creditsReasoningEffort,
	type FallbackModel,
	formatModelChatError,
	type ModelSpec,
	providerOptionsForLeg,
	withReasoningFallback,
} from './hare-chat-model-helpers'
import {
	applyInlineWorkerOverrides,
	asSubAgentDefinition,
	type InlineWorkerConfig,
	isRefusedForSlots,
	isSubAgentInput,
	HareSubAgentStore,
	subAgentDetachedConfig,
	type SubAgentIdentity,
	type SubAgentInput,
	type SubAgentScope,
	subAgentSlug,
} from './hare-chat-subagent-helpers'

export type { AgentUnavailableStatus, InlineWorkerConfig, ModelSpec }
export {
	applyInlineWorkerOverrides,
	formatModelChatError,
	providerOptionsForLeg,
	subAgentDetachedConfig,
	turnOriginFor,
	withReasoningFallback,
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
/** How soon a task a live call handed off is first reported on, and how often after that. */
const VOICE_PROGRESS_FIRST_MS = 10_000
const VOICE_PROGRESS_EVERY_MS = 20_000
/** Marks text a live model is given that the caller did not say. */
const APP_NOTICE = '[Notice from the app, not said by the caller]'
/** Added to a handed-off result that stopped at a tool waiting for approval, so it is not told as done. */
const VOICE_NEEDS_APPROVAL =
	'Part of this is waiting for the caller to approve it in the chat, so it has not been done yet.'
/** `metadata.source` of the message that carries a background task's result. */
const TASK_MESSAGE_SOURCE = 'task'

/** Turns a member's own chat message starts, resumes, or continues after an approval. */
const CHAT_TRIGGERS: ReadonlySet<string> = new Set([
	'ws-chat',
	'auto-continuation',
	'recovery-continue',
	'recovery-retry',
])
/** How long a finished sub-agent run (and its facet) is kept for the transcript. */
const TASK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** An isolated run that a schedule or webhook started. A channel is stored with its turn, so recovery keeps it. */
const isApiChannel = (channel: string | undefined) =>
	channel === API_CHANNEL || channel === API_EVENT_CHANNEL

/**
 * `cron` marks a recurring reminder hare arms one occurrence at a time, in the agent timezone: the SDK's own
 * cron schedules are UTC only. `series` keeps two reminders with the same text apart when one is re-armed,
 * and `armedFrom` names the occurrence a re-armed row came from (see `runReminder`).
 */
type ReminderPayload = {
	description: string
	cron?: string
	timezone?: string
	series?: string
	armedFrom?: number
}

/** The answer to a proxied MCP call whose server asks for input no one can give. */
const MCP_INPUT_UNAVAILABLE = 'This tool needs input, which is not available in this run.'

/**
 * An MCP tool-error result carrying that answer, so a proxied or sandboxed call sees it as a failed tool.
 * It keeps what the server said: over SSE the failure may have nothing to do with the refused prompt.
 */
function refusedInput(failure: unknown) {
	const said = failure instanceof Error ? failure.message : String(failure)
	return {
		isError: true,
		content: [{ type: 'text', text: `${MCP_INPUT_UNAVAILABLE} The server said: ${said}` }],
	}
}

/** What an in-flight MCP call may do when its server asks for input. */
interface McpCallContext {
	/** Names the call's prompts, so ending it leaves other calls' alone. */
	id: string
	orgId: string
	/** Live chat instance that may show the prompt; null when nobody can answer. */
	promptTo: string | null
	/** Set once the server asks for input during a call that cannot prompt. */
	refused?: boolean
	/** Over, answered or stopped: anything its server still asks is cancelled. */
	ended?: boolean
}

/** The live chat another member instance asks to show a proxied call's prompt. */
interface McpPromptChat {
	askProxiedElicitation(
		orgId: string,
		serverId: string,
		request: ElicitationRequest,
		callId: string,
	): Promise<ElicitationReply>
	cancelProxiedElicitation(orgId: string, callId: string): Promise<void>
}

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

/** Tools that change nothing, so a recovered turn may run them again. */
const READ_ONLY_TOOL_NAMES = new Set([
	'read',
	'ls',
	'find',
	'grep',
	'read_tool_output',
	'web_search',
	SEARCH_TOOL_NAMES[0],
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

import {
	deliverBoundedPush,
	HarePostTurnErrorStore,
	type PostTurnErrorKind,
	type PushNotification,
} from './hare-chat-post-turn'
import { HarePendingEventStore } from './hare-chat-pending-events'
import { HareRunKeyStore } from './hare-chat-run-keys'
import { HareTurnStore } from './hare-chat-turns'

/** Per-session compaction control: explicit `compact()` calls run now; append-triggered auto-compaction defers. */
interface CompactionControl {
	rawCompact: ThinkSession['compact']
	allowed: Set<symbol>
	background?: Promise<void>
	/** The one compaction of this session in flight, which every other path joins or waits for. */
	running?: CompactionRun
}

interface CompactionRun {
	result: ReturnType<ThinkSession['compact']>
	/** Abort for this run's summary call: shorter for one a turn is waiting on. */
	timeoutMs: number
	/** The turn it was started for, which a background one outlives. */
	requestId: string | undefined
}

const LAST_STEP_NOTE =
	'No more tools can run in this turn, so do not call one. Write your final reply now from the results above, in the format this conversation asks for. If something is still left to do, say what.'

/** Sent when the turn's outbound subrequest budget is spent so the reserved headroom finishes the reply cleanly. */
const BUDGET_EXHAUSTED_NOTE =
	'This turn has reached its outbound subrequest budget (remaining headroom is reserved for your final reply). Do not call any more tools; write your final answer now from the information already gathered, and note anything left unfinished.'

interface Loaded {
	row: AgentTurnRow & { versionId: string; versionNumber: number }
	def: AgentDefinition
	/** The effort each of the definition's models is sent (L1, L2). */
	efforts: Record<string, EffortSetting>
	/** The efforts `model_catalog` lists for each of the definition's models; empty for one it does not know. */
	listedEfforts: Record<string, ReasoningEffort[]>
	/** Context windows from `model_catalog` for clamping `maxOutputTokens` per leg. */
	contextWindows: Record<string, number | null>
}

const VoiceThink = withVoice(Think)

/** Storage key of the context block versions the thread's prompt was last rendered from. */
const RENDERED_BLOCKS_KEY = 'hare:rendered-context-blocks'
const MCP_DISCONNECTED_PREFIX = 'mcp-disconnected:'

const SPOKEN_LIMIT = 600

/** The start of a long reply, up to a sentence end, with where to find the rest. */
function briefly(text: string) {
	if (text.length <= SPOKEN_LIMIT) return text
	const cut = text.slice(0, SPOKEN_LIMIT)
	const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
	return `${cut.slice(0, end > 0 ? end + 1 : SPOKEN_LIMIT)} The rest is in the chat.`
}

/** Recent thread text a live call starts with, roughly 4k tokens. */
const LIVE_HISTORY_CHARS = 16_000

/** The sub-agent or worker a run was started for. */
function taskName(run: AgentToolRunInfo) {
	const name = (run.display as { name?: unknown } | undefined)?.name
	return typeof name === 'string' ? name : 'sub-agent'
}

/** What a copy of the agent is called on its card: the start of its task. */
function taskTitle(task: string) {
	const line = task.trim().split('\n', 1)[0] ?? ''
	return line.length > TASK_TITLE_CHARS ? `${line.slice(0, TASK_TITLE_CHARS - 1).trimEnd()}…` : line
}

const TASK_TITLE_CHARS = 60

export class HareChat extends VoiceThink<Env> {
	// A provider's context-window rejection compacts the thread and retries the turn.
	override classifyChatError = defaultContextOverflowClassifier
	// An interrupted turn (deploy, eviction) is retried within Think's recovery budget.
	// Keep the same object reference and mutate `noProgressTimeoutMs` in `#applyRuntimeSettings` so
	// Think never warns about replacing `chatRecovery` during `onStart()`. Wake-time recovery
	// evaluation before settings load uses the schema default `loop.stallTimeoutMs`.
	override chatRecovery: Exclude<ChatRecoveryConfig, true> = {
		noProgressTimeoutMs: DEFAULTS.loop.stallTimeoutMs,
	}

	// Built per spoken reply, so a definition change applies from the next reply.
	override tts: TTSProvider & Required<Pick<StreamingTTSProvider, 'synthesizeStream'>> = {
		synthesize: async (text, signal) => {
			this.#speaking++
			try {
				return await this.#synthesize(text, signal)
			} finally {
				this.#speaking--
			}
		},
		synthesizeStream: (text, signal) => this.#synthesizeStream(text, signal),
	}

	/** Speech in pieces as it is generated, or in one piece from a model that cannot stream. */
	async *#synthesizeStream(text: string, signal?: AbortSignal): AsyncGenerator<ArrayBuffer> {
		this.#speaking++
		const startedAt = Date.now()
		let firstAudioMs: number | null = null
		let model = ''
		try {
			const { tts } = (this.#loaded ?? (await this.#load())).def.voice
			model = tts.model
			if (canStreamSpeech(model)) {
				const pieces = streamWorkersAiSpeech({
					ai: this.getAIBinding(),
					model,
					speaker: tts.speaker,
					text,
					gatewayId: resolveGatewayId(this.env),
					signal,
				})
				for await (const piece of pieces) {
					firstAudioMs ??= Date.now() - startedAt
					yield piece
				}
			} else {
				const audio = await this.#synthesize(text, signal)
				firstAudioMs = Date.now() - startedAt
				if (audio) yield audio
			}
		} finally {
			this.#speaking--
			if (!signal?.aborted) warnIfSlow('speech', { model, ms: firstAudioMs, chars: text.length })
		}
	}

	async #synthesize(text: string, signal?: AbortSignal) {
		const loaded = this.#loaded ?? (await this.#load())
		const { model, speaker } = loaded.def.voice.tts
		const leg = await this.#byokLeg(loaded.row.organizationId, model)
		const tts =
			leg.kind === 'byok'
				? new ByokTTS({ modelId: model, speaker, leg, fetch: this.speechFetch() })
				: new WorkersAITTS(this.getAIBinding(), { model, speaker })
		return tts.synthesize(text, signal)
	}

	readonly #browser = this.#installBrowser()
	/** DO SQLite + Agents SDK Scheduler store for an agent's scheduled tasks (`hare_schedules`). */
	readonly #schedules = new HareScheduleStore({
		sql: this.sql.bind(this),
		getScheduler: () => this.scheduler,
		onRun: (id, ctx) => this.#runDeclaredSchedule(id, ctx),
	})
	readonly #workflowRuns = new MemberWorkflowRuns({
		agent: this,
		env: this.env,
		onApprovalNeeded: (approval) => this.#notifyApproval(approval),
	})
	#loaded: Loaded | undefined
	/** The `#load()` that has not started reading yet: every caller until it does shares it. */
	#queuedLoad: Promise<Loaded> | null = null
	/** Settles when the last `#load()` has, so the next one starts reading only after it. */
	#lastLoad: Promise<unknown> = Promise.resolve()
	/** Active voice calls, keyed by connection id. */
	#calls = new Map<string, CallMeter>()
	/** Counts what each caller has said or cut off, so a reply that was talked over knows if it is stale. */
	#spokenTurns = new Map<string, number>()
	/** Spoken turns still writing their reply, plus sentences being synthesized: an announcement waits for zero. */
	#speaking = 0
	/** Tasks a live call handed to Think that are still running. */
	#delegated = 0
	/** Announcements queued per connection, so they speak in order and never cut each other off. */
	#announcements = new Map<string, Promise<void>>()
	/** Active full-duplex Live Agent voice sessions, keyed by connection id. */
	#liveCalls = new Map<string, LiveCall>()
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
	/** Runs started for the current request, for `subAgents.threadMaxSpawns`. */
	#spawns = { request: '', used: 0 }
	/** Worker runs being started in this isolate, before their task rows are written. */
	#pendingWorkerRuns = new Map<string, Set<string>>()
	readonly #asyncTools = new AsyncToolStore(this.sql.bind(this))
	/** Active in-memory abort controllers for running async tools, keyed by handleId. */
	#asyncToolAborts = new Map<string, AbortController>()
	/** Step-boundary fence preventing late async tool completions from racing workflow transitions. */
	readonly #stepFence = new StepBoundaryFence()
	/** Last BYOK resolution per model id, so the synchronous `getModel()` can fail closed. */
	#byokCache = new Map<string, ByokLeg>()
	/** Steps already charged, by `{turn}:{step}`, so the step gate does not count one twice. */
	#chargedSteps = new Set<string>()
	/** The gateway log id of the last answer of each BYOK model sent through a gateway custom provider. */
	#byokLogIds = new Map<string, string>()
	/** Turns that attached `TurnConfig.output`, keyed by requestId. */
	#structuredTurns = new Map<string, { wait: boolean }>()
	/** DO SQLite + in-memory store for idempotent API run keys (`hare_run_keys`). */
	readonly #runKeys = new HareRunKeyStore<AgentRunOutcome>(this.sql.bind(this))
	/** Connections whose call is still being set up. */
	#startingCalls = new Set<string>()
	/** DO SQLite store for turn execution ledger & billing metadata (`hare_turns`). */
	readonly #turns = new HareTurnStore(this.sql.bind(this))
	/** DO SQLite record of the model's tool calls, so a recovered turn does not repeat one. */
	readonly #toolCalls = new ToolCallLedger(this.sql.bind(this))
	/** DO SQLite + workspace store for user-uploaded thread attachments (`hare_files`). */
	readonly #attachments = new HareAttachmentStore({
		sql: this.sql.bind(this),
		getFs: () => this.workspace.fs,
	})
	/** DO SQLite store for webhook events held during an active voice call (`hare_pending_events`). */
	readonly #pendingEvents = new HarePendingEventStore(this.sql.bind(this))
	#compactionControls = new WeakMap<ThinkSession, CompactionControl>()
	/** The turn whose compaction summary failed; no other is tried until the next turn. */
	#summaryFailedTurn: string | undefined
	/** Output speed of the last timed compaction summary, which sizes the next round. */
	#summaryTokensPerSecond: number | undefined
	/** DO SQLite store for post-turn background failures (`hare_post_turn_errors`). */
	readonly #postTurnErrors = new HarePostTurnErrorStore({
		sql: this.sql.bind(this),
		broadcast: (message) => this.broadcast(message),
	})
	/** Main thread blocks that could not be read. Think reads them before the turn has an id, so it logs them. */
	#unreadBlocks = new Map<string, unknown>()
	/** What tool search reaches this turn; replaced in beforeTurn before any tool runs. */
	#reachable: Record<string, Tool> = {}
	/** The last tool built under each name, so call_tool renders its output as that tool would. */
	#renderers = new Map<string, Tool>()
	/** The code-run approval or rejection in progress; the next one waits, so each sees the last one's outcome. */
	#codeDecision: Promise<unknown> = Promise.resolve()
	/** The MCP reconcile in progress; the next one waits for it. */
	#mcpSync: Promise<void> = Promise.resolve()
	/** DO SQLite store for MCP header secret fingerprints (`hare_mcp_secret_state`). */
	readonly #mcpSecrets = new HareMcpSecretStateStore(this.sql.bind(this))
	/** The context block sync in progress; the next one waits for it. */
	#blockSync: Promise<void> = Promise.resolve()
	/** The definition settings each declared context block was built from, by label. */
	#blockVersions = new Map<string, string>()
	/** The running turn's step limit; a version saved meanwhile applies from the next turn. */
	#turnMaxSteps: number | undefined
	/** Each server's `elicitation` setting, as of the last MCP sync. */
	#elicitationModes = new Map<string, McpElicitationMode>()
	/** Where an in-flight proxied MCP call may show a prompt, while its connection's handler runs. */
	readonly #mcpCall = new AsyncLocalStorage<McpCallContext>()
	/** Ends the proxied calls running here for another instance, by the id their caller gave them. */
	readonly #proxiedCalls = new Map<string, AbortController>()
	/** Calls in flight per server, for server requests that arrive outside a call's async context (SSE). */
	readonly #activeMcpCalls = new Map<string, Set<McpCallContext>>()
	#elicitations = new ElicitationBroker({
		canPrompt: () => !this.getConnections(ELICITATION_CLIENT_PARAM)[Symbol.iterator]().next().done,
		publish: (pending) => {
			const frame = JSON.stringify({ type: ELICITATION_FRAME, pending })
			for (const connection of this.getConnections(ELICITATION_CLIENT_PARAM)) {
				connection.send(frame)
			}
		},
	})
	/** DO SQLite store for sub-agent facet identity, inline worker config, and spawn budget. */
	readonly #subAgentStore = new HareSubAgentStore(this.sql.bind(this))
	/** This turn's MCP tools, served by the member instance that owns them (a facet or an isolated run). */
	#proxiedMcp: { descriptors: McpToolDescriptor[]; tools: ToolSet } = { descriptors: [], tools: {} }
	/** The proxied owner's MCP server states, for an isolated run's unavailable-connector note. */
	#proxiedMcpStatus: Array<Pick<McpServerStatus, 'name' | 'state' | 'error'>> = []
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
								if (typeof parsed.text === 'string') live.sendText(parsed.text, 'caller')
								return
						}
					}
				}
				return voiceOnMessage(connection, message)
			}
			if (typeof message === 'string') {
				const parsed = parseVoiceControl(message)
				if (parsed?.type === 'interrupt') this.#nextSpokenTurn(connection.id)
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

	#readSubAgentIdentity(): SubAgentIdentity | undefined {
		return this.#subAgentStore.readIdentity(this.parentPath.length > 0)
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
		scope?: SubAgentScope
	} {
		const sub = this.#readSubAgentIdentity()
		if (sub) {
			return {
				agentId: sub.subAgentId,
				userId: sub.userId,
				parentAgentId: sub.parentAgentId,
				orgId: sub.orgId,
				inlineWorker: sub.inlineWorker,
				scope: sub.scope,
			}
		}
		// A facet's name comes from its caller, so identity is only what `startAgentToolRun` saved.
		if (this.parentPath.length > 0) throw new AgentUnavailableError('Unknown sub-agent run')
		const dot = this.name.lastIndexOf('.')
		if (dot <= 0) throw new AgentUnavailableError('Not a HareChat instance name')
		const left = this.name.slice(0, dot)
		const userId = this.name.slice(dot + 1)
		const apiMarker = left.indexOf('.api:')
		const agentId = apiMarker > 0 ? left.slice(0, apiMarker) : left
		return { agentId, userId }
	}

	/**
	 * Only a run this instance started is reachable under `/sub/`: the SDK allows any name by default,
	 * and the connect token names the parent alone.
	 */
	override async onBeforeSubAgent(_request: Request, child: { className: string; name: string }) {
		let started = false
		try {
			started = this.hasAgentToolRun(child.className, child.name)
		} catch (error) {
			// The SDK's run table does not exist until the first run, and reading it then throws.
			console.warn('Refusing a sub-agent route: its run could not be read', describeError(error))
		}
		if (!started) return new Response('Forbidden', { status: 403 })
	}

	/** Captures the parent-bound identity before starting a sub-agent run. */
	override async startAgentToolRun(
		input: unknown,
		options: { runId: string; signal?: AbortSignal; eventDelivery?: 'full' | 'terminal' },
	): Promise<AgentToolRunInspection> {
		if (isSubAgentInput(input)) {
			this.#subAgentStore.saveIdentity(input)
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

	/** What the model and the task card read when a background run ends. */
	protected override formatDetachedCompletion(
		run: AgentToolRunInfo,
		result: AgentToolLifecycleResult,
	): string {
		const task = `Background task "${taskName(run)}" (run ${run.runId})`
		switch (result.status) {
			case 'completed':
				return result.summary
					? `${task} finished:\n\n${result.summary}`
					: `${task} finished successfully.`
			case 'error':
				return `${task} failed${result.error ? `: ${result.error}` : '.'}`
			case 'aborted':
				return `${task} was stopped.`
			default:
				return result.reason === 'budget-exceeded'
					? `${task} gave up after reaching its time budget and was stopped.`
					: `${task} was interrupted before it finished.`
		}
	}

	/**
	 * A background run ended: submits its result so the model can react. The message is tagged so clients
	 * show a task card rather than something the member typed.
	 */
	async onTaskFinished(run: AgentToolRunInfo, result: AgentToolLifecycleResult) {
		const metadata = {
			source: TASK_MESSAGE_SOURCE,
			runId: run.runId,
			name: taskName(run),
			status: result.status,
		}
		await this.submitMessages(
			[
				{
					id: crypto.randomUUID(),
					role: 'user',
					metadata,
					parts: [{ type: 'text', text: this.formatDetachedCompletion(run, result) }],
				},
			],
			{ idempotencyKey: `detached-finish:${run.runId}:${result.status}`, metadata },
		)
	}

	/** Stops a sub-agent run this instance started. */
	@callable()
	async cancelTask(runId: string) {
		const agentType = this.constructor.name
		if (typeof runId !== 'string' || !this.hasAgentToolRun(agentType, runId))
			throw new Error('No such task')
		await this.cancelAgentTool(runId, 'Stopped')
	}

	/**
	 * Reads the active version from D1; parses the definition only when the version changed. What it returns
	 * was read after the call, so a caller never acts on a setting that was off before it asked. A read already
	 * under way may predate that, so callers share the next one instead, and one read runs at a time.
	 */
	#load(): Promise<Loaded> {
		if (this.#queuedLoad) return this.#queuedLoad
		const queued = this.#lastLoad.then(() => {
			this.#queuedLoad = null
			return this.#loadOnce()
		})
		this.#queuedLoad = queued
		this.#lastLoad = queued.catch(() => undefined)
		return queued
	}

	async #loadOnce(): Promise<Loaded> {
		const db = createDb(this.env.DB)
		const identity = this.#identity()
		const row = await loadAgentTurn(db, identity.agentId)
		if (!row) throw new AgentUnavailableError('This agent does not exist', 'NOT_FOUND')
		if (identity.orgId && row.organizationId !== identity.orgId)
			throw new AgentUnavailableError('Sub-agent belongs to a different organization', 'NOT_FOUND')
		if (row.blocked) throw new AgentUnavailableError(row.blocked.message, 'FORBIDDEN')
		if (!row.versionId || row.versionNumber === null)
			throw new AgentUnavailableError('This agent has no saved version')
		const baseDef =
			this.#loaded?.row.versionId === row.versionId
				? this.#loaded.def
				: parseDefinition(row.definition)
		const def = identity.parentAgentId
			? asSubAgentDefinition(baseDef, { worker: identity.inlineWorker, scope: identity.scope })
			: baseDef
		const { id, fallbackId } = def.model
		const wantSubAgents = !identity.parentAgentId && def.subAgents.agents.length > 0
		// Run membership check, model catalog lookup, and sub-agent summary lookup concurrently.
		const [role, closing, catalog, summaries] = await Promise.all([
			// An open socket, a schedule, a reminder or a webhook outlives the membership it was started under.
			memberRoleForOrg(db, {
				organizationId: row.organizationId,
				userId: identity.userId,
			}),
			// Until the deletion job takes them out of a shared organization, the member is still in it.
			isAccountClosing(db, identity.userId),
			catalogEfforts(db, [id, fallbackId]),
			wantSubAgents
				? loadSubAgentSummaries(
						db,
						def.subAgents.agents.map((a) => a.agentId),
					)
				: Promise.resolve(null),
		])
		if (role === null)
			throw new AgentUnavailableError('Not a member of this organization.', 'FORBIDDEN')
		if (closing) throw new AgentUnavailableError(ACCOUNT_CLOSING_MESSAGE, 'FORBIDDEN')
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
		const effortsOf = (model: string) => catalog.find((c) => c.id === model)?.efforts ?? []
		const loaded: Loaded = {
			row: { ...row, versionId: row.versionId, versionNumber: row.versionNumber },
			def,
			efforts: { [fallbackId]: fallbackEffort, [id]: primaryEffort },
			listedEfforts: { [fallbackId]: effortsOf(fallbackId), [id]: effortsOf(id) },
			contextWindows: { [fallbackId]: windowOf(fallbackId), [id]: windowOf(id) },
		}
		if (summaries) {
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
		this.chatRecovery.noProgressTimeoutMs = def.loop.stallTimeoutMs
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
	 * Resolves BYOK legs for `modelIds` against the org's stored keys, capturing per-model `ByokError`
	 * failures without throwing so callers can evaluate the spend gate before failing closed.
	 */
	async #resolveByokResults(
		orgId: string,
		modelIds: readonly string[],
	): Promise<Map<string, { ok: true; leg: ByokLeg } | { ok: false; error: ByokError }>> {
		const resolved = new Map<string, { ok: true; leg: ByokLeg } | { ok: false; error: ByokError }>()
		const providersByModel = modelIds.map((id) => [id, byokProviderOf(id)] as const)
		const uniqueProviders = [
			...new Set(
				providersByModel
					.map(([, provider]) => provider)
					.filter((provider): provider is NonNullable<typeof provider> => provider !== null),
			),
		]
		const keyStates =
			uniqueProviders.length > 0
				? await getOrgProviderKeysForRequest(createDb(this.env.DB), {
						organizationId: orgId,
						providers: uniqueProviders,
						kek: this.env.BYOK_KEK ?? this.env.WEBHOOK_KEK ?? '',
					})
				: null
		for (const [id, provider] of providersByModel) {
			if (!provider) {
				const leg: ByokLeg = { kind: 'credits' }
				resolved.set(id, { ok: true, leg })
				this.#byokCache.set(id, leg)
				continue
			}
			const state = keyStates?.get(provider)
			if (!state || state.status === 'missing') {
				const leg: ByokLeg = { kind: 'credits' }
				resolved.set(id, { ok: true, leg })
				this.#byokCache.set(id, leg)
				continue
			}
			try {
				const leg = await resolveByokLeg(id, () => Promise.resolve(state))
				resolved.set(id, { ok: true, leg })
				this.#byokCache.set(id, leg)
			} catch (error) {
				if (error instanceof ByokError) {
					resolved.set(id, { ok: false, error })
				} else {
					throw error
				}
			}
		}
		return resolved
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
		const results = await this.#resolveByokResults(orgId, modelIds)
		const resolved = new Map<string, ByokLeg>()
		for (const [id, entry] of results) {
			if (!entry.ok) throw entry.error
			resolved.set(id, entry.leg)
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
		const options = buildAIOptions({
			binding: this.getAIBinding(),
			env: this.env,
			gatewayId: byok?.gatewayId,
			requestTimeoutMs: spec.requestTimeoutMs,
			// Per leg: a credits model may fall back to one on the org's own key, whose cost is not hare's.
			metadata: { ...spec.metadata, credential: byok ? 'byok' : 'credits' },
			eventId: spec.eventId,
			maxAttempts: spec.maxAttempts,
		})
		const ai = createAI(options)
		if (byok) {
			// BYOK legs are vendor model objects with `vendorKey: "request"`: the org's key
			// rides the request itself, ahead of Unified Billing in the gateway's credential order.
			if (isDirectByokLeg(byok)) {
				// `createAI` routes by vendor host and has none for these. MiniMax still goes through the named
				// gateway, as its custom provider; a base URL of the org's own is called as it is.
				const provider = gatewayCustomProviderOf(byok, this.env)
				if (!provider || !options.gateway) return buildVendorModel({ modelId: id, leg: byok })
				return buildVendorModel({
					modelId: id,
					leg: byok,
					fetch: customProviderFetch({
						binding: options.binding,
						gateway: options.gateway,
						provider,
						onLogId: (logId) => {
							if (logId) this.#byokLogIds.set(id, logId)
							else this.#byokLogIds.delete(id)
						},
					}),
				})
			}
			return ai(buildVendorModel({ modelId: id, leg: byok }), {
				headers: DEFAULT_GATEWAY_HEADERS,
				vendorKey: 'request',
				...(spec.sessionAffinity && { sessionAffinity: spec.sessionAffinity }),
			})
		}
		const reasoningEffort = creditsReasoningEffort(spec.efforts[id] ?? PROVIDER_DEFAULT)
		return ai(id as CloudflareLanguageModelId, {
			headers: DEFAULT_GATEWAY_HEADERS,
			...(spec.sessionAffinity && { sessionAffinity: spec.sessionAffinity }),
			// The option's type lists low, medium and high, but any level is sent as `reasoning_effort`.
			...(reasoningEffort !== undefined && {
				reasoningEffort: reasoningEffort as ModelOptions['reasoningEffort'],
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
					...(byok ? [answeredAsMiddleware(id, () => this.#byokLogIds.get(id))] : []),
				],
			})
		}
		const primaryModel = legModel(spec.id)
		const { id, fallbackId } = spec
		if (!fallbackId || fallbackId === id) return primaryModel
		// A BYOK primary fails closed: a missing/revoked/invalid key already threw at resolution,
		// and a provider failure surfaces instead of silently billing Unified Billing credits. A fallback
		// on the org's own key bills no credits either, so that one does answer.
		if (!byokFallbackApplies({ primary: spec.byok, fallback: spec.fallbackByok }))
			return primaryModel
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
		// A new facet wakes before `startAgentToolRun` says whose it is, so it has no definition yet.
		if (this.parentPath.length > 0 && !this.#readSubAgentIdentity()) return DEFAULTS.timezone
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
		const { mode, live, turnInstructions, keyterms } = loaded.def.voice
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
		// GPT-Live has no tools of its own: everything it cannot answer goes to Think as a delegation.
		const tools = api === 'openai-live' ? [] : await this.#buildLiveTools(mode)
		if (this.#liveStartGen.get(connection.id) !== gen) return
		const baseInstructions = [
			loaded.def.instructions,
			turnInstructions,
			keyterms.length > 0 && `Names and terms the caller may say: ${keyterms.join(', ')}.`,
			await this.#liveContext(loaded.def),
		]
			.filter(Boolean)
			.join('\n\n')
		if (this.#liveStartGen.get(connection.id) !== gen) return
		const instructions =
			api === 'openai-live'
				? [baseInstructions, GPT_LIVE_DELEGATION_INSTRUCTIONS].filter(Boolean).join('\n\n')
				: mode === 'dual'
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
		const onActivity = () => {
			const active = this.#calls.get(connection.id)
			if (active) this.#touchCall(active)
		}
		// Think's session is the only history: persist spoken live turns into the thread in order.
		const onTranscriptCommit = (role: 'user' | 'assistant', text: string) => {
			transcriptQueue = transcriptQueue
				.then(() =>
					this.addMessages([{ id: crypto.randomUUID(), role, parts: [{ type: 'text', text }] }]),
				)
				.catch((error: unknown) =>
					console.error(
						'Saving live voice transcript to Think session failed',
						describeError(error),
					),
				)
		}
		const onFatalError = () => {
			void this.#endLiveCall(connection.id)
		}
		const askThink = (task: string) =>
			this.#handOff(connection.id, task, {
				model: live.model,
				plainSpeech: loaded.def.voice.plainSpeech,
				// GPT-Live is given the result as the answer to its own delegation.
				announce: api !== 'openai-live',
			})
		const session: LiveCall =
			api === 'openai-live'
				? new GptLiveSession({
						model: vendorModelId(live.model),
						speaker: live.speaker,
						instructions,
						leg,
						connection,
						connect: this.liveSocketConnect(),
						onActivity,
						onTranscriptCommit,
						onDelegate: askThink,
						onFatalError,
					})
				: new LiveVoiceSession({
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
						onActivity,
						onTranscriptCommit,
						onToolCall: async (name, args, signal) => {
							const active = this.#calls.get(connection.id)
							if (active) this.#touchCall(active)
							if (mode === 'dual' && name === DELEGATE_TOOL_NAME) {
								// Answered at once so the call is never silent; the result follows as a notice.
								void askThink(
									typeof args.task === 'string' ? args.task : JSON.stringify(args),
								).catch(() => {})
								return {
									status: 'started',
									note: 'You do not have the result yet. If you have not just done so, tell the caller in a few words that you are on it. Progress and the result will arrive as notices from the app; do not call this again for the same request, and do not guess the answer.',
								}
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
						onFatalError,
					})
		// A setup that fails at once (no key, bad base URL) ends the session, and its call, inside the constructor:
		// registering it now would leave a dead session answering this connection's messages until it closes.
		if (session.ended) return
		this.#liveCalls.set(connection.id, session)
		const pending = this.#takePendingLiveStart(connection.id, gen)
		if (pending) {
			for (const chunk of pending.audio) session.sendAudio(chunk)
			for (const text of pending.pendingText) session.sendText(text, 'caller')
			if (pending.interrupted) session.interrupt()
		}
	}

	/**
	 * Runs a task a live call handed to Think. Neither the caller talking nor hanging up cancels it, and its
	 * reply lands in the thread either way. While it runs the call is told how it is going; when it ends, the
	 * call that asked is told, or whatever call is open by then.
	 */
	#handOff(
		connectionId: string,
		task: string,
		options: { model: string; plainSpeech: boolean; announce: boolean },
	): Promise<string> {
		const id = crypto.randomUUID().slice(0, 8)
		const startedAt = Date.now()
		const seconds = () => Math.round((Date.now() - startedAt) / 1000)
		const calls = new Set<string>()
		let step = ''
		let needsApproval = false
		let requestId: string | undefined
		// The same socket carries the next call, so the call is told apart from its connection.
		const askedBy = this.#calls.get(connectionId)
		console.warn('Voice task started', { task: id, model: options.model })
		this.#delegated++

		const [firstMs, everyMs] = this.voiceProgressMs()
		let timer: ReturnType<typeof setTimeout>
		const report = () => {
			this.#liveCalls
				.get(connectionId)
				?.sendProgress(
					`${APP_NOTICE} The task you handed off is still running after ${seconds()} seconds${
						step ? `; the latest step is ${step}` : ''
					}. It is not finished. Tell the caller in one short sentence that you are still on it.`,
				)
			timer = setTimeout(report, everyMs)
		}
		timer = setTimeout(report, firstMs)

		const answer = (async () => {
			let text = ''
			for await (const delta of streamTurnText((callback) =>
				this.runTurn({
					mode: 'stream',
					input: task,
					channel: VOICE_CHANNEL,
					callback: {
						...callback,
						onStart: (info) => {
							requestId = info.requestId
							return callback.onStart(info)
						},
						onEvent: (json) => {
							const chunk = JSON.parse(json) as { type?: string; toolName?: unknown }
							if (chunk.type === 'tool-approval-request') needsApproval = true
							if (chunk.type?.startsWith('tool-') && typeof chunk.toolName === 'string') {
								step = chunk.toolName.replaceAll('_', ' ')
								calls.add((chunk as { toolCallId?: string }).toolCallId ?? step)
							}
							return callback.onEvent(json)
						},
					},
				}),
			)) {
				text += delta
			}
			const said = (options.plainSpeech ? speakable(text) : text) ?? text
			return needsApproval ? [said, VOICE_NEEDS_APPROVAL].filter(Boolean).join(' ') : said
		})()

		const finish = (result: string, error?: unknown) => {
			clearTimeout(timer)
			this.#delegated--
			const asking = askedBy !== undefined && this.#calls.get(connectionId) === askedBy
			const details = {
				requestId,
				task: id,
				model: options.model,
				ms: Date.now() - startedAt,
				toolCalls: calls.size,
				callEnded: !asking,
			}
			if (error === undefined) console.warn('Voice task finished', details)
			else console.error('Voice task failed', details, describeError(error))
			const targets = !asking ? [...this.#calls.keys()] : options.announce ? [connectionId] : []
			for (const target of targets) this.#announce(target, result)
		}
		this.ctx.waitUntil(
			answer.then(
				(text) => finish(text.trim() || 'It finished without a written answer.'),
				(error: unknown) =>
					finish(
						'It failed before finishing, so there is no result. The chat has no answer.',
						error,
					),
			),
		)
		return answer
	}

	/** First and repeat delay of the spoken progress on a handed-off task; a seam for tests. */
	protected voiceProgressMs(): [number, number] {
		return [VOICE_PROGRESS_FIRST_MS, VOICE_PROGRESS_EVERY_MS]
	}

	/** What a live model, which keeps no thread of its own, needs to know: what the agent remembers and said. */
	async #liveContext(def: AgentDefinition) {
		await this.#syncContextBlocks()
		const remembered = ['memory', ...def.blocks.map((b) => b.label)].flatMap((label) => {
			const content = this.context.getBlock(label)?.content.trim()
			return content ? [`## ${label}\n${content}`] : []
		})
		const lines: string[] = []
		let room = LIVE_HISTORY_CHARS
		for (let i = this.messages.length - 1; i >= 0 && room > 0; i--) {
			const { role, parts } = this.messages[i]
			const text = parts
				.map((p) => (p.type === 'text' ? p.text : ''))
				.join(' ')
				.trim()
			if (!text) continue
			lines.unshift(`${role}: ${text.slice(0, room)}`)
			room -= text.length
		}
		return [
			...remembered,
			...(lines.length
				? [`## The conversation so far, before this call\n${lines.join('\n')}`]
				: []),
		].join('\n\n')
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
		const eligibleTools = Object.entries(toolSet).filter(
			(entry): entry is [string, NonNullable<(typeof toolSet)[string]>] =>
				Boolean(entry[1]?.execute && !entry[1].needsApproval),
		)
		return Promise.all(
			eligibleTools.map(async ([name, t]): Promise<LiveToolDeclaration> => {
				const schema = (await asSchema(t.inputSchema).jsonSchema) as Record<string, unknown>
				return {
					name,
					description: typeof t.description === 'string' ? t.description : name,
					parameters: schema,
				}
			}),
		)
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
			const [, sttLeg] = await Promise.all([
				this.#byokLeg(orgId, tts.model),
				this.#byokLeg(orgId, stt.model),
			])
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
				// The caller is quiet because they are waiting for an answer.
				if (this.#speaking > 0 || this.#delegated > 0) {
					this.#touchCall(call)
					return
				}
				if (this.#liveCalls.has(call.connection.id)) {
					void this.#endLiveCall(call.connection.id)
				} else {
					this.forceEndCall(call.connection)
				}
			} catch (error) {
				console.error('Ending an idle voice call failed', describeError(error))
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
			console.error('Charging a dropped voice call failed', describeError(error)),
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
		this.#announcements.delete(connectionId)
		this.#callSetups.delete(connectionId)
		if (call?.idleTimer !== undefined) {
			clearTimeout(call.idleTimer)
			call.idleTimer = undefined
		}
		if (this.#calls.size === 0) {
			this.#flushPendingEvents().catch((error: unknown) =>
				console.error('Delivering held webhook events failed', describeError(error)),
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
		const sub = this.#readSubAgentIdentity()
		const [selfDecision, parent] = await Promise.all([
			evaluateSpendGate(db, {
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
			}),
			sub ? loadAgentTurn(db, sub.parentAgentId) : Promise.resolve(null),
		])
		if (selfDecision.action === 'refuse') return selfDecision
		if (!sub) return selfDecision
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
			this.#turns.addCost(input.turn, amount)
		}
		return charged ? amount : 0
	}

	/**
	 * Waits out the reply the caller is hearing. It sleeps before looking: the voice library starts synthesizing
	 * the last sentence a few microtasks after the reply is written.
	 */
	async #speechIdle(connectionId: string) {
		do await new Promise((resolve) => setTimeout(resolve, 50))
		while (this.#speaking > 0 && this.#calls.has(connectionId))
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

	#nextSpokenTurn(connectionId: string): number {
		const next = (this.#spokenTurns.get(connectionId) ?? 0) + 1
		this.#spokenTurns.set(connectionId, next)
		return next
	}

	/**
	 * Says a reply the voice pipeline is not streaming, or gives it to a live call to say. Long ones stop at
	 * a sentence: the whole text is in the thread. Waits for any reply still being generated or synthesized
	 * first, so `speak`'s pipeline abort never cuts one off; announcements queue in order.
	 */
	#announce(connectionId: string, text: string) {
		const call = this.#calls.get(connectionId)
		const spoken = speakable(text)
		if (!call?.connection || !spoken) return
		const live = this.#liveCalls.get(connectionId)
		if (live) {
			live.sendText(
				`${APP_NOTICE} A task you were working on has finished. Tell the caller the result now: ${spoken}`,
			)
			return
		}
		const previous = this.#announcements.get(connectionId) ?? Promise.resolve()
		this.#announcements.set(
			connectionId,
			previous.then(() => this.#speakAnnouncement(connectionId, briefly(spoken))),
		)
	}

	async #speakAnnouncement(connectionId: string, text: string) {
		await this.#speechIdle(connectionId)
		const call = this.#calls.get(connectionId)
		if (!call?.connection) return
		await this.speak(call.connection, text).catch((error: unknown) =>
			console.error('Speaking a finished task failed', describeError(error)),
		)
	}

	/**
	 * A spoken turn is a Think turn; its streamed reply text is what gets spoken. Talking over it stops the
	 * speech, and cancels the turn only when it is nothing but talk: one still thinking or using tools carries
	 * on, and its answer is said when it lands.
	 */
	override async onTurn(transcript: string, context: VoiceTurnContext) {
		const call = this.#calls.get(context.connection.id)
		if (call) this.#touchCall(call)
		// The turn gate refuses the reply, but speech-to-text is charged until the call ends.
		let loaded: Loaded
		try {
			loaded = await this.#load()
		} catch (error) {
			if (error instanceof AgentUnavailableError) this.forceEndCall(context.connection)
			throw error
		}
		const { connection, signal } = context
		const heard = this.#nextSpokenTurn(connection.id)
		const turn = new AbortController()
		let reply = ''
		let usedTool = false
		signal.addEventListener(
			'abort',
			() => {
				if (reply && !usedTool) turn.abort()
			},
			{ once: true },
		)
		this.#speaking++
		const startedAt = Date.now()
		let firstTextMs: number | null = null
		const streamed = streamTurnText(async (callback) => {
			try {
				await this.runTurn({
					mode: 'stream',
					input: transcript,
					channel: VOICE_CHANNEL,
					signal: turn.signal,
					callback: {
						...callback,
						onEvent: (json) => {
							const chunk = JSON.parse(json) as { type?: string; delta?: unknown }
							if (chunk.type === 'text-delta' && typeof chunk.delta === 'string') {
								firstTextMs ??= Date.now() - startedAt
								reply += chunk.delta
							} else if (chunk.type?.startsWith('tool-')) usedTool = true
							return callback.onEvent(json)
						},
					},
				})
			} finally {
				this.#speaking--
				if (!signal.aborted)
					warnIfSlow('first text', { model: loaded.def.model.id, ms: firstTextMs, usedTool })
			}
			// Its speech was cut off but it ran to the end. Small talk the caller has moved past stays unsaid.
			const stale = !usedTool && this.#spokenTurns.get(connection.id) !== heard
			if (signal.aborted && !turn.signal.aborted && !stale) this.#announce(connection.id, reply)
		})
		if (loaded.def.voice.replySpeech === 'reply') {
			// Wait for the whole reply, then speak it once: the pipeline synthesizes a string as one unit.
			let text = ''
			for await (const chunk of streamed) text += chunk
			return text
		}
		return streamed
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
		// An isolated run's thread is new each time, so it reads the member's memory from the main thread. It
		// cannot write there: the blocks have no `set`.
		// A copy of the agent reads the same way, from the thread it was started for.
		const snapshot =
			this.parentPath.length === 0
				? this.#isIsolatedRun()
				: !!this.#readSubAgentIdentity()?.scope.ephemeral
		if (def.memory.enabled) {
			blocks.push({
				label: 'memory',
				description: snapshot
					? 'Durable facts about the user: people, projects, preferences. Read-only in this run: a snapshot from the main conversation, which this run cannot save to'
					: 'Durable facts about the user: people, projects, preferences. Keep it current; it outlasts the conversation history',
				maxTokens: def.memory.maxTokens,
				...(snapshot && {
					provider: { get: async () => (await this.#mainThreadBlock('memory')) ?? '' },
				}),
			})
		}
		for (const block of def.blocks) {
			if (snapshot && block.writable) {
				blocks.push({
					label: block.label,
					description: block.description,
					maxTokens: block.maxTokens,
					// `??`: a block the main thread cleared stays cleared.
					provider: {
						get: async () => (await this.#mainThreadBlock(block.label)) ?? block.initial,
					},
				})
				continue
			}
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
	 * What this main thread has stored in its memory block or a writable custom block, or null when nothing was
	 * written. For Durable Object RPC from the member's isolated runs; it is not `@callable`.
	 */
	async readContextBlock(label: string): Promise<string | null> {
		if (this.parentPath.length > 0 || this.#isIsolatedRun()) return null
		const def = await this.#peek()
		if (!def) return null
		const shared =
			label === 'memory'
				? def.memory.enabled
				: def.blocks.some((block) => block.writable && block.label === label)
		if (!shared) return null
		return new AgentContextProvider(
			this,
			contextBlockKey({ label, sessionId: this.session.sessionId }),
		).get()
	}

	/** A block as the member's main thread holds it. A run does not fail because memory could not be read. */
	async #mainThreadBlock(label: string): Promise<string | null> {
		try {
			const main = await this.#memberInstance(this.#identity())
			return await main.readContextBlock(label)
		} catch (error) {
			this.#unreadBlocks.set(label, error)
			return null
		}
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
	 * Installs one wrapper per session: explicit `compact()` calls (Think's overflow layers, in the middle
	 * of a turn) are let through to the compaction function; auto-compaction from an append is deferred
	 * instead. One compaction runs per session at a time, so two paths never summarize the same span.
	 */
	#compactionControlFor(session: ThinkSession): CompactionControl {
		const existing = this.#compactionControls.get(session)
		if (existing) return existing
		const rawCompact = session.compact.bind(session)
		const control: CompactionControl = { rawCompact, allowed: new Set<symbol>() }
		this.#compactionControls.set(session, control)
		session.compact = async (leafId?: string | null) => {
			const settings = (this.#loaded?.def ?? DEFAULTS).session
			// Nothing streams while a turn waits here, so the wait ends well inside the stall limit.
			const timeoutMs = this.activeTurn
				? midTurnSummaryTimeoutMs({
						summaryTimeoutMs: settings.summaryTimeoutMs,
						stallTimeoutMs: this.chatStreamStallTimeoutMs,
					})
				: settings.summaryTimeoutMs
			const running = control.running
			const requestId = this.activeTurn?.requestId
			if (!running) return await this.#startCompaction(control, { leafId, timeoutMs, requestId })
			// The compaction in flight covers the same thread; take its result, or go on without one.
			let timer: ReturnType<typeof setTimeout> | undefined
			try {
				return await Promise.race([
					running.result,
					new Promise<null>((resolve) => {
						timer = setTimeout(() => resolve(null), timeoutMs)
					}),
				])
			} finally {
				clearTimeout(timer)
			}
		}
		return control
	}

	/** Starts the session's one compaction; callers check `control.running` first. */
	#startCompaction(
		control: CompactionControl,
		options: { leafId?: string | null; timeoutMs: number; requestId: string | undefined },
	): CompactionRun['result'] {
		const token = Symbol('compact')
		control.allowed.add(token)
		// Registered before the call, so the compaction function finds its timeout however soon it runs.
		const run = { timeoutMs: options.timeoutMs, requestId: options.requestId } as CompactionRun
		control.running = run
		run.result = control
			.rawCompact(options.leafId)
			.then((result) => {
				if (result) this.#postTurnErrors.resolve('compaction')
				return result
			})
			.finally(() => {
				control.allowed.delete(token)
				if (control.running === run) control.running = undefined
			})
		return run.result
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
					this.#scheduleBackgroundCompaction(control)
					return Promise.resolve(null)
				}
				control.allowed.delete(allowed)
				// A summary that just failed would stall each later step of the same turn the same way.
				const turn = this.activeTurn?.requestId
				if (turn && turn === this.#summaryFailedTurn) return Promise.resolve(null)
				// Built per compaction, so changed sizes and the summary model's last speed apply to the next one.
				const settings = (this.#loaded?.def ?? DEFAULTS).session
				const timeoutMs = control.running?.timeoutMs ?? settings.summaryTimeoutMs
				const requestId = control.running?.requestId
				const plan = planSummaryRound({
					summaryRoundTokens: settings.summaryRoundTokens,
					timeoutMs,
					...(this.#summaryTokensPerSecond !== undefined && {
						tokensPerSecond: this.#summaryTokensPerSecond,
					}),
				})
				return createCompactFunction({
					summarize: (prompt) =>
						this.#summarize({
							prompt,
							timeoutMs,
							maxOutputTokens: plan.maxOutputTokens,
							requestId,
						}),
					keepRecentTokens: settings.keepRecentTokens,
				})(
					boundSummaryRound(messages, {
						summaryRoundTokens: plan.roundTokens,
						keepRecentTokens: settings.keepRecentTokens,
					}),
				)
			},
			onError: (error) =>
				this.#reportPostTurnFailure('compaction', error, control.running?.requestId),
		})
	}

	/** Runs an append-triggered compaction after the turn's reply is committed, visibly reported. */
	#scheduleBackgroundCompaction(control: CompactionControl) {
		if (control.background) return
		const requestId = this.activeTurn?.requestId
		const task = this.#compactInRounds(control, requestId)
			.catch((error: unknown) => this.#reportPostTurnFailure('compaction', error, requestId))
			.finally(() => {
				control.background = undefined
			})
		control.background = task
		try {
			this.ctx.waitUntil(task)
		} catch (error) {
			this.#reportPostTurnFailure('hook', error, requestId)
		}
	}

	/**
	 * Summarizes a round at a time until nothing is left before the recent tail. Each round is stored as
	 * it lands and is bounded by the summary timeout, so a failure keeps the progress made before it.
	 */
	async #compactInRounds(control: CompactionControl, requestId: string | undefined) {
		// Yield a task so the reply's commit and done frame settle before the summary model call starts.
		await new Promise<void>((resolve) => setTimeout(resolve, 0))
		let summarizedTo: string | undefined
		for (;;) {
			const running = control.running
			if (running) {
				// A turn is compacting the same thread; its failure is reported there.
				await running.result.catch(() => undefined)
				continue
			}
			const timeoutMs = (this.#loaded?.def ?? DEFAULTS).session.summaryTimeoutMs
			const result = await this.#startCompaction(control, { timeoutMs, requestId })
			if (!result || result.toMessageId === summarizedTo) return
			summarizedTo = result.toMessageId
		}
	}

	/** Writes a compaction summary with the fallback model and charges it on the `compaction` meter. */
	async #summarize(options: {
		prompt: string
		timeoutMs: number
		/** Bounds how long the call can run; the prompt is told, so the summary is written to fit. */
		maxOutputTokens: number
		requestId: string | undefined
	}): Promise<string> {
		const { timeoutMs, maxOutputTokens, requestId } = options
		const prompt = capSummaryPrompt(options.prompt, maxOutputTokens)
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
		const started = Date.now()
		const call = {
			requestId,
			model: fallback,
			promptChars: prompt.length,
			timeoutMs,
			maxOutputTokens,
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
				// The summary has its own small output cap, which reasoning can use up before any text is written.
				efforts: {
					[fallback]: summaryEffort({
						id: fallback,
						efforts: loaded?.listedEfforts[fallback] ?? [],
					}),
				},
				sampling: undefined,
				// The summary has its own limit; the chat request timeout must not cut it short.
				requestTimeoutMs: timeoutMs,
			}),
			prompt,
			maxOutputTokens,
			abortSignal: AbortSignal.timeout(timeoutMs),
			...(tracing && {
				telemetry: {
					isEnabled: true,
					integrations: cloudflareTelemetry({
						tracing,
						content: (loaded?.def ?? DEFAULTS).tracing.content,
					}),
				},
			}),
		}).catch((error: unknown) => {
			this.#summaryFailedTurn = this.activeTurn?.requestId
			// A summary that ran out of time gets a smaller round next; any other failure says nothing of speed.
			if (
				error instanceof Error &&
				(error.name === 'TimeoutError' || error.name === 'AbortError')
			) {
				this.#summaryTokensPerSecond = summarySpeedAfter({
					...(this.#summaryTokensPerSecond !== undefined && {
						previous: this.#summaryTokensPerSecond,
					}),
					outcome: 'failed',
				})
			}
			console.error('Session compaction summary failed', {
				...call,
				durationMs: Date.now() - started,
				...describeError(error),
			})
			throw error
		})
		const durationMs = Date.now() - started
		const outputTokens = result.usage.outputTokens ?? Math.ceil(result.text.length / 4)
		this.#summaryTokensPerSecond = summarySpeedAfter({
			...(this.#summaryTokensPerSecond !== undefined && { previous: this.#summaryTokensPerSecond }),
			outcome: { outputTokens, durationMs },
		})
		console.warn('Session compaction summarized', {
			...call,
			durationMs,
			summaryChars: result.text.length,
			outputTokens,
			finishReason: result.finishReason,
		})
		await this.#chargeCompaction(fallback, result, requestId)
		if (!result.text.trim() && result.finishReason === 'length') {
			// An empty summary compacts nothing and says nothing; this one is reported.
			throw new Error(
				`Compaction summary used its ${maxOutputTokens} output tokens before writing any text.`,
			)
		}
		return result.text
	}

	/** Charges a compaction summary (meter `compaction`) at the summarizing model's catalog price. */
	async #chargeCompaction(
		model: string,
		result: { usage: unknown; providerMetadata?: unknown },
		requestId: string | undefined,
	) {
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
			console.error(`No catalog price for ${answeredBy}; compaction not charged`, { requestId })
			return
		}
		const turn = this.activeTurn?.requestId
		await this.#charge(loaded, {
			meter: 'compaction',
			ref: `compaction:${crypto.randomUUID()}:0:compaction`,
			cost: price && !byok ? tokenCost(usageOf(result.usage), price) : exactCost([]),
			billing,
			model: answeredBy,
			qty: tokenQty(usageOf(result.usage)),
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
				console.error('Delivering held webhook events on start failed', describeError(error)),
			)
		}
		// onStart is the input gate: a throw here drops the frame or alarm that woke the agent, so the
		// schedule reconcile reports its own failures instead of raising them.
		await Promise.all([this.#reconcileSchedulesOnStart(), this.#reconcileAsyncToolsOnStart()])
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
				const call = this.#mcpCall.getStore() ?? this.#activeMcpCall(serverId)
				// Nobody waits on a request whose call is over: a server may ask after being told to stop.
				if (!call || call.ended) return { action: 'cancel' as const }
				if (call.promptTo === null) {
					call.refused = true
					return { action: 'decline' as const }
				}
				const mode = this.#elicitationModes.get(serverId) ?? 'off'
				const parsed = elicitationAllows(mode, kind) ? parseElicitation(request.params) : null
				if (!parsed) return { action: 'decline' as const }
				if (call.promptTo !== this.name) {
					const chat = await this.#memberChat(call.promptTo)
					if (call.ended) return { action: 'cancel' as const }
					return chat.askProxiedElicitation(call.orgId, serverId, parsed, call.id)
				}
				return this.#elicitations.ask({
					server: serverId,
					request: parsed,
					signal,
					owner: call.id,
				})
			}
		this.mcp.configureElicitationHandlers({ form: handler('form'), url: handler('url') })
	}

	/**
	 * The call a server's request belongs to. A request that arrives on the connection's own stream (legacy
	 * SSE, or a streamable-HTTP GET stream) is outside the call's async context; while a call on that server
	 * is in flight, prefer one that cannot prompt, so an isolated run never reaches the member's chat.
	 */
	#activeMcpCall(serverId: string): McpCallContext | undefined {
		const active = this.#activeMcpCalls.get(serverId)
		if (!active?.size) return undefined
		return [...active].find((call) => call.promptTo === null) ?? [...active][0]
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
		context,
	}: {
		serverId: string
		tool: string
		input: unknown
		signal?: AbortSignal
		context?: McpCallContext
	}) {
		const call: McpCallContext = context ?? {
			id: crypto.randomUUID(),
			orgId: '',
			promptTo: this.name,
		}
		const requestId = this.activeTurn?.requestId
		const active = this.#activeMcpCalls.get(serverId) ?? new Set<McpCallContext>()
		if (!this.#activeMcpCalls.has(serverId)) this.#activeMcpCalls.set(serverId, active)
		active.add(call)
		return this.#mcpCall.run(call, async () => {
			const cancel = () => {
				call.ended = true
				if (!call.promptTo) return
				if (call.promptTo === this.name) return this.#elicitations.cancel(call.id)
				void this.#memberChat(call.promptTo)
					.then((chat) => chat.cancelProxiedElicitation(call.orgId, call.id))
					.catch((error: unknown) =>
						console.warn(
							'Cancelling a proxied MCP prompt failed',
							{ requestId },
							describeError(error),
						),
					)
			}
			signal?.addEventListener('abort', cancel)
			try {
				const result = await this.mcp.callTool(
					{ serverId, name: tool, arguments: input as Record<string, unknown> },
					{ signal, timeout: ELICITATION_TIMEOUT_MS + 60_000 },
				)
				// A success stands even after a refused prompt: the tool did its work, and calling it a
				// failure invites a repeat.
				if (result.isError) throw new Error(toolErrorText(result))
				return result
			} catch (error) {
				// A call that ended (timed out, say) takes its prompt with it.
				cancel()
				if (call.refused) return refusedInput(error)
				throw error
			} finally {
				signal?.removeEventListener('abort', cancel)
				call.ended = true
				active.delete(call)
				if (active.size === 0) this.#activeMcpCalls.delete(serverId)
			}
		})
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

	// Keeps #reconcileMcp clean; actual state lives in HareMcpSecretStateStore.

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
		const { agentId } = this.#identity()
		const kek = this.env.MCP_SECRET_KEK?.trim() || this.env.WEBHOOK_KEK?.trim()
		this.#configureElicitation(def)
		const validServers = def.mcp.servers.filter(
			(s) => !this.#mcpProblem(s.url) && !this.#isMcpDisconnected(s.name),
		)
		const secretsByServer =
			validServers.length > 0
				? await getMcpServerSecrets(createDb(this.env.DB), {
						agentId,
						serverNames: validServers.map((s) => s.name),
					})
				: new Map<string, McpServerSecretRecord>()
		const wantedEntries = await Promise.all(
			validServers.map(async (s) => {
				const url = new URL(s.url).href
				const secret = secretsByServer.get(s.name)
				let headers: Record<string, string> | undefined
				let fingerprint = 'none'
				if (secret) {
					const stamp = secret.updatedAt.toISOString()
					if (!kek) {
						console.error(
							`MCP server ${s.name} header secret is unavailable: missing MCP_SECRET_KEK or WEBHOOK_KEK`,
							{ requestId: this.activeTurn?.requestId },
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
								{ requestId: this.activeTurn?.requestId },
							)
							fingerprint = `secret:${secret.headerName}:${stamp}:unavailable`
						}
					}
				}
				// What a server is told it may ask is fixed at its handshake, so a changed setting reconnects it.
				if (s.elicitation !== 'off') fingerprint += `|elicitation:${s.elicitation}`
				const { transport, elicitation } = s
				return [s.name, { url, transport, headers, elicitation, fingerprint }] as const
			}),
		)
		const wanted = new Map(wantedEntries)
		const registered = new Map(this.mcp.listServers().map((server) => [server.id, server]))
		const removals: Promise<void>[] = []
		for (const [id, server] of Object.entries(this.getMcpServers().servers)) {
			const want = wanted.get(id)
			const row = registered.get(id)
			if (
				!want ||
				new URL(server.server_url).href !== want.url ||
				!row ||
				this.#registeredMcpTransport(row.server_options) !== want.transport ||
				(this.#mcpSecrets.get(id) ?? 'none') !== want.fingerprint
			) {
				removals.push(
					this.removeMcpServer(id).then(() => {
						this.#mcpSecrets.clear(id)
					}),
				)
			}
		}
		if (removals.length > 0) await Promise.all(removals)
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
						`MCP server ${name} did not connect`,
						{ requestId: this.activeTurn?.requestId },
						describeError(error),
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
			if (present[name] && (this.#mcpSecrets.get(name) ?? 'none') !== want.fingerprint)
				this.#mcpSecrets.set(name, want.fingerprint)
		}
	}

	/** Connects the definition's servers, waiting at most `mcp.connectTimeoutMs` for them to be ready. */
	async #readyMcp(def: AgentDefinition, organizationId: string) {
		await this.#reconcileMcp(def, organizationId)
		if (def.mcp.connectTimeoutMs > 0 && def.mcp.servers.length > 0)
			await this.mcp.waitForConnections({ timeout: def.mcp.connectTimeoutMs })
	}

	/** Whether this run, or the live chat this facet belongs to, is an isolated run. */
	#isIsolatedTree(): boolean {
		return this.#isIsolatedRun() || this.parentPath.some((step) => step.name.includes('.api:'))
	}

	/** The live chat instance that may show a proxied call's prompt, or null when nobody can answer. */
	#promptChat(): string | null {
		return this.#isIsolatedTree() ? null : (this.parentPath[0]?.name ?? this.name)
	}

	/** Whether this turn's MCP tools are reached through the member instance that owns them. */
	#proxiesMcp(): boolean {
		return (
			this.#readSubAgentIdentity() !== undefined ||
			(this.#isIsolatedRun() && this.activeTurn?.channel === API_CHANNEL)
		)
	}

	/**
	 * This instance's MCP tools, as both the model and its code call them. A proxied turn's come from the
	 * member instance that owns them.
	 */
	#mcpToolSet(): ToolSet {
		// The owning instance handles prompts for the calls proxied to it.
		if (this.#proxiesMcp()) return this.#proxiedMcp.tools
		const tools: ToolSet = { ...this.mcp.getAITools() }
		for (const { serverId, name: tool } of this.mcp.listTools()) {
			const key = mcpToolKey({ serverId, name: tool })
			const found = tools[key]
			if (!found || (this.#elicitationModes.get(serverId) ?? 'off') === 'off') continue
			tools[key] = {
				...found,
				execute: (input: unknown, options: { abortSignal?: AbortSignal }) =>
					this.#callElicitingTool({ serverId, tool, input, signal: options.abortSignal }),
			}
		}
		return tools
	}

	#mcpEntries(): Array<{ serverId: string; name: string; annotations?: McpToolAnnotations }> {
		return this.#proxiesMcp() ? this.#proxiedMcp.descriptors : this.mcp.listTools()
	}

	/** The top-level instance holding one of this member's agents' MCP servers. */
	#memberInstance(options: { agentId: string; userId: string }) {
		return getAgentByName(this.env.HareChat, connectInstanceName(options.agentId, options.userId))
	}

	/**
	 * Fetches this turn's MCP tools from the member instance that owns them: a sub-agent's own, or the
	 * member's main instance for an isolated run. A failure leaves the turn without them rather than
	 * failing it.
	 */
	async #loadProxiedMcp(
		owner: { agentId: string; userId: string; orgId: string; label: string },
		def: AgentDefinition,
	) {
		this.#proxiedMcp = { descriptors: [], tools: {} }
		this.#proxiedMcpStatus = []
		if (def.mcp.servers.length === 0) return
		try {
			const stub = await this.#memberInstance({ agentId: owner.agentId, userId: owner.userId })
			const client = stub as unknown as McpOwner
			// A copy of the agent gets only the servers its parent had, not all the member instance has.
			const allowed = new Set(def.mcp.servers.map((s) => s.name))
			const [raw, statuses] = await Promise.all([
				client.listMcpToolDescriptors(owner.orgId),
				// Only the prompt's note needs the states, so failing to read them must not cost the tools.
				this.#readSubAgentIdentity()
					? Promise.resolve<Array<Pick<McpServerStatus, 'name' | 'state' | 'error'>>>([])
					: client.listMcpServerStatuses(owner.orgId).catch((error) => {
							console.warn(
								`${owner.label} could not read its MCP server states`,
								{ requestId: this.activeTurn?.requestId },
								describeError(error),
							)
							return []
						}),
			])
			this.#proxiedMcpStatus = statuses
			const descriptors = raw.filter((d) => allowed.has(d.serverId))
			const promptTo = this.#promptChat()
			const tools = proxiedMcpTools({
				descriptors,
				call: (input, signal) =>
					callOnOwner({ owner: client, orgId: owner.orgId, input: { ...input, promptTo }, signal }),
			})
			this.#proxiedMcp = { descriptors, tools }
		} catch (error) {
			console.error(
				`${owner.label} could not reach its MCP servers`,
				{ requestId: this.activeTurn?.requestId },
				describeError(error),
			)
			this.#proxiedMcpStatus = def.mcp.servers.map(({ name }) => ({
				name,
				state: 'failed' as const,
				error: null,
			}))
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
	 * For a sub-agent facet or isolated run, over Durable Object RPC only: this member instance's state
	 * for each of the agent's configured servers. Deliberately not `@callable()`.
	 */
	async listMcpServerStatuses(
		orgId: string,
	): Promise<Array<Pick<McpServerStatus, 'name' | 'state' | 'error'>>> {
		const { def } = await this.#loadForFacet(orgId)
		return this.#mcpStatus(def).map(({ name, state, error }) => ({ name, state, error }))
	}

	/**
	 * Runs one MCP tool for a sub-agent facet or isolated run. Not `@callable()`: a browser must not get
	 * around the approval decision the facet makes before calling.
	 */
	async callMcpTool(
		orgId: string,
		{
			serverId,
			name,
			args,
			promptTo,
			callId = crypto.randomUUID(),
		}: {
			serverId: string
			name: string
			args: Record<string, unknown>
			promptTo?: string | null
			callId?: string
		},
	) {
		// Registered before anything is awaited, so a cancel sent after this call finds it.
		const stop = new AbortController()
		this.#proxiedCalls.set(callId, stop)
		try {
			const { def } = await this.#loadForFacet(orgId)
			const server = def.mcp.servers.find((s) => s.name === serverId)
			if (!server || server.approval === 'never' || this.#mcpProblem(server.url))
				throw new Error(`MCP server ${serverId} is not available`)
			stop.signal.throwIfAborted()
			if (server.elicitation !== 'off') {
				return await this.#callElicitingTool({
					serverId,
					tool: name,
					input: args,
					signal: stop.signal,
					context: { id: callId, orgId, promptTo: promptTo === undefined ? this.name : promptTo },
				})
			}
			const result = await this.mcp.callTool(
				{ serverId, name, arguments: args },
				{ signal: stop.signal },
			)
			if (result.isError) throw new Error(toolErrorText(result))
			return result
		} finally {
			this.#proxiedCalls.delete(callId)
		}
	}

	/** For a caller whose turn was stopped, over Durable Object RPC only: ends its call running here. */
	async cancelMcpTool(callId: string): Promise<void> {
		this.#proxiedCalls.get(callId)?.abort()
	}

	/** Another member instance's live chat, to show or cancel a proxied call's prompt. */
	async #memberChat(name: string): Promise<McpPromptChat> {
		const chat = await getAgentByName(this.env.HareChat, name)
		return chat as unknown as McpPromptChat
	}

	/**
	 * For a proxied call, over Durable Object RPC only: shows the server's prompt in this live chat. Not
	 * `@callable()`: callers on another member instance ask here, and the member answers on this socket.
	 */
	async askProxiedElicitation(
		orgId: string,
		serverId: string,
		request: ElicitationRequest,
		callId: string,
	): Promise<ElicitationReply> {
		const { row } = await this.#load()
		if (row.organizationId !== orgId) throw new Error('Agent not found')
		return this.#elicitations.ask({ server: serverId, request, owner: callId })
	}

	/** For a proxied call that ended: clears its prompt here, as the calling instance's cancel would. */
	async cancelProxiedElicitation(orgId: string, callId: string): Promise<void> {
		const { row } = await this.#load()
		if (row.organizationId !== orgId) throw new Error('Agent not found')
		this.#elicitations.cancel(callId)
	}

	/**
	 * Replaces sign-in links whose OAuth state has expired. The SDK refuses such a callback but keeps offering
	 * the dead link until the server is reconnected; a live link is left alone.
	 */
	async #renewExpiredSignIns(def: AgentDefinition) {
		const requestId = this.activeTurn?.requestId
		const servers = this.getMcpServers().servers
		await Promise.all(
			def.mcp.servers.map(async ({ name }) => {
				const server = servers[name]
				if (server?.state !== 'authenticating' || !server.auth_url) return
				const state = new URL(server.auth_url).searchParams.get('state')
				const provider = this.mcp.mcpConnections[name]?.options.transport.authProvider
				if (!state || !provider || (await provider.checkState(state)).valid) return
				await this.reconnectMcpServer(name).catch((error: unknown) =>
					console.error(
						`MCP server ${name} did not renew its sign-in link`,
						{ requestId },
						describeError(error),
					),
				)
			}),
		)
	}

	/** The definition's servers with this member's connection state. */
	/** Whether this member disconnected the server, which holds until they connect it again. */
	#isMcpDisconnected(name: string) {
		return this.ctx.storage.kv.get(`${MCP_DISCONNECTED_PREFIX}${name}`) === true
	}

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
			const state = problem
				? 'rejected'
				: this.#isMcpDisconnected(name)
					? 'disconnected'
					: (server?.state ?? 'connecting')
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
		const mcpMeta = new Map<string, { serverId: string; annotations?: McpToolAnnotations }>()
		for (const entry of this.#mcpEntries()) {
			const key = mcpToolKey(entry)
			mcpMeta.set(key, {
				serverId: entry.serverId,
				annotations: entry.annotations,
			})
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
							known: !isCallTool || Object.hasOwn(this.#reachable, targetName),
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
								known: true,
								toolCallId: options?.toolCallId ?? '',
								serverId: null,
								turnId: this.activeTurn?.requestId ?? null,
								// Its own signal: the turn's aborts when the reply ends, which this run outlives.
								run: (signal) =>
									codeExecute(asyncDecision.cleanInput, { ...options, abortSignal: signal }),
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
	 * that would ask is withheld. Where nobody can confirm a turn, the agent's own settings tool is let through
	 * unasked, because it is then built to refuse (`#selfSettingsTools`).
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
		const canConfirm = this.#canConfirm()
		return (name: string) => {
			const meta = mcpMeta.get(name)
			const mode = approvalFor({
				def,
				toolName: name,
				mcpServerId: meta?.serverId,
				mcpAnnotations: meta?.annotations,
			})
			if (mode === 'ask' && unattended) return 'never'
			return mode === 'ask' && name === SELF_SETTINGS_WRITE_TOOL && !canConfirm ? 'always' : mode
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
			turnId: () => this.activeTurn?.requestId,
			onToolFailure: ({ tool, failure, executionId, turnId }) =>
				this.#logToolFailure({
					turn: turnId ?? (executionId && decidedTurnId(executionId)),
					tool,
					failure,
				}),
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
			...this.#mcpToolSet(),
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
				// Code calls tools the model never sees: count each under its own name, beside `execute` itself.
				onCall: ({ failed }) => {
					const turn = this.activeTurn?.requestId
					if (turn) this.#countToolCall({ turn, name, failed })
				},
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
			// Nothing continues the reply that paused, so its record need not be kept.
			if (options?.autoContinue === false) this.#toolCalls.forget(executionId)
			return super.rejectExecution(executionId, reason, options)
		})
	}

	/** Checks an approval against the agent as it is now and rebuilds the runtime for it; null when it may run. */
	async #codeApprovalProblem(executionId: string, seq: number | undefined) {
		try {
			const before = await this.#load()
			await this.#readyMcp(before.def, before.row.organizationId)
			// Connecting can take seconds, so read again: what is checked from here is what runs.
			const { def } = await this.#load()
			if (this.#approvalResolver(def)(CODE_EXECUTION_TOOL_NAME) === 'never')
				return 'Code execution is turned off for this agent.'
			await this.#assertCanSpend('user')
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
		Object.assign(tools, this.#subAgentTools(def))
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
		if (def.tools.selfSettings && !this.#readSubAgentIdentity()) {
			Object.assign(tools, this.#selfSettingsTools())
		}
		return tools
	}

	#selfSettingsTools(): ToolSet {
		return createSelfSettingsTools({
			deps: () => {
				const hosts = this.#hareHosts()
				if (typeof hosts === 'string') throw new Error(hosts)
				return {
					db: createDb(this.env.DB),
					ai: this.env.AI,
					background: (task) => this.ctx.waitUntil(task),
					fetch: (url, init) => fetch(url, init),
					byokKek: this.env.BYOK_KEK,
					webhookKek: this.env.WEBHOOK_KEK,
					...hosts,
				}
			},
			scope: async () => {
				const { row } = this.#loaded ?? (await this.#load())
				return {
					organizationId: row.organizationId,
					agentId: row.agentId,
					userId: this.#identity().userId,
				}
			},
			canConfirm: this.#canConfirm(),
		})
	}

	/**
	 * Whether the member is at the chat to approve a call in this turn: they typed the message it answers.
	 * Not on a call, over the API, or in a turn started by a schedule, a webhook, a workflow or a task's result.
	 */
	#canConfirm(): boolean {
		if (!this.#canRunInBackground()) return false
		const turn = this.activeTurn
		if (turn && (turn.channel === VOICE_CHANNEL || !CHAT_TRIGGERS.has(turn.trigger))) return false
		const metadata = this.messages.filter((m) => m.role === 'user').at(-1)?.metadata as
			{ source?: unknown } | undefined
		return metadata?.source !== TASK_MESSAGE_SOURCE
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
	 * Counts the runs started for one request against `maxSpawns` (0 is no cap), before they start. Give
	 * back with `count < 0` the ones that never ran. A task result's follow-up turn is part of the request
	 * that started the task, so results cannot chain new runs past the cap.
	 */
	#countSpawns(count: number, maxSpawns: number | null) {
		// A sub-agent's allowance is for its whole run, however many messages reach it.
		const request = this.#readSubAgentIdentity()
			? ''
			: (this.messages
					.filter(
						(m) =>
							m.role === 'user' &&
							(m.metadata as { source?: unknown } | undefined)?.source !== TASK_MESSAGE_SOURCE,
					)
					.at(-1)?.id ?? '')
		if (this.#spawns.request !== request) this.#spawns = { request, used: 0 }
		if (maxSpawns !== null && this.#spawns.used + count > maxSpawns)
			throw new Error(
				`Sub-agent limit reached for this request (${this.#spawns.used}/${maxSpawns}). Answer with what you have.`,
			)
		this.#spawns.used += count
	}

	/** How many runs of one inline worker are still live, including those being started here. */
	#liveWorkerRuns(workerKey: string) {
		const pending = this.#pendingWorkerRuns.get(workerKey)
		let count = pending?.size ?? 0
		for (const record of this.tasks.peekList({
			definition: ['__cf_agent_tool', '__cf_agent_tool_detached'],
			status: ['pending', 'running'],
			results: false,
			limit: Number.MAX_SAFE_INTEGER,
		})) {
			if (pending?.has(record.runId)) continue
			const display = record.metadata?.display
			if (
				display &&
				typeof display === 'object' &&
				!Array.isArray(display) &&
				display.worker === workerKey
			)
				count++
		}
		return count
	}

	/**
	 * Starts one run per task under one tool call, so every run shows on that call's card. A run that fails
	 * throws, which marks the call as an error; a batch throws only when all of its runs failed.
	 */
	async #delegate(options: {
		def: AgentDefinition
		tasks: { input: SubAgentInput; name: string }[]
		runIds: string[]
		batch: boolean
		detached?: ReturnType<typeof subAgentDetachedConfig>
		toolCallId: string | undefined
		signal: AbortSignal | undefined
		workerKey?: string
	}) {
		const { def, tasks, runIds, batch, detached, toolCallId, signal, workerKey } = options
		const maxSpawns = this.#spawnLimit(def)
		this.#countSpawns(tasks.length, maxSpawns)
		// A run that may start its own takes them out of this request's limit, split between the tasks,
		// so depth cannot multiply it.
		const [first] = tasks
		if (first && first.input.scope.depth < first.input.scope.maxDepth) {
			// One share is kept for this instance.
			const share =
				maxSpawns === null ? null : Math.floor((maxSpawns - this.#spawns.used) / (tasks.length + 1))
			this.#spawns.used += (share ?? 0) * tasks.length
			for (const { input } of tasks) input.scope = { ...input.scope, spawnAllowance: share }
		}
		const ChildClass = this.constructor as ChatCapableAgentClass
		const results = await Promise.all(
			tasks.map(async ({ input, name }, index) => {
				const result: {
					runId: string
					status: string
					summary?: string
					error?: string
				} = await this.runAgentTool(ChildClass, {
					input,
					// Clients are shown the preview, which defaults to the whole input, identity and all.
					inputPreview: input.task,
					runId: runIds[index],
					parentToolCallId: toolCallId,
					display: { name, ...(workerKey && { worker: workerKey }) },
					...(detached ? { detached } : { signal }),
				})
				if (isRefusedForSlots(result)) this.#countSpawns(-1, maxSpawns)
				const ok = result.status === 'completed' || result.status === 'running'
				return {
					ok,
					name,
					task: input.task,
					runId: result.runId,
					status: result.status,
					...(result.summary && { summary: result.summary }),
					...(!ok && { error: result.error || `The run ended as ${result.status}` }),
				}
			}),
		)
		this.ctx.waitUntil(
			this.clearAgentToolRuns({
				olderThan: Date.now() - TASK_RETENTION_MS,
				status: ['completed', 'error', 'aborted', 'interrupted'],
			}).catch((error: unknown) =>
				console.warn(
					'Clearing old sub-agent runs failed',
					{ requestId: this.activeTurn?.requestId },
					describeError(error),
				),
			),
		)
		const failed = results.filter((r) => !r.ok)
		if (failed.length === results.length)
			throw new Error(failed.map((r) => `${r.name}: ${r.error}`).join('\n'))
		if (batch) return results
		const [only] = results
		if (detached) return { runId: only.runId, status: only.status }
		return only.summary ?? ''
	}

	/**
	 * Whether the turn can end before its sub-agents do: a member is in the chat, or on a call, to get the
	 * result when it arrives. The API, a schedule, a webhook and a sub-agent need the answer inside the turn.
	 */
	#canRunInBackground() {
		if (this.#readSubAgentIdentity()) return false
		const channel = this.activeTurn?.channel
		if (channel === API_CHANNEL || channel === API_EVENT_CHANNEL) return false
		const metadata = this.messages.filter((m) => m.role === 'user').at(-1)?.metadata as
			{ source?: unknown; webhookId?: unknown } | undefined
		return metadata?.source !== 'schedule' && !metadata?.webhookId
	}

	/** Runs this instance may start for one request; null is no cap. */
	#spawnLimit(def: AgentDefinition): number | null {
		const scope = this.#readSubAgentIdentity()?.scope
		if (scope) return scope.spawnAllowance
		return def.subAgents.threadMaxSpawns || null
	}

	/** The MCP servers this instance has connected, which is all a copy of it may use. */
	#connectedMcpServers(def: AgentDefinition) {
		const connected = new Set(this.#mcpEntries().map((entry) => entry.serverId))
		return def.mcp.servers.map((s) => s.name).filter((name) => connected.has(name))
	}

	/**
	 * Who this agent may hand work to. `self` is a copy of the agent, and `workers` are the declared
	 * agents and inline workers, keyed by the name the model uses. The target id, parent id, user id, org
	 * id and depth are bound from the loaded definition and identity, never taken from the model.
	 */
	#delegates(def: AgentDefinition, loaded: Loaded) {
		type Wrap = (task: string) => SubAgentInput
		const identity = this.#identity()
		const depth = (identity.scope?.depth ?? 0) + 1
		const maxDepth = identity.scope?.maxDepth ?? def.subAgents.ephemeral.maxDepth
		const workers = new Map<
			string,
			{ name: string; description: string; wrap: Wrap; maxConcurrent?: number }
		>()
		if (depth > maxDepth) return { self: undefined, workers }
		const add = (slug: string, worker: NonNullable<ReturnType<typeof workers.get>>) => {
			let key = slug
			for (let n = 2; workers.has(key); n++) key = `${slug}_${n}`
			workers.set(key, worker)
		}
		const bound = {
			__hareSubAgent: true as const,
			// Always the agent in the member's thread, so its caps cover every level.
			parentAgentId: identity.parentAgentId ?? loaded.row.agentId,
			userId: identity.userId,
			orgId: loaded.row.organizationId,
		}
		const scope = { depth, maxDepth, spawnAllowance: 0 }
		for (const { summary } of this.#usableSubAgents(loaded)) {
			add(subAgentSlug(summary.name, summary.agentId), {
				name: summary.name,
				description: summary.description ?? '',
				wrap: (task) => ({ ...bound, task, scope, subAgentId: summary.agentId }),
			})
		}
		for (const worker of def.subAgents.workers) {
			const inlineWorker: InlineWorkerConfig = {
				name: worker.name,
				instructions:
					worker.instructions ??
					`You are worker "${worker.name}". Complete the delegated task concisely and report the result.`,
				...(worker.modelId && { modelId: worker.modelId }),
				toolsAllowlist: [...worker.toolsAllowlist],
			}
			add(subAgentSlug(worker.name, 'worker'), {
				name: worker.name,
				description: worker.description,
				...(worker.maxConcurrent !== undefined && { maxConcurrent: worker.maxConcurrent }),
				wrap: (task) => ({
					...bound,
					task,
					scope,
					subAgentId: loaded.row.agentId,
					inlineWorker,
				}),
			})
		}
		if (!def.subAgents.ephemeral.enabled) return { self: undefined, workers }
		const self: Wrap = (task) => ({
			...bound,
			task,
			subAgentId: loaded.row.agentId,
			scope: { ...scope, ephemeral: { mcpServers: this.#connectedMcpServers(def) } },
		})
		return { self, workers }
	}

	/** `delegate`, and `stop_task` where runs can outlive the turn, when there is anyone to delegate to. */
	#subAgentTools(def: AgentDefinition): ToolSet {
		const loaded = this.#loaded
		if (!loaded) return {}
		const { self, workers } = this.#delegates(def, loaded)
		const [first, ...rest] = workers.keys()
		if (!self && first === undefined) return {}
		const max = def.subAgents.maxConcurrent
		const roster = [...workers]
			.map(([key, w]) => {
				const line = `- ${key}: ${[w.name, w.description].filter(Boolean).join('. ')}`
				if (w.maxConcurrent === undefined) return line
				const limit = Math.min(max, w.maxConcurrent)
				return `${line} (at most ${limit} concurrent task${limit === 1 ? '' : 's'})`
			})
			.join('\n')
		const description = [
			self
				? 'Start subagents. Each is a fresh copy of you, with your tools and connections but none of this conversation, so its task must say everything it needs. Use it for independent or parallel work, or work whose intermediate steps you do not need to see.'
				: 'Hand tasks to a worker. Each task runs on its own, so give it everything it needs.',
			'In a chat the tasks run in the background: say what you started, and you will be given each result when it arrives.',
			roster &&
				(self
					? `Set worker only when one of these specialists fits better than a copy of you:\n${roster}`
					: `Workers:\n${roster}`),
		]
			.filter(Boolean)
			.join(' ')
		const tasks = z
			.array(z.string().min(1))
			.min(1)
			.max(max)
			.describe(`Up to ${max} independent tasks to run in parallel`)
		const inputSchema: z.ZodType<{ worker?: string; tasks: string[] }> =
			first === undefined
				? z.object({ tasks })
				: z.object({
						worker: self ? z.enum([first, ...rest]).optional() : z.enum([first, ...rest]),
						tasks,
					})
		return {
			delegate: tool({
				description,
				inputSchema,
				execute: async (input, execOptions) => {
					const worker = input.worker === undefined ? undefined : workers.get(input.worker)
					const wrap = worker?.wrap ?? self
					if (!wrap) throw new Error('Name a worker to delegate to')
					const batch = input.tasks.length > 1
					const runBase = execOptions.toolCallId ?? crypto.randomUUID()
					const runIds = input.tasks.map(
						(_, index) => `agent-tool:${runBase}${batch ? `:${index}` : ''}`,
					)
					const workerMax = worker?.maxConcurrent
					const workerKey = worker && workerMax !== undefined ? input.worker : undefined
					if (worker && workerKey && workerMax !== undefined) {
						const concurrency = Math.min(max, workerMax)
						if (this.#liveWorkerRuns(workerKey) + input.tasks.length > concurrency)
							throw new Error(
								`Worker "${worker.name}" can run at most ${concurrency} concurrent task${concurrency === 1 ? '' : 's'}.`,
							)
						const pending = this.#pendingWorkerRuns.get(workerKey) ?? new Set<string>()
						for (const runId of runIds) pending.add(runId)
						this.#pendingWorkerRuns.set(workerKey, pending)
					}
					try {
						return await this.#delegate({
							def,
							tasks: input.tasks.map((task, index) => ({
								input: wrap(task),
								name: worker
									? batch
										? `${worker.name} #${index + 1}`
										: worker.name
									: taskTitle(task),
							})),
							runIds,
							batch,
							detached: this.#canRunInBackground() ? subAgentDetachedConfig(def) : undefined,
							toolCallId: execOptions.toolCallId,
							signal: execOptions.abortSignal,
							workerKey,
						})
					} finally {
						if (workerKey) {
							const pending = this.#pendingWorkerRuns.get(workerKey)
							if (pending) {
								for (const runId of runIds) pending.delete(runId)
								if (pending.size === 0) this.#pendingWorkerRuns.delete(workerKey)
							}
						}
					}
				},
			}),
			...(!this.#readSubAgentIdentity() && {
				stop_task: tool({
					description: 'Stop a background task that is still running, by its runId.',
					inputSchema: z.object({ runId: z.string().min(1) }),
					execute: async ({ runId }) => {
						await this.cancelTask(runId)
						return { runId, status: 'stopped' }
					},
				}),
			}),
		}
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
			...(s.payload.cron && {
				type: 'cron' as const,
				cron: s.payload.cron,
				timezone: s.payload.timezone ?? 'UTC',
			}),
			// Set before reminders followed the agent timezone.
			...(s.type === 'cron' && { cron: s.cron, timezone: 'UTC' }),
		})
		const reminders = () =>
			this.getSchedules<ReminderPayload>().filter((s) => s.callback === REMINDER_CALLBACK)
		return {
			schedule_reminder: tool({
				description:
					'Set a reminder or a recurring check-in. When it comes due it wakes you as a new turn carrying its description. ' +
					'Use `delayed` for a relative time (in 20 minutes), `scheduled` for a date and time (ISO 8601 with an offset; list_reminders gives the current time and agent timezone), or `cron` for a recurring one (five fields, read in the agent timezone, so it keeps the same local time across daylight-saving changes; do not convert it to UTC).',
				inputSchema: scheduleSchema,
				execute: async ({ description, when }) => {
					checkReminderLimit({ existingCount: reminders().length, when })
					let at: Date | string | number
					if (when.type === 'scheduled') at = new Date(when.date)
					else if (when.type === 'delayed') at = when.delayInSeconds
					else if (when.type === 'cron') {
						const cron = when.cron.trim()
						return view(
							await this.schedule<ReminderPayload>(
								nextCronOccurrence({ cron, timeZone: def.timezone }),
								REMINDER_CALLBACK,
								{ description, cron, timezone: def.timezone, series: crypto.randomUUID() },
							),
						)
					} else throw new Error('Say when the reminder should come due')
					return view(await this.schedule<ReminderPayload>(at, REMINDER_CALLBACK, { description }))
				},
			}),
			list_reminders: tool({
				description:
					'List the reminders and recurring check-ins you have set, with the current time and timezone. A recurring one shows the timezone its cron is read in.',
				inputSchema: z.object({}),
				execute: async () => ({
					now: new Date().toISOString(),
					timezone: def.timezone,
					reminders: reminders().map(view),
				}),
			}),
			cancel_reminder: tool({
				description:
					'Cancel a reminder or recurring check-in by its id, from list_reminders. A recurring one gets a new id after each occurrence, so list first.',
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
		// A deleted agent's cron series ends here, or an isolated run instance (never destroyed, see
		// delete-agent.ts) would fire refused turns forever. Every other load failure, a pause
		// included, still re-arms below.
		let def: AgentDefinition | null
		try {
			def = (await this.#load()).def
		} catch (error) {
			if (error instanceof AgentUnavailableError && error.status === 'NOT_FOUND') return
			def = null
		}
		// Armed before anything can return or throw, so the series outlives a turn that fails or a setting that
		// is off. The SDK keeps the row that fired until the callback returns and drops it then, and matches an
		// idempotent request on the payload, not the time: `armedFrom` makes the next occurrence a row of its
		// own, and a retried callback still arms it once.
		if (payload.cron) {
			try {
				const timezone = def?.timezone ?? payload.timezone ?? DEFAULTS.timezone
				const after = new Date(Math.max(Date.now(), schedule.time * 1000))
				await this.schedule<ReminderPayload>(
					nextCronOccurrence({ cron: payload.cron, timeZone: timezone, after }),
					REMINDER_CALLBACK,
					{ ...payload, timezone, armedFrom: schedule.time },
					{ idempotent: true },
				)
			} catch (error) {
				console.error(`Reminder ${schedule.id} could not be armed again`, describeError(error))
			}
		}
		// Turned off: nothing runs, and a recurring reminder resumes if the setting is turned back on. An agent
		// that cannot load is refused, with its reason, in beforeTurn.
		if (def?.tools.reminders === false) return
		// The turn is gated and charged in beforeTurn and onStepEnd like any other.
		const message = {
			id: crypto.randomUUID(),
			role: 'user' as const,
			parts: [
				{
					type: 'text' as const,
					text: reminderPrompt({
						description: payload.description,
						recurring:
							Boolean(payload.cron) || schedule.type === 'cron' || schedule.type === 'interval',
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
			console.warn(`Reminder ${schedule.id} not run`, describeError(error))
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
			this.#pendingEvents.hold({
				webhookId: event.webhookId,
				prompt,
				metadata,
				receivedAt,
			})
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

	async #flushPendingEvents() {
		await this.#pendingEvents.flush({
			hasActiveCall: () => this.#calls.size > 0,
			submit: (event) => this.#submitEventTurn(event),
			isUnavailable: (error) => error instanceof AgentUnavailableError,
		})
	}

	#ensureSchedulesTable() {
		this.#schedules.ensureTable()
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

	/**
	 * Re-arms the schedules when the agent wakes. It runs in onStart, where a throw drops the frame or
	 * alarm that woke the agent, so it never throws and reads nothing from D1.
	 */
	async #reconcileSchedulesOnStart() {
		await this.#schedules.reconcileOnStart(DEFAULTS.timezone)
	}

	@callable()
	async listScheduledTasks() {
		await this.#load()
		return this.#schedules.list()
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
		const role = await this.#scheduleRole(loaded)
		return this.#schedules.create(input, loaded.def, role)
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
		const role = await this.#scheduleRole(loaded)
		return this.#schedules.update(input, loaded.def, role)
	}

	@callable()
	async deleteScheduledTask(input: { id: string }) {
		const loaded = await this.#load()
		const role = await this.#scheduleRole(loaded)
		return this.#schedules.delete(input, loaded.def.timezone, role)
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
		for (const [label, error] of this.#unreadBlocks)
			console.warn(
				`Main thread block ${label} could not be read`,
				{ requestId: turn },
				describeError(error),
			)
		this.#unreadBlocks.clear()
		const origin = turnOriginFor({
			trigger: ctx.trigger,
			channel: this.activeTurn?.channel,
			voiceChannel: VOICE_CHANNEL,
		})
		if (turn) this.#toolCalls.begin(turn, ctx.continuation)
		const loaded = await this.#load()
		const { def, row } = loaded
		this.#turnMaxSteps = def.loop.maxSteps
		const db = createDb(this.env.DB)
		const now = Date.now()
		const modelIds =
			def.model.fallbackId === def.model.id ? [def.model.id] : [def.model.id, def.model.fallbackId]
		const isVoiceChannel = this.activeTurn?.channel === VOICE_CHANNEL
		const primaryNeedsByokLookup = !isVoiceChannel && byokProviderOf(def.model.id) !== null

		// Start read-only BYOK key resolution (once for both primary and fallback), billing metadata,
		// and active skill listing concurrently right after #load().
		const byokPromise = this.#resolveByokResults(row.organizationId, modelIds)
		const billingPromise = this.#billingFor(loaded, [def.model.id, def.model.fallbackId])
		const skillsPromise = listAgentSkills(db, {
			agentId: row.agentId,
			status: 'active',
			now,
		})
		// Guard speculative promises against unhandled rejection if the spend gate refuses early.
		void byokPromise.catch(() => undefined)
		void billingPromise.catch(() => undefined)
		void skillsPromise.catch(() => undefined)

		// A turn whose model runs on the org's own provider key or gateway is not billed, so it is not
		// gated on the balance or a spend cap either. A voice turn is the exception: hare pays for its
		// speech. A stored key that cannot be used does not unlock the gate; it fails the turn below.
		let ownKey = false
		let decision: SpendGateDecision
		let byokResults: Awaited<typeof byokPromise>
		if (primaryNeedsByokLookup) {
			byokResults = await byokPromise
			const primaryEntry = byokResults.get(def.model.id)
			ownKey = Boolean(primaryEntry?.ok && primaryEntry.leg.kind === 'byok')
			decision = await this.#gate(loaded, origin, { unbilled: ownKey })
		} else {
			decision = await this.#gate(loaded, origin, { unbilled: false })
			if (decision.action === 'refuse') throw new SpendRefusedError(decision.refusal)
			byokResults = await byokPromise
		}
		if (decision.action === 'refuse') throw new SpendRefusedError(decision.refusal)
		const turnModelId = decision.downgraded ? def.model.fallbackId : def.model.id
		const checkFallback = !decision.downgraded && def.model.fallbackId !== turnModelId
		const checkedModels = checkFallback ? [turnModelId, def.model.fallbackId] : [turnModelId]
		// Resolve BYOK legs fail-closed before any model call: a missing, revoked, or invalid
		// key throws here, so the turn never falls through to Unified Billing credits.
		const byokLegs = new Map<string, ByokLeg>()
		for (const id of checkedModels) {
			const entry = byokResults.get(id)
			if (entry && !entry.ok) throw entry.error
			if (entry?.ok) byokLegs.set(id, entry.leg)
		}
		const { markupBps: bps, prices } = await billingPromise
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
			this.#turns.recordStart({
				requestId: turn,
				versionId: row.versionId,
				model: turnModelId,
				origin,
			})
			const run = {
				id: this.#runId(turn),
				orgId: row.organizationId,
				agentId: row.agentId,
				trigger: this.#runTrigger(ctx.trigger),
				model: turnModelId,
				at: new Date(),
			}
			this.#logRun(turn, (db) => startAgentRun(db, run))
		}
		const sub = this.#readSubAgentIdentity()
		const proxyOwner = sub
			? {
					agentId: sub.subAgentId,
					userId: sub.userId,
					orgId: sub.orgId,
					label: `Sub-agent ${sub.subAgentId}`,
				}
			: this.#proxiesMcp()
				? {
						agentId: row.agentId,
						userId: this.#identity().userId,
						orgId: row.organizationId,
						label: `Isolated run ${row.agentId}`,
					}
				: null
		const { skills: activeSkills, staleSlugs } = await skillsPromise
		if (staleSlugs.length > 0) {
			this.ctx.waitUntil(
				archiveStaleAgentSkills(db, now, { agentId: row.agentId }).catch((error: unknown) =>
					console.error(
						'Archiving stale agent skills failed',
						{ requestId: turn },
						describeError(error),
					),
				),
			)
		}
		const [config, { invokedSkill, attachments }] = await Promise.all([
			(proxyOwner
				? this.#loadProxiedMcp(proxyOwner, def)
				: this.#readyMcp(def, row.organizationId)
			).then(() => super.beforeTurn(ctx)),
			applyInvokedSkillToTurnMessages({
				db,
				agentId: row.agentId,
				messages: ctx.messages,
				activeSkills,
				now,
			}).then(async (invoked) => ({
				invokedSkill: invoked,
				attachments: await resolveModelMessageAttachments({
					messages: invoked?.messages ?? ctx.messages,
					orgId: row.organizationId,
					agentId: row.agentId,
					workspaceEnabled: def.tools.workspace,
					readFile: (fileId) =>
						this.#readAttachmentForTurn({
							orgId: row.organizationId,
							agentId: row.agentId,
							fileId,
						}),
				}),
			})),
		])
		const tools = this.#turnTools(ctx, def, config?.activeTools, origin)
		const skillsPrompt = formatSkillsPromptSection(activeSkills)
		const turnInstructions = skillsPrompt
			? `${tools.instructions ?? ctx.system}\n\n${skillsPrompt}`
			: tools.instructions
		// A facet's servers are its member instance's, and their failures are reported there.
		const mcpNote = sub
			? null
			: mcpUnavailableNote(proxyOwner ? this.#proxiedMcpStatus : this.#mcpStatus(def))
		const instructions = mcpNote
			? `${turnInstructions ?? ctx.system}\n\n${mcpNote}`
			: turnInstructions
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
		const overrideMessages = attachments.changed ? attachments.messages : invokedSkill?.messages
		return {
			...config,
			...tools,
			...(instructions !== undefined && { instructions }),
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
		await this.#reportSubAgentProgress(`Step ${ctx.stepNumber + 1}`)
		const maxSteps = this.#turnMaxSteps ?? this.maxSteps
		const budget = this.#currentBudget()
		const atStepLimit = maxSteps > 0 && ctx.stepNumber >= maxSteps - 1
		const budgetExhausted = budget ? budget.isExhausted() : false
		if (atStepLimit || budgetExhausted) {
			console.warn('Turn forced to its final step', {
				requestId: this.activeTurn?.requestId,
				reason: budgetExhausted ? 'subrequest budget' : 'step limit',
				step: ctx.stepNumber + 1,
				maxSteps,
			})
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
		// Always fits: the budget is not exhausted, so at least one subrequest is left.
		budget?.tryConsume({ cost: 1, kind: 'llm', label: `step-${ctx.stepNumber}` })
	}

	/** Records the model that answered (the fallback when the chat model failed first) and charges the step. */
	override async onStepEnd(ctx: StepContext) {
		await super.onStepEnd(ctx)
		const turn =
			(ctx as StepContext & { requestId?: string }).requestId ?? this.activeTurn?.requestId
		// A call to no tool, or with input its schema refuses, never runs: `afterToolCall` does not see it.
		for (const part of ctx.content ?? []) {
			if (part.type !== 'tool-call' || !part.invalid) continue
			// Only refused input proves that the tool exists; otherwise the model made the name up.
			const tool = InvalidToolInputError.isInstance(part.error) ? part.toolName : undefined
			this.#logToolFailure({ turn, tool, failure: part.error })
		}
		const answeredBy = answeringModel(ctx.providerMetadata)
		const gatewayLogId = gatewayLogIdOf(ctx.providerMetadata)
		if (turn && answeredBy) {
			this.#turns.recordAnsweredBy(turn, answeredBy)
		}
		const usage = usageOf(ctx.usage)
		if (turn) this.#updateRun(turn, { inputTokens: usage.input, outputTokens: usage.output })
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
					cost: price && !byok ? tokenCost(usage, price) : exactCost([]),
					billing,
					turn,
					step,
					model,
					// What the provider reported for this call, on the org's own key too, where no cost says it.
					qty: tokenQty(usage),
					fallback: model !== loaded.def.model.id,
					...(gatewayLogId && { gatewayLogId }),
					...(byok && { credential: 'byok' as const }),
				})
				await charged
				this.#chargedSteps.add(`${turn}:${step}`)
			} else {
				console.error(`No catalog price for ${model}; step not charged`, { requestId: turn })
			}
		}
	}

	override onChatError(error: unknown) {
		return formatModelChatError(error)
	}

	/** Writes the call down before it runs; answers for it when an interrupted turn already made it. */
	override async beforeToolCall(ctx: ToolCallContext): Promise<ToolCallDecision | void> {
		// `call_tool` runs a tool found by search: the call is that tool's, however it was reached.
		const found = ctx.input as { name?: unknown; input?: unknown } | undefined
		const viaSearch = ctx.toolName === 'call_tool' && typeof found?.name === 'string'
		const tool = viaSearch ? (found.name as string) : ctx.toolName
		const mcp = this.#mcpEntries().find((entry) => mcpToolKey(entry) === tool)
		if (READ_ONLY_TOOL_NAMES.has(tool) || mcp?.annotations?.readOnlyHint === true) return
		const input = viaSearch ? found.input : ctx.input
		try {
			const answer = this.#toolCalls.start({
				toolCallId: ctx.toolCallId,
				tool,
				// `_async` only says how to run it: the same call in the background is still the same call.
				input:
					input && typeof input === 'object' && '_async' in input
						? { ...input, _async: undefined }
						: input,
			})
			if (answer) return { action: 'substitute', output: answer.output }
		} catch (error) {
			// Unrecorded, a recovered turn could run it twice, so it does not run at all.
			console.error(
				'Recording a tool call failed',
				{ requestId: ctx.requestId },
				describeError(error),
			)
			return {
				action: 'block',
				reason: NOT_RECORDED,
			}
		}
	}

	override async onChatRecovery(ctx: ChatRecoveryContext) {
		this.#toolCalls.interrupted(ctx.requestId)
		return super.onChatRecovery(ctx)
	}

	/**
	 * Counts the call for the org's activity; an MCP tool is counted under its server and own name. A tool that
	 * answers an error as its result (an MCP `isError`, a code run that failed) is a failure like one that threw.
	 */
	override async afterToolCall(ctx: ToolCallResultContext) {
		const turn = ctx.requestId ?? this.activeTurn?.requestId
		const result = ctx.toolOutput as { type: string; output?: unknown; error?: unknown }
		this.#toolCalls.finish(
			ctx.toolCallId,
			result.type === 'tool-error' ? { isError: true, error: String(result.error) } : result.output,
		)
		// `call_tool` runs a tool found by search: count the tool it ran.
		const target = (ctx.input as { name?: unknown } | undefined)?.name
		const name =
			ctx.toolName === 'call_tool' && typeof target === 'string' && target in this.#reachable
				? target
				: ctx.toolName
		const failed =
			ctx.toolOutput.type === 'tool-error' ||
			isToolErrorResult((ctx.toolOutput as { output?: unknown }).output)
		if (failed) {
			this.#logToolFailure({ turn, tool: name, failure: result.error ?? result.output })
		}
		// Counted before the base hook so a slow one cannot leave the call out of the step's flush.
		const tool = turn ? this.#countToolCall({ turn, name, failed }) : name
		await super.afterToolCall(ctx)
		if (turn) await this.#reportSubAgentProgress(`Used ${tool}`)
	}

	/** Logs a failed call under its turn; `tool` is undefined when the name called is no tool of this turn's. */
	#logToolFailure(call: { turn: string | undefined; tool: string | undefined; failure: unknown }) {
		console.error('Tool call failed', {
			requestId: call.turn,
			...(call.tool !== undefined && { tool: call.tool }),
			...describeToolFailure(call.tool, call.failure),
		})
	}

	/** Adds one call to the turn's tool counts and returns the tool's own name (an MCP tool's, without its server). */
	#countToolCall(options: { turn: string; name: string; failed: boolean }) {
		const { turn, name, failed } = options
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
		if (failed) count.failures += 1
		return tool
	}

	/**
	 * A run with no reported progress for `subAgents.noProgressBudgetMs` is stopped, and the SDK counts
	 * only this as progress.
	 */
	async #reportSubAgentProgress(message: string) {
		if (this.#readSubAgentIdentity()) await this.reportProgress({ message })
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
		this.#logRun(turn, (db) =>
			updateAgentRun(db, { id: this.#runId(turn), at, ...update, ...(tools && { tools }) }),
		)
	}

	/** Mirrors a run to D1 in order and off the turn's path: a failure is logged and never fails the turn. */
	#logRun(turn: string, write: (db: ReturnType<typeof createDb>) => Promise<void>) {
		this.#runLog = this.#runLog
			.then(async () => write(createDb(this.env.DB)))
			.catch((error: unknown) =>
				console.error('Could not record agent run', { requestId: turn }, describeError(error)),
			)
		this.ctx.waitUntil(this.#runLog)
	}

	override async onChatResponse(result: ChatResponseResult) {
		let hookFailed = false
		const reportHookFailure = (error: unknown) => {
			hookFailed = true
			this.#reportPostTurnFailure('hook', error, result.requestId)
		}
		try {
			await super.onChatResponse(result)
		} catch (error) {
			reportHookFailure(error)
		}
		try {
			this.#updateRun(result.requestId, { status: result.status })
		} catch (error) {
			reportHookFailure(error)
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
			this.#turns.recordEnd({
				requestId: result.requestId,
				status: result.status,
				structuredJson,
			})
		} catch (error) {
			reportHookFailure(error)
		}
		if (!hookFailed) this.#postTurnErrors.resolve('hook')
		// A background task's reply is not the answer to anything said, so a call hears it only from here.
		const asked = this.messages.filter((m) => m.role === 'user').at(-1)?.metadata as
			{ source?: unknown } | undefined
		if (result.status === 'completed' && asked?.source === TASK_MESSAGE_SOURCE) {
			const text = result.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ')
			for (const connectionId of this.#calls.keys()) this.#announce(connectionId, text)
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
			this.#notifyPush(
				() => ({
					title: this.#loaded?.def.name || 'Hare',
					previewText: result.message.parts
						.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
						.map((part) => part.text)
						.join(' '),
					url: `/chat/${encodeURIComponent(this.#identity().agentId)}`,
				}),
				result.requestId,
			)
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
	#notifyPush(notification: () => PushNotification, requestId?: string) {
		const vapid = this.vapidConfig()
		if (!vapid.privateKey || !vapid.publicKey || !vapid.subject) return
		this.#runPostTurnTask(
			'push',
			() => this.#deliverPush(notification(), vapid, requestId),
			requestId,
		)
	}

	/** Bounded per request; reports the failures that the push helper itself only logs as warnings. */
	async #deliverPush(
		notification: PushNotification,
		vapid: { publicKey?: string; privateKey?: string; subject?: string },
		requestId: string | undefined,
	) {
		const hareHosts = [this.env.HARE_WEB_ORIGIN, this.env.HARE_AGENTS_ORIGIN].filter(
			(v): v is string => Boolean(v?.trim()),
		)
		let failed = false
		await deliverBoundedPush({
			db: this.env.DB,
			userId: this.#identity().userId,
			notification,
			vapid,
			hareHosts,
			pushFetch: (input, init) => this.pushFetch(input, init),
			onFailure: (failure) => {
				failed = true
				this.#reportPostTurnFailure('push', failure, requestId)
			},
		})
		if (!failed) this.#postTurnErrors.resolve('push')
	}

	/** Runs post-turn work on waitUntil so it never delays the reply or a following turn. */
	#runPostTurnTask(kind: PostTurnErrorKind, task: () => Promise<void>, requestId?: string) {
		const run = (async () => {
			try {
				await task()
			} catch (error) {
				this.#reportPostTurnFailure(kind, error, requestId)
			}
		})()
		try {
			this.ctx.waitUntil(run)
		} catch (error) {
			this.#reportPostTurnFailure('hook', error, requestId)
		}
	}

	/** Logs and records a post-turn failure and tells connected clients, never throwing into the turn path. */
	#reportPostTurnFailure(kind: PostTurnErrorKind, error: unknown, requestId?: string) {
		this.#postTurnErrors.report(kind, error, requestId)
	}

	/** Recent post-turn failures, newest first, so compaction/push errors are visible even with no client. */
	@callable()
	getPostTurnErrors(limit = 20) {
		return this.#postTurnErrors.list(limit)
	}

	/** Clears the member's background-failure notice: one kind, or all of them, up to what they saw. */
	@callable()
	dismissPostTurnErrors(upTo: number, kind?: PostTurnErrorKind) {
		this.#postTurnErrors.dismiss(upTo, kind)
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
		const seq = this.#turns.nextChargeSeq(turn)
		// No turn row (a turn that never reached beforeTurn): a random ref still keeps the charge unique.
		return seq === undefined
			? `${turn}:call:${crypto.randomUUID()}:${meter}`
			: `${turn}:seq:${seq}:${meter}`
	}

	/** Closes turns left without an end by an eviction or deploy; they are no longer running. */
	#sweepIncompleteTurns() {
		for (const requestId of this.#turns.sweepIncomplete()) {
			this.#updateRun(requestId, { status: 'interrupted' })
		}
	}

	/**
	 * Recent turns, newest first: the model asked, the model that answered, whether it was the fallback, and
	 * what the turn was charged in micro-USD (markup included).
	 */
	@callable()
	getTurns(limit = 20) {
		return this.#turns.list(limit)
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
		const lookup = this.#runKeys.lookupOrReserve(key, fingerprint)
		if (lookup.kind === 'conflict') {
			return {
				ok: false,
				kind: 'unavailable',
				status: 'CONFLICT',
				message: 'This idempotency key was already used with a different prompt.',
			}
		}
		if (lookup.kind === 'cached') return lookup.outcome
		if (lookup.kind === 'running') return lookup.promise
		return this.#runKeys.track(key, this.#runKeyed({ input: turnInput, key, channel }))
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
				this.#runKeys.saveResult(key, outcome)
			} else {
				await this.deleteSubmission(submissionId)
				this.#runKeys.release(key)
			}
		}
	}

	#isIsolatedRun() {
		return this.name.includes('.api:')
	}

	/** Everything this instance has spent. In an isolated run's instance that is the run, failed attempts included. */
	#totalCost() {
		return this.#turns.totalCost()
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
			this.#turns.setStructuredOutput(waitResult.requestId, outputJson)
		}
		const turnRow = this.#turns.getOutcomeRow(waitResult.requestId)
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
		/** Whether the turn has a tool of that name; `call_tool` takes any the model writes. */
		known: boolean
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

		// The turn's own hook saw only that the call started. One that was cancelled did not fail.
		const logFailure = (failure: unknown) => {
			if (controller.signal.reason === 'cancelled') return
			this.#logToolFailure({
				turn: options.turnId ?? undefined,
				tool: options.known ? options.toolName : undefined,
				failure,
			})
		}
		const task = (async () => {
			try {
				const output = await options.run(controller.signal)
				if (isToolErrorResult(output)) logFailure(output)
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
				logFailure(err)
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
				console.error('Delivering fenced async tool completion failed', describeError(err)),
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
			console.error('Reconciling async tools on start failed', describeError(error))
		}
	}

	// Chat file attachments stored in this DO's SQLite workspace (`/workspace/uploads/...`).
	// None is callable from a client socket: all access is authorized by `hare-web` + `HareAgents` RPC.

	async #readAttachmentForTurn(options: {
		orgId: string
		agentId: string
		fileId: string
	}): Promise<ResolvedStoredAttachment | null> {
		return this.#attachments.readForTurn(options)
	}

	async storeAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		filename: string
		mediaType: string
		bytes: Uint8Array
	}): Promise<{ ok: true; file: StoredAttachmentMeta } | { ok: false; message: string }> {
		return this.#attachments.store(input)
	}

	async readAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{ meta: StoredAttachmentMeta; bytes: Uint8Array } | null> {
		return this.#attachments.read(input)
	}

	async listAttachments(input: {
		orgId: string
		agentId: string
		userId: string
	}): Promise<StoredAttachmentMeta[]> {
		return this.#attachments.list(input)
	}

	async deleteAttachment(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{ deleted: boolean; id: string }> {
		return this.#attachments.delete(input)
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

	/** Before this instance is destroyed, and its MCP tokens with it. */
	async revokeMcpAccess() {
		await revokeMcpGrants(this.ctx.storage, this.name, this.mcp.listServers())
	}

	/** Before this instance is destroyed: see `MemberWorkflowRuns.endAll`. */
	async endWorkflowRuns() {
		return this.#workflowRuns.endAll()
	}

	async decideWorkflowApproval(input: Parameters<MemberWorkflowRuns['decide']>[0]) {
		return this.#workflowRuns.decide(input)
	}

	async beginWorkflowStep(input: Parameters<MemberWorkflowRuns['begin']>[0]) {
		const key = stepTurnKey(input.runId, input.stepId)
		this.#stepFence.enter(key)
		try {
			return this.#workflowRuns.begin(input)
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
		console.error(`Workflow run ${workflowId} failed`, describeError(error))
		await this.#workflowRuns.onWorkflowError(workflowId)
	}

	/** The models offered, each with the effort actually sent, and the active definition as it runs (L1). */
	@callable()
	async getSettings(): Promise<z.input<typeof hareSettingsResponse>> {
		const db = createDb(this.env.DB)
		const [loaded, rows, fetchedAt] = await Promise.all([
			this.#load().catch(() => undefined),
			offeredModels(db, 'chat'),
			catalogFetchedAt(db),
		])
		const chosen = loaded?.def.model.reasoningEffort ?? PROVIDER_DEFAULT
		const usd = (micro: number | undefined) => (micro ?? 0) / 1_000_000
		const version = this.env.CF_VERSION_METADATA
		// Which legs run on the org's own key decides whether the fallback applies; a key that cannot be
		// read leaves the legs as last resolved.
		if (loaded) {
			await this.#resolveByokResults(loaded.row.organizationId, [
				loaded.def.model.id,
				loaded.def.model.fallbackId,
			]).catch(() => undefined)
		}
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
				fallbackApplies:
					loaded.def.model.fallbackId !== loaded.def.model.id &&
					byokFallbackApplies({
						primary: this.#cachedByok(loaded.def.model.id),
						fallback: this.#cachedByok(loaded.def.model.fallbackId),
					}),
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
		this.ctx.storage.kv.delete(`${MCP_DISCONNECTED_PREFIX}${name}`)
		await this.#reconcileMcp(def, row.organizationId)
		await this.#renewExpiredSignIns(def)
		const status = this.#mcpStatus(def).find((s) => s.name === name)
		if (!status) throw new Error(`No MCP server named ${name}`)
		if (status.state === 'rejected' || status.authUrl) return status
		if (this.getMcpServers().servers[name]) {
			await this.reconnectMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} did not reconnect`, describeError(error)),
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
		this.ctx.storage.kv.put(`${MCP_DISCONNECTED_PREFIX}${name}`, true)
		await Promise.all(
			this.#asyncTools
				.listRunningByServer(name)
				.map((row) => this.#cancelAsyncToolRun(row.handleId)),
		)
		// A sync already under way may still be adding this server; remove it after that one.
		await this.#mcpSync
		if (this.getMcpServers().servers[name]) {
			await this.removeMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} did not disconnect`, describeError(error)),
			)
		}
		return {
			name: entry.name,
			url: entry.url,
			state: 'disconnected',
			authUrl: null,
			error: null,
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
		await Promise.all(
			this.#asyncTools
				.listRunningByServer(name)
				.map((asyncRow) => this.#cancelAsyncToolRun(asyncRow.handleId)),
		)
		if (this.getMcpServers().servers[name]) {
			await this.removeMcpServer(name).catch((error: unknown) =>
				console.error(`MCP server ${name} sign-out failed`, describeError(error)),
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
					console.error(
						`Sub-agent ${summary.agentId} MCP status is unavailable`,
						describeError(error),
					)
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
