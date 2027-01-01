// Agent settings and versions operations: read active definition, settings screen data, native
// settings-spec, and save a validated new immutable version.
import {
	catalogEfforts,
	type Db,
	type offeredModels,
	offeredModelsByKind,
	spendTimeZone,
} from '@hare/data'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import {
	type AgentDefinition,
	AgentDefinitionV1,
	apiV1AgentDefinition,
	apiV1SaveVersion,
	apiV1SettingsSpec,
	buildSettingsSpec,
	byokModelProblem,
	byokModels,
	byokProvidersOf,
	type CatalogModel,
	effectiveEffort,
	maskEndpointCredentials,
	mcpUrlProblem,
	otlpEndpointProblem,
	samplingProblem,
} from '@hare/definition'
import { type ModelSearch, supportsStructuredOutput, validateResponseSchema } from '@hare/kit'
import { REASONING_EFFORTS } from '@hare/kit/browser'
import { getTemplate, SETUP_STEPS } from '@hare/templates'
import { and, asc, eq, inArray, max, ne } from 'drizzle-orm'
import { z } from 'zod'
import { ensureCatalogFresh } from './agents'
import { byokProvidersForOrg, ByokModelOptionOutput } from './byok-models'
import { byokForOrg } from './live-byok-models'
import { defineOperation, type OperationDeps, OperationError, type OrgRole } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput, SaveAgentInput } from './schemas'

const VoiceModelOptionOutput = z.object({
	id: z.string(),
	label: z.string(),
	/** `{ [unit]: micro-USD }`, e.g. `{ "per 1k characters": 15000 }`. */
	price: z.record(z.string(), z.number()),
	speakers: z.array(z.string()),
})

const ChatModelOptionOutput = z.object({
	id: z.string(),
	label: z.string(),
	/** micro-USD per million tokens. */
	price: z.object({
		input: z.number(),
		output: z.number(),
		cachedInput: z.number().optional(),
		cacheWrite: z.number().optional(),
	}),
	contextWindow: z.number().nullable(),
	maxOutputTokens: z.number().nullable(),
	supportsVision: z.boolean(),
	supportsStructuredOutput: z.boolean(),
	supportsReasoning: z.boolean(),
	cacheWrite: z.number().nullable(),
	efforts: z.array(z.enum(REASONING_EFFORTS)),
	deprecationDate: z.string().nullable(),
})

export const AgentSettingsOutput = apiV1AgentDefinition.extend({
	options: z.object({
		chat: z.array(ChatModelOptionOutput),
		tts: z.array(VoiceModelOptionOutput),
		stt: z.array(VoiceModelOptionOutput),
		/** Models that run on the organization's own provider keys; any other id of a saved provider works too. */
		byok: z.object({
			chat: z.array(ByokModelOptionOutput),
			tts: z.array(ByokModelOptionOutput),
			stt: z.array(ByokModelOptionOutput),
			live: z.array(ByokModelOptionOutput),
		}),
	}),
	orgTimezone: z.string(),
	setup: z.array(z.enum(SETUP_STEPS)),
	/** The deployment's per-turn outbound subrequest budget; null when it could not be read. */
	subrequestBudget: z.object({ limit: z.number(), reserve: z.number() }).nullable(),
})
export type AgentSettings = z.infer<typeof AgentSettingsOutput>

function toCatalogModel(m: Awaited<ReturnType<typeof offeredModels>>[number]): CatalogModel {
	return {
		id: m.id,
		label: m.label,
		price: m.price as Record<string, number>,
		contextWindow: m.contextWindow,
		maxOutputTokens: m.maxOutputTokens ?? null,
		supportsVision: m.supportsVision ?? false,
		supportsStructuredOutput: m.supportsStructuredOutput ?? false,
		supportsReasoning: m.supportsReasoning ?? false,
		cacheWrite: m.cacheWrite ?? null,
		efforts: m.efforts ?? [],
		voices: m.voices ?? [],
		deprecationDate: m.deprecationDate,
	}
}

export async function getAgentInOrg(options: { db: Db; organizationId: string; agentId: string }) {
	const [row] = await options.db
		.select({
			id: agents.id,
			name: agents.name,
			templateId: agents.templateId,
			definition: agentVersions.definition,
		})
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!row) throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
	return row
}

