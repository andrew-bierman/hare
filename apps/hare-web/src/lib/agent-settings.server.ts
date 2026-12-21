// An agent's settings, server side: the active definition with the live catalog it is edited against, and
// save, which checks every model, speaker and URL against that catalog and writes a new immutable version.

import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { catalogEfforts, type Db, offeredModels } from '@hare/data'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import {
	type AgentDefinition,
	AgentDefinitionV1,
	type EffortSetting,
	effectiveEffort,
	mcpUrlProblem,
} from '@hare/definition'
import { isTimeZone, type ModelSearch } from '@hare/kit'
import { getTemplate } from '@hare/templates'
import { APIError } from 'better-auth/api'
import { and, eq, inArray, max } from 'drizzle-orm'
import { SaveAgentInput } from './agent-schema'
import type { Ctx } from './agents.server'
import type { OrgRole } from './auth-guards'
import { requireMember } from './auth-guards'
import { ensureCatalogFresh } from './catalog.server'

async function getAgentInOrg(options: { db: Db; organizationId: string; agentId: string }) {
	const [row] = await options.db
		.select({ id: agents.id, name: agents.name, definition: agentVersions.definition })
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!row) throw new APIError('NOT_FOUND', { message: 'No such agent in this organization.' })
	return row
}

/** The offered chat, TTS and STT models, with prices (micro-USD) and the efforts and speakers each takes. */
async function catalogOptions(db: Db, ai?: ModelSearch) {
	await ensureCatalogFresh(db, ai)
	const [chat, tts, stt] = await Promise.all(
		(['chat', 'tts', 'stt'] as const).map((kind) => offeredModels(db, kind)),
	)
	const voiceModel = (m: (typeof tts)[number]) => ({
		id: m.id,
		label: m.label,
		/** `{ [unit]: micro-USD }`, e.g. `{ "per 1k characters": 15000 }`. */
		price: m.price ?? {},
		speakers: m.voices ?? [],
	})
	return {
		chat: chat.map((m) => ({
			id: m.id,
			label: m.label,
			/** micro-USD per million tokens. */
			price: m.price as { input: number; output: number; cachedInput?: number },
			contextWindow: m.contextWindow,
			efforts: (m.efforts ?? []) as Exclude<EffortSetting, 'provider-default'>[],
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

/** An agent's active version and effective settings; the caller has checked membership. */
export async function readAgentDefinition(options: {
	db: Db
	organizationId: string
	agentId: string
	role: OrgRole
}) {
	const row = await getAgentInOrg(options)
	const [version] = await options.db
		.select({ number: max(agentVersions.number) })
		.from(agentVersions)
		.where(eq(agentVersions.agentId, row.id))
	const definition = AgentDefinitionV1.parse(row.definition)
	return {
		agent: { id: row.id, name: row.name, versionNumber: version?.number ?? null },
		canEdit: AGENT_ADMIN_ROLES.includes(options.role),
		definition,
		sent: await sentEfforts({ db: options.db }, definition),
	}
}

/** The settings screen's data. Every member may read it; `canEdit` is true for owners and admins. */
export async function agentSettings(ctx: Ctx & { agentId: string }) {
	const caller = await requireMember(ctx)
	const [data, options, [billing], [templateRow]] = await Promise.all([
		readAgentDefinition({
			db: ctx.db,
			organizationId: caller.organizationId,
			agentId: ctx.agentId,
			role: caller.member.role as OrgRole,
		}),
		catalogOptions(ctx.db, ctx.ai),
		ctx.db
			.select({ timezone: orgBilling.timezone })
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, caller.organizationId))
			.limit(1),
		ctx.db
			.select({ templateId: agents.templateId })
			.from(agents)
			.where(and(eq(agents.id, ctx.agentId), eq(agents.organizationId, caller.organizationId)))
			.limit(1),
	])
	const orgTimezone = billing?.timezone && isTimeZone(billing.timezone) ? billing.timezone : 'UTC'
	const setup = templateRow ? (getTemplate(templateRow.templateId)?.setup ?? []) : []
	return { ...data, options, orgTimezone, setup }
}
export type AgentSettings = Awaited<ReturnType<typeof agentSettings>>

/**
 * Validates a definition against the live catalog and MCP host rules, then saves it as the agent's
 * next active version. The caller has checked owner/admin membership.
 */
export async function saveAgentVersion(options: {
	db: Db
	ai?: ModelSearch
	organizationId: string
	agentId: string
	userId: string
	definition: unknown
	hareHost: string
}) {
	await getAgentInOrg(options)
	const parsed = AgentDefinitionV1.safeParse(options.definition)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		throw new APIError('BAD_REQUEST', {
			message: `${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		})
	}
	const def = parsed.data
	const catalog = await catalogOptions(options.db, options.ai)
	const bad = (message: string) => new APIError('BAD_REQUEST', { message })

	const chat = catalog.chat.find((m) => m.id === def.model.id)
	if (!chat) throw bad('That chat model is not offered.')
	if (!catalog.chat.some((m) => m.id === def.model.fallbackId))
		throw bad('That fallback model is not offered.')
	const effort = def.model.reasoningEffort
	if (effort !== 'provider-default' && !chat.efforts.includes(effort))
		throw bad(`${chat.label} does not take reasoning effort "${effort}".`)
	const tts = catalog.tts.find((m) => m.id === def.voice.tts.model)
	if (!tts) throw bad('That text-to-speech model is not offered.')
	if (!tts.speakers.includes(def.voice.tts.speaker))
		throw bad(`${tts.label} has no voice "${def.voice.tts.speaker}".`)
	if (!catalog.stt.some((m) => m.id === def.voice.stt.model))
		throw bad('That speech-to-text model is not offered.')
	for (const server of def.mcp.servers) {
		const problem = mcpUrlProblem(server.url, options.hareHost)
		if (problem) throw bad(`MCP server ${server.name}: ${problem}.`)
	}
	if (def.subAgents.agents.length > 0) {
		const seen = new Set<string>()
		for (const sub of def.subAgents.agents) {
			if (sub.agentId === options.agentId) throw bad('An agent cannot delegate to itself.')
			if (seen.has(sub.agentId)) throw bad('Each sub-agent may only be added once.')
			seen.add(sub.agentId)
		}
		const found = await options.db
			.select({
				id: agents.id,
				organizationId: agents.organizationId,
				name: agents.name,
				status: agents.status,
			})
			.from(agents)
			.where(inArray(agents.id, [...seen]))
		const byId = new Map(found.map((r) => [r.id, r]))
		for (const sub of def.subAgents.agents) {
			const row = byId.get(sub.agentId)
			if (!row || row.organizationId !== options.organizationId) {
				throw bad(`Sub-agent "${sub.agentId}" is not an agent in this organization.`)
			}
			if (row.status === 'suspended') {
				throw bad(`Sub-agent "${row.name}" is suspended.`)
			}
		}
	}

	const [last] = await options.db
		.select({ number: max(agentVersions.number) })
		.from(agentVersions)
		.where(eq(agentVersions.agentId, options.agentId))
	const number = (last?.number ?? 0) + 1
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
	} catch {
		throw new APIError('CONFLICT', {
			message: 'Someone else saved this agent at the same time. Reload and try again.',
		})
	}
	return { versionId, versionNumber: number }
}

/**
 * Saves a definition as the agent's next version and makes it active. Owners and admins only. Rejects a
 * chat or fallback model, effort, TTS model, speaker or STT model the live catalog doesn't offer, and an
 * MCP URL that is private or hare's own.
 */
export async function saveAgentSettings(ctx: Ctx & { input: SaveAgentInput; hareHost: string }) {
	const { agentId, definition } = SaveAgentInput.parse(ctx.input)
	const caller = await requireMember({ ...ctx, roles: AGENT_ADMIN_ROLES })
	return saveAgentVersion({
		db: ctx.db,
		ai: ctx.ai,
		organizationId: caller.organizationId,
		agentId,
		userId: caller.user.id,
		definition,
		hareHost: ctx.hareHost,
	})
}
