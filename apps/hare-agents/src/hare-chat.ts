// The hosted chat agent (plan §5). Hook bodies follow Tern `src/agent/tern.ts`; every setting comes from the
// agent's active definition version in D1, read each turn, so a saved version applies from the next turn.
import {
	type ChatResponseResult,
	defaultContextOverflowClassifier,
	type StepContext,
	Think,
	type ThinkSession,
	type TurnConfig,
	type TurnContext,
} from '@cloudflare/think'
import {
	type AgentTurnRow,
	catalogEfforts,
	catalogFetchedAt,
	createDb,
	loadAgentTurn,
	offeredModels,
} from '@hare/data'
import {
	type AgentDefinition,
	AgentDefinitionV1,
	type EffortSetting,
	effectiveEffort,
	type hareSettingsResponse,
	PROVIDER_DEFAULT,
	parseDefinition,
} from '@hare/definition'
import {
	answeringModel,
	compactionDue,
	type HistoryPageRequest,
	messageTimes,
	pageRawHistory,
	type ReasoningEffort,
	searchThread,
	sqlHistoryStore,
} from '@hare/kit'
import { callable } from 'agents'
import type { ContextConfig } from 'agents/context'
import { createAI, type FallbackLeg, type ModelOptions } from 'agents/models/ai-sdk'
import { createCompactFunction } from 'agents/sessions'
import { generateText, type LanguageModel } from 'ai'
import type { z } from 'zod'

/** A turn the agent may not run: unknown agent, no saved version, or the agent or its org suspended. */
export class AgentUnavailableError extends Error {
	override name = 'AgentUnavailableError'
}

/** Schema defaults, for the moments before the agent's own definition has been read. */
const DEFAULTS = AgentDefinitionV1.parse({
	name: 'default',
	model: { id: '@cf/hare/unset' },
	instructions: '',
})

type GatewayMetadata = Record<string, string | number | boolean | null>

/** One model call's routing: the model, its fallback, the effort each is sent, and the gateway metadata. */
export interface ModelSpec {
	id: string
	fallbackId?: string
	efforts: Record<string, EffortSetting>
	requestTimeoutMs: number
	metadata: GatewayMetadata
	sessionAffinity?: string
}

interface Loaded {
	row: AgentTurnRow & { versionId: string; versionNumber: number }
	def: AgentDefinition
	/** The effort each of the definition's models is sent (L1, L2). */
	efforts: Record<string, EffortSetting>
}

export class HareChat extends Think<Env> {
	// A provider's context-window rejection compacts the thread and retries the turn.
	override classifyChatError = defaultContextOverflowClassifier
	// An interrupted turn (deploy, eviction) is retried within Think's default budget.
	override chatRecovery = true as const

	#loaded: Loaded | undefined
	#compactDue = false