/** The offered chat, TTS and STT models, with prices (micro-USD) and the efforts and speakers each takes. */
export async function catalogOptions(deps: Pick<OperationDeps, 'db' | 'ai' | 'background'>) {
	await ensureCatalogFresh(deps)
	const { chat, tts, stt } = await offeredModelsByKind(deps.db)
	const voiceModel = (m: (typeof tts)[number]) => ({
		id: m.id,
		label: m.label,
		price: m.price ?? {},
		speakers: m.voices ?? [],
	})
	return {
		chat: chat.map((m) => ({
			id: m.id,
			label: m.label,
			price: m.price as { input: number; output: number; cachedInput?: number },
			contextWindow: m.contextWindow,
			maxOutputTokens: m.maxOutputTokens ?? null,
			supportsVision: m.supportsVision ?? false,
			supportsStructuredOutput: m.supportsStructuredOutput ?? false,
			supportsReasoning: m.supportsReasoning ?? false,
			cacheWrite: m.cacheWrite ?? null,
			efforts: (m.efforts ?? []) as (typeof REASONING_EFFORTS)[number][],
			deprecationDate: m.deprecationDate,
		})),
		tts: tts.map(voiceModel),
		stt: stt.map(voiceModel),
	}
}

/** The effort each of the definition's models is sent, computed exactly as HareChat computes it (L1). */
export async function sentEfforts(ctx: { db: Db }, def: AgentDefinition) {
	const catalog = await catalogEfforts(ctx.db, [def.model.id, def.model.fallbackId])
	const of = (id: string) =>
		effectiveEffort({ model: { id, reasoningEffort: def.model.reasoningEffort } }, catalog)
	return { model: of(def.model.id), fallback: of(def.model.fallbackId) }
}

async function loadAgentDefinition(options: {
	db: Db
	organizationId: string
	agentId: string
	role: OrgRole
}) {
	const row = await getAgentInOrg(options)
	if (!row.definition) {
		throw new OperationError('NOT_FOUND', 'This agent has no active definition version.')
	}
	const parsed = AgentDefinitionV1.parse(row.definition)
	const definition = parsed.tracing.endpoint
		? {
				...parsed,
				tracing: {
					...parsed.tracing,
					endpoint: maskEndpointCredentials(parsed.tracing.endpoint),
				},
			}
		: parsed
	const [[version], sent] = await Promise.all([
		options.db
			.select({ number: max(agentVersions.number) })
			.from(agentVersions)
			.where(eq(agentVersions.agentId, row.id)),
		sentEfforts({ db: options.db }, definition),
	])
	return {
		templateId: row.templateId,
		result: {
			agent: { id: row.id, name: row.name, versionNumber: version?.number ?? null },
			canEdit: AGENT_ADMIN_ROLES.includes(options.role),
			definition,
			sent,
		},
	}
}

/** An agent's active version and effective settings; the caller has checked membership. */
export async function readAgentDefinition(options: {
	db: Db
	organizationId: string
	agentId: string
	role: OrgRole
}) {
	return (await loadAgentDefinition(options)).result
}

/** The other agents a definition runs, as sub-agents and in workflow steps, each labelled for the member. */
function agentReferences(def: AgentDefinition, ownAgentId: string) {
	return [
		...def.subAgents.agents.map(({ agentId }) => ({ agentId, label: 'Sub-agent' })),
		...def.workflows.flatMap((workflow) =>
			workflow.steps.flatMap((step) =>
				// A step that names its own agent is the same as one that names none.
				step.type === 'agent' && step.agentId && step.agentId !== ownAgentId
					? [{ agentId: step.agentId, label: `Workflow ${workflow.name}, step ${step.id}:` }]
					: [],
			),
		),
	]
}

/** D1 takes at most 100 bound parameters per query, and workflow steps can name 200 agents. */
const AGENT_LOOKUP_CHUNK = 90

/**
 * The first reference to an agent that is outside the organization or newly refers to a paused one, described
 * for the member. An agent that already uses a paused one can still be saved.
 */
async function orgAgentProblem(options: {
	db: Db
	organizationId: string
	references: { agentId: string; label: string }[]
	alreadyUsed: Set<string>
}): Promise<string | null> {
	const ids = [...new Set(options.references.map((reference) => reference.agentId))]
	const byId = new Map<string, { name: string; status: string }>()
	for (let i = 0; i < ids.length; i += AGENT_LOOKUP_CHUNK) {
		const found = await options.db
			.select({ id: agents.id, name: agents.name, status: agents.status })
			.from(agents)
			.where(
				and(
					eq(agents.organizationId, options.organizationId),
					inArray(agents.id, ids.slice(i, i + AGENT_LOOKUP_CHUNK)),
				),
			)
		for (const row of found) byId.set(row.id, row)
	}
	for (const { agentId, label } of options.references) {
		const row = byId.get(agentId)
		if (!row) return `${label} "${agentId}" is not an agent in this organization.`
		if (row.status === 'suspended' && !options.alreadyUsed.has(agentId))
			return `${label} "${row.name}" is paused.`
	}
	return null
}

/**
 * Why the live catalog cannot run a definition's models, efforts, sampling, response schema or voices, or null
 * when it can. Save and import both use it, so an imported agent can always be saved again.
 */
export async function catalogProblem(options: {
	db: Db
	organizationId: string
	definition: AgentDefinition
	catalog: Awaited<ReturnType<typeof catalogOptions>>
	byokProviders?: ReturnType<typeof byokProvidersOf>
}): Promise<string | null> {
	const { definition: def, catalog } = options
	const chat = catalog.chat.find((m) => m.id === def.model.id)
	const fallback = catalog.chat.find((m) => m.id === def.model.fallbackId)
	const isLiveMode = def.voice.mode === 'live' || def.voice.mode === 'dual'
	const tts = isLiveMode ? undefined : catalog.tts.find((m) => m.id === def.voice.tts.model)
	const stt = isLiveMode ? undefined : catalog.stt.find((m) => m.id === def.voice.stt.model)
	// A model the catalog does not list can only run on the organization's own key for its provider.
	const subModel = def.subAgents.ephemeral.model
	const unlistedSubModel =
		subModel !== 'inherit' && !catalog.chat.some((m) => m.id === subModel) ? subModel : null
	const byokProviders =
		chat && fallback && !unlistedSubModel && (!isLiveMode ? tts && stt : false)
			? byokProvidersOf([])
			: (options.byokProviders ?? (await byokProvidersForOrg(options.db, options.organizationId)))
	const unlisted = [
		unlistedSubModel && ({ kind: 'chat', modelId: unlistedSubModel, name: 'subagent' } as const),
		!chat && ({ kind: 'chat', modelId: def.model.id } as const),
		!fallback && ({ kind: 'chat', modelId: def.model.fallbackId, name: 'fallback' } as const),
		...(isLiveMode
			? [{ kind: 'live', modelId: def.voice.live.model } as const]
			: [
					!tts && ({ kind: 'tts', modelId: def.voice.tts.model } as const),
					!stt && ({ kind: 'stt', modelId: def.voice.stt.model } as const),
				]),
	]
	for (const model of unlisted) {
		const problem = model && byokModelProblem({ ...model, ...byokProviders })
		if (problem) return problem
	}
	if (def.responseSchema !== null) {
		const validated = validateResponseSchema(def.responseSchema)
		if (!validated.ok) return `Response schema: ${validated.error}`
		const structuredOk = (m: { supportsStructuredOutput?: boolean | null; id: string }) =>
			m.supportsStructuredOutput === true || supportsStructuredOutput(m.id)
		if (!structuredOk(chat ?? { id: def.model.id, supportsStructuredOutput: null })) {
			return `${chat?.label ?? def.model.id} does not support structured output (responseSchema).`
		}
		if (!structuredOk(fallback ?? { id: def.model.fallbackId, supportsStructuredOutput: null })) {
			return `Fallback model ${fallback?.label ?? def.model.fallbackId} does not support structured output (responseSchema).`
		}
	}
	const effort = def.model.reasoningEffort
	if (effort !== 'provider-default' && chat && !chat.efforts.includes(effort))
		return `${chat.label} does not take reasoning effort "${effort}".`
	const samplingIssue = samplingProblem({
		modelId: def.model.id,
		label: chat?.label ?? def.model.id,
		contextWindow: chat?.contextWindow ?? null,
		maxOutputTokens: chat?.maxOutputTokens ?? null,
		sampling: def.model.sampling,
		providerOptions: def.model.providerOptions,
	})
	if (samplingIssue) return samplingIssue
	if (isLiveMode) {
		const liveModel = byokModels(byokProviders).live.find((m) => m.id === def.voice.live.model)
		if (liveModel && !liveModel.speakers.includes(def.voice.live.speaker))
			return `${liveModel.label} has no voice "${def.voice.live.speaker}".`
	} else {
		const speech = tts ?? byokModels(byokProviders).tts.find((m) => m.id === def.voice.tts.model)
		// A custom model's voices are known only to its provider.
		if (speech && !speech.speakers.includes(def.voice.tts.speaker))
			return `${speech.label} has no voice "${def.voice.tts.speaker}".`
	}
	return null
}