	/** `{agentId}.{userId}`: the route guard only admits a token whose agent and user name this instance. */
	#identity() {
		const dot = this.name.lastIndexOf('.')
		if (dot <= 0) throw new AgentUnavailableError('Not a HareChat instance name')
		return { agentId: this.name.slice(0, dot), userId: this.name.slice(dot + 1) }
	}

	/** Reads the active version from D1; parses the definition only when the version changed. */
	async #load(): Promise<Loaded> {
		const db = createDb(this.env.DB)
		const row = await loadAgentTurn(db, this.#identity().agentId)
		if (!row) throw new AgentUnavailableError('This agent does not exist')
		if (row.status === 'suspended') throw new AgentUnavailableError('This agent is suspended')
		if (!row.versionId || row.versionNumber === null)
			throw new AgentUnavailableError('This agent has no saved version')
		const def =
			this.#loaded?.row.versionId === row.versionId
				? this.#loaded.def
				: parseDefinition(row.definition)
		const { id, fallbackId } = def.model
		const catalog = await catalogEfforts(db, [id, fallbackId])
		const effortOf = (model: string) =>
			effectiveEffort({ model: { id: model, reasoningEffort: def.model.reasoningEffort } }, catalog)
		this.#loaded = {
			row: { ...row, versionId: row.versionId, versionNumber: row.versionNumber },
			def,
			efforts: { [fallbackId]: effortOf(fallbackId), [id]: effortOf(id) },
		}
		this.#applyRuntimeSettings(def)
		return this.#loaded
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
		this.maxSteps = def.loop.maxSteps
		this.chatStreamStallTimeoutMs = def.loop.stallTimeoutMs
		this.contextOverflow = {
			reactive: true,
			...(def.session.overflowGuardTokens > 0 && {
				proactive: { maxInputTokens: def.session.overflowGuardTokens },
			}),
		}
		this.session?.compactAfter(def.session.compactAfterTokens)
	}

	/** Attached to every gateway log entry; the gateway is always the named one, never `default`. */
	#gatewayMetadata(turn: string | null): GatewayMetadata {
		const { agentId, userId } = this.#identity()
		return {
			org: this.#loaded?.row.organizationId ?? null,
			agent: agentId,
			user: userId,
			turn,
			env: this.env.HARE_ENV,
		}
	}

	#spec(model: string, turn: string | null, withFallback: boolean): ModelSpec {
		const def = this.#loaded?.def ?? DEFAULTS
		return {
			id: model,
			...(withFallback && { fallbackId: def.model.fallbackId }),
			efforts: this.#loaded?.efforts ?? {},
			requestTimeoutMs: def.model.requestTimeoutMs,
			metadata: this.#gatewayMetadata(turn),
			...(def.model.sessionAffinity && { sessionAffinity: this.sessionAffinity }),
		}
	}

	/**
	 * The language model for a spec, through the named AI Gateway. A provider that has not started answering
	 * within `requestTimeoutMs` fails the call, and a call that fails before any output is answered by the
	 * fallback model (L4). Each model is sent its own effective effort; `provider-default` sends none (L1, L2).
	 */
	protected languageModel(spec: ModelSpec): LanguageModel {
		const ai = createAI({
			binding: this.getAIBinding(),
			gateway: {
				id: this.env.AI_GATEWAY_ID,
				requestTimeoutMs: spec.requestTimeoutMs,
				metadata: spec.metadata,
			},
		})
		const model = (id: string, fallback?: FallbackLeg[]) => {
			const effort = spec.efforts[id] ?? PROVIDER_DEFAULT
			return ai(id as `@cf/${string}`, {
				...(fallback && { fallback }),
				...(spec.sessionAffinity && { sessionAffinity: spec.sessionAffinity }),
				// The option's type lists low, medium and high, but any level is sent as `reasoning_effort`.
				...(effort !== PROVIDER_DEFAULT && {
					reasoningEffort: (effort === 'none' ? null : effort) as ModelOptions['reasoningEffort'],
				}),
			})
		}
		const { id, fallbackId } = spec
		return model(id, fallbackId && fallbackId !== id ? [model(fallbackId)] : undefined)
	}

	override getModel(): LanguageModel {
		const def = this.#loaded?.def ?? DEFAULTS
		return this.languageModel(this.#spec(def.model.id, null, true))
	}

	override getGateway() {
		return { id: this.env.AI_GATEWAY_ID, metadata: this.#gatewayMetadata(null) }
	}

	override async configureContext(): Promise<ContextConfig[]> {
		const def = (await this.#peek()) ?? DEFAULTS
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
				...(!block.writable && { provider: { get: async () => block.initial } }),
			})
		}
		return blocks
	}

	override async configureSession(session: ThinkSession) {
		const def = (await this.#peek()) ?? DEFAULTS
		return session
			.onCompaction((...args) =>
				// Built per compaction, so a changed keep-recent size applies to the next one.
				createCompactFunction({
					summarize: async (prompt) => {
						const fallback = (this.#loaded?.def ?? DEFAULTS).model.fallbackId
						const { text } = await generateText({
							model: this.languageModel(this.#spec(fallback, null, false)),
							prompt,
						})
						return text
					},
					keepRecentTokens: (this.#loaded?.def ?? DEFAULTS).session.keepRecentTokens,
				})(...args),
			)
			.compactAfter(def.session.compactAfterTokens)
	}

	/** Loads the active definition (throwing when the agent may not run) and builds the turn's model. */
	protected async turnModel(turn: string | null) {
		const loaded = await this.#load()
		return { loaded, model: this.languageModel(this.#spec(loaded.def.model.id, turn, true)) }
	}

	/** Reloads the definition and refuses the turn when the agent may not run. Runs for every attempt. */
	override async beforeTurn(ctx: TurnContext): Promise<TurnConfig | void> {
		const turn = ctx.requestId ?? null
		const { loaded, model } = await this.turnModel(turn)
		const { def, row } = loaded
		if (turn) {
			this.#ensureTurnTable()
			this.sql`INSERT OR IGNORE INTO hare_turns (request_id, version_id, model, started_at)
				VALUES (${turn}, ${row.versionId}, ${def.model.id}, ${Date.now()})`
		}
		const config = await super.beforeTurn(ctx)
		return {
			...config,
			model,
			maxSteps: def.loop.maxSteps,
		}
	}

	/** Records the model that answered (the fallback when the chat model failed first) and marks compaction due. */
	override async onStepEnd(ctx: StepContext) {
		await super.onStepEnd(ctx)
		const turn =
			(ctx as StepContext & { requestId?: string }).requestId ?? this.activeTurn?.requestId
		const answeredBy = answeringModel(ctx.providerMetadata)
		if (turn && answeredBy) {
			this.#ensureTurnTable()
			this.sql`UPDATE hare_turns SET answered_by = ${answeredBy},
				fallback = CASE WHEN model = ${answeredBy} THEN 0 ELSE 1 END
				WHERE request_id = ${turn}`
		}
		if (this.#loaded && compactionDue(ctx.usage, this.#loaded.def.session)) this.#compactDue = true
	}

	override async onChatResponse(result: ChatResponseResult) {
		try {
			await super.onChatResponse(result)
			this.#ensureTurnTable()
			this.sql`UPDATE hare_turns SET status = ${result.status}, ended_at = ${Date.now()}
				WHERE request_id = ${result.requestId}`
		} finally {
			await this.#compactIfDue()
		}
	}

	/** Compacts once after a turn whose reported input crossed the trigger. */
	async #compactIfDue() {
		if (!this.#compactDue) return
		this.#compactDue = false
		try {
			await this.session.compact()
		} catch (error) {
			console.error('Compaction after an oversized turn failed', error)
		}
	}

	#ensureTurnTable() {
		this.sql`CREATE TABLE IF NOT EXISTS hare_turns (
			request_id TEXT PRIMARY KEY, version_id TEXT NOT NULL, model TEXT NOT NULL,
			answered_by TEXT, fallback INTEGER NOT NULL DEFAULT 0, status TEXT,
			started_at INTEGER NOT NULL, ended_at INTEGER)`
	}

	/** Recent turns, newest first: the model asked, the model that answered, and whether it was the fallback. */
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
		}>`SELECT request_id AS requestId, version_id AS versionId, model, answered_by AS answeredBy,
			fallback, status, started_at AS startedAt, ended_at AS endedAt
			FROM hare_turns ORDER BY started_at DESC LIMIT ${n}`.map((t) => ({
			...t,
			fallback: t.fallback === 1,
		}))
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
			},
		}
	}

	/** Stored messages newest first, including those a compaction summary covers. */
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