/**
 * Validates a definition against the live catalog and MCP host rules, then saves it as the agent's
 * next active version. The caller has checked owner/admin membership.
 */
/** Normalizes blank native text-field strings on nullable URL fields (e.g. `tracing.endpoint`) to null. */
function normalizeDefinitionInput(definition: unknown): unknown {
	if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
		return definition
	}
	const record = definition as Record<string, unknown>
	const tracing = record.tracing
	if (typeof tracing === 'object' && tracing !== null && !Array.isArray(tracing)) {
		const tracingRecord = tracing as Record<string, unknown>
		if (typeof tracingRecord.endpoint === 'string') {
			const trimmed = tracingRecord.endpoint.trim()
			return {
				...record,
				tracing: {
					...tracingRecord,
					endpoint: trimmed === '' ? null : trimmed,
				},
			}
		}
	}
	return definition
}

export async function saveAgentVersion(options: {
	db: Db
	ai?: ModelSearch
	background?: (promise: Promise<unknown>) => void
	organizationId: string
	agentId: string
	userId: string
	definition: unknown
	/** The latest version number the editor saw; a save based on an older one is a CONFLICT. */
	expectedVersion?: number
	hareHosts: readonly string[]
}) {
	const [existing, catalog, [last]] = await Promise.all([
		getAgentInOrg(options),
		catalogOptions(options),
		options.db
			.select({ number: max(agentVersions.number) })
			.from(agentVersions)
			.where(eq(agentVersions.agentId, options.agentId)),
	])
	// Saving after this check cannot race: another save takes `number` first and the insert below fails.
	const latest = last?.number ?? 0
	if (options.expectedVersion !== undefined && options.expectedVersion !== latest) {
		throw new OperationError(
			'CONFLICT',
			`This agent is at version ${latest}, not ${options.expectedVersion}. Reload and try again.`,
		)
	}
	const parsed = AgentDefinitionV1.safeParse(normalizeDefinitionInput(options.definition))
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		throw new OperationError(
			'BAD_REQUEST',
			`${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		)
	}
	const def = parsed.data
	const bad = (message: string) => new OperationError('BAD_REQUEST', message)

	const problem = await catalogProblem({ ...options, definition: def, catalog })
	if (problem) throw bad(problem)
	for (const server of def.mcp.servers) {
		const problem = mcpUrlProblem(server.url, { hareHosts: options.hareHosts })
		if (problem) throw bad(`MCP server ${server.name}: ${problem}.`)
	}
	if (def.tracing.endpoint) {
		const problem = otlpEndpointProblem(def.tracing.endpoint, { hareHosts: options.hareHosts })
		if (problem) throw bad(`OTLP endpoint: ${problem}.`)
	}
	if (def.subAgents.agents.length > 0) {
		const seen = new Set<string>()
		for (const sub of def.subAgents.agents) {
			if (sub.agentId === options.agentId) throw bad('An agent cannot delegate to itself.')
			if (seen.has(sub.agentId)) throw bad('Each sub-agent may only be added once.')
			seen.add(sub.agentId)
		}
	}
	const references = agentReferences(def, options.agentId)
	if (references.length > 0) {
		const current = AgentDefinitionV1.safeParse(existing.definition)
		const used = current.success ? agentReferences(current.data, options.agentId) : []
		const agentProblem = await orgAgentProblem({
			db: options.db,
			organizationId: options.organizationId,
			references,
			alreadyUsed: new Set(used.map(({ agentId }) => agentId)),
		})
		if (agentProblem) throw bad(agentProblem)
	}

	const number = latest + 1
	const versionId = `agv_${crypto.randomUUID()}`
	// The (agent, number) unique index makes a concurrent save fail here instead of writing a duplicate.
	try {
		await options.db.batch([
			options.db.insert(agentVersions).values({
				id: versionId,
				agentId: options.agentId,
				number,
				definition: def,
				createdBy: options.userId,
			}),
			options.db
				.update(agents)
				.set({ activeVersionId: versionId, name: def.name })
				.where(eq(agents.id, options.agentId)),
		])
	} catch (error) {
		const [taken] = await options.db
			.select({ id: agentVersions.id })
			.from(agentVersions)
			.where(and(eq(agentVersions.agentId, options.agentId), eq(agentVersions.number, number)))
			.limit(1)
		if (!taken || taken.id === versionId) throw error
		throw new OperationError(
			'CONFLICT',
			'Someone else saved this agent at the same time. Reload and try again.',
		)
	}
	return { versionId, versionNumber: number }
}

export const getAgentSettingsOp = defineOperation({
	name: 'getAgentSettings',
	summary: 'Get an agent active definition, live catalog options, and setup checklist',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/settings' },
	input: AgentIdInput,
	output: AgentSettingsOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [{ templateId, result: data }, catalog, [billing], byok, budget] = await Promise.all([
			loadAgentDefinition({
				db: ctx.db,
				organizationId: org.id,
				agentId: input.agentId,
				role: org.role,
			}),
			catalogOptions(ctx),
			ctx.db
				.select({ timezone: orgBilling.timezone })
				.from(orgBilling)
				.where(eq(orgBilling.organizationId, org.id))
				.limit(1),
			byokForOrg(ctx, org.id),
			ctx.readSubrequestBudget?.() ?? null,
		])
		const options = { ...catalog, byok: byok.models }
		const orgTimezone = spendTimeZone(billing?.timezone)
		const setup = getTemplate(templateId)?.setup ?? []
		return { ...data, options, orgTimezone, setup: [...setup], subrequestBudget: budget }
	},
})

export const getAgentDefinitionOp = defineOperation({
	name: 'getAgentDefinition',
	summary: 'Get an agent active definition and effective reasoning efforts',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/definition' },
	input: AgentIdInput,
	output: apiV1AgentDefinition,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		return readAgentDefinition({
			db: ctx.db,
			organizationId: org.id,
			agentId: input.agentId,
			role: org.role,
		})
	},
})

export const getAgentSettingsSpecOp = defineOperation({
	name: 'getAgentSettingsSpec',
	summary: 'Get the server-built json-render settings form spec for an agent',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/settings-spec' },
	input: AgentIdInput,
	output: apiV1SettingsSpec,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [
			{ agent, canEdit, definition, sent },
			{ chat, tts, stt },
			[billing],
			byok,
			availableSubAgents,
			subrequestBudget,
		] = await Promise.all([
			readAgentDefinition({
				db: ctx.db,
				organizationId: org.id,
				agentId: input.agentId,
				role: org.role,
			}),
			ensureCatalogFresh(ctx).then(() => offeredModelsByKind(ctx.db)),
			ctx.db
				.select({ timezone: orgBilling.timezone })
				.from(orgBilling)
				.where(eq(orgBilling.organizationId, org.id))
				.limit(1),
			byokForOrg(ctx, org.id),
			ctx.db
				.select({ id: agents.id, name: agents.name })
				.from(agents)
				.where(and(eq(agents.organizationId, org.id), ne(agents.id, input.agentId)))
				.orderBy(asc(agents.name)),
			ctx.readSubrequestBudget?.() ?? null,
		])
		const catalog = {
			chat: chat.map(toCatalogModel),
			tts: tts.map(toCatalogModel),
			stt: stt.map(toCatalogModel),
		}
		const orgTimezone = spendTimeZone(billing?.timezone)
		return {
			agent,
			canEdit,
			spec: buildSettingsSpec({
				definition,
				canEdit,
				sent,
				catalog,
				orgTimezone,
				byokProviders: byok.providers,
				byokModels: byok.models,
				availableSubAgents,
				subrequestBudget,
			}),
		}
	},
})

export const saveAgentVersionOp = defineOperation({
	name: 'saveAgentVersion',
	summary: 'Validate and save a new active version of an agent definition',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/versions' },
	input: SaveAgentInput,
	output: apiV1SaveVersion,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		return saveAgentVersion({
			db: ctx.db,
			ai: ctx.ai,
			background: ctx.background,
			organizationId: org.id,
			agentId: input.agentId,
			userId: ctx.principal.user.id,
			definition: input.definition,
			expectedVersion: input.expectedVersion,
			hareHosts: ctx.hareHosts ?? [],
		})
	},
})
