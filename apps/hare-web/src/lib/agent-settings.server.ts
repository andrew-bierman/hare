// An agent's settings, server side: the active definition with the live catalog it is edited against, and
// save, which checks every model, speaker and URL against that catalog and writes a new immutable version.
import { catalogEfforts, offeredModels } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
import {
	type AgentDefinition,
	AgentDefinitionV1,
	type EffortSetting,
	effectiveEffort,
} from '@hare/definition'
import { APIError } from 'better-auth/api'
import { and, eq, max } from 'drizzle-orm'
import { AGENT_ADMIN_ROLES, SaveAgentInput } from './agent-schema'
import type { Ctx } from './agents.server'
import type { OrgRole } from './auth-guards'
import { requireMember } from './auth-guards'

async function orgAgent(ctx: Ctx, agentId: string, roles?: OrgRole[]) {
	const caller = await requireMember({ ...ctx, roles })
	const [row] = await ctx.db
		.select({ id: agents.id, name: agents.name, definition: agentVersions.definition })
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(and(eq(agents.id, agentId), eq(agents.organizationId, caller.organizationId)))
		.limit(1)
	if (!row) throw new APIError('NOT_FOUND', { message: 'No such agent in this organization.' })
	return { caller, row }
}

/** The offered chat, TTS and STT models, with prices (micro-USD) and the efforts and speakers each takes. */
async function catalogOptions(ctx: Ctx) {
	const [chat, tts, stt] = await Promise.all(
		(['chat', 'tts', 'stt'] as const).map((kind) => offeredModels(ctx.db, kind)),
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
export async function sentEfforts(ctx: Pick<Ctx, 'db'>, def: AgentDefinition) {
	const catalog = await catalogEfforts(ctx.db, [def.model.id, def.model.fallbackId])
	const of = (id: string) =>
		effectiveEffort({ model: { id, reasoningEffort: def.model.reasoningEffort } }, catalog)
	return { model: of(def.model.id), fallback: of(def.model.fallbackId) }
}

/** The settings screen's data. Every member may read it; `canEdit` is true for owners and admins. */
export async function agentSettings(ctx: Ctx & { agentId: string }) {
	const { caller, row } = await orgAgent(ctx, ctx.agentId)
	const [version] = await ctx.db
		.select({ number: max(agentVersions.number) })
		.from(agentVersions)
		.where(eq(agentVersions.agentId, row.id))
	const definition = AgentDefinitionV1.parse(row.definition)
	return {
		agent: { id: row.id, name: row.name, versionNumber: version?.number ?? null },
		canEdit: AGENT_ADMIN_ROLES.includes(caller.member.role as OrgRole),
		definition,
		sent: await sentEfforts(ctx, definition),
		options: await catalogOptions(ctx),
	}
}
export type AgentSettings = Awaited<ReturnType<typeof agentSettings>>

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const PRIVATE_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home.arpa']

/** An MCP server URL hare may call: https to a public DNS name, never an IP, localhost, or hare itself. */
export function mcpUrlProblem(url: string, hareHost: string): string | null {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return 'Not a URL'
	}
	if (parsed.protocol !== 'https:') return 'Use https'
	const host = parsed.hostname.toLowerCase()
	if (IPV4.test(host) || host.startsWith('[')) return 'Use a host name, not an IP address'
	if (!host.includes('.') || host === 'localhost' || PRIVATE_SUFFIXES.some((s) => host.endsWith(s)))
		return 'Use a public host name'
	const apex = hareHost.toLowerCase()
	if (host === apex || host.endsWith(`.${apex}`)) return 'An MCP server cannot be hare itself'
	return null
}

/**
 * Saves a definition as the agent's next version and makes it active. Owners and admins only. Rejects a
 * chat or fallback model, effort, TTS model, speaker or STT model the live catalog doesn't offer, and an
 * MCP URL that is private or hare's own.
 */
export async function saveAgentSettings(ctx: Ctx & { input: SaveAgentInput; hareHost: string }) {
	const { agentId, definition: raw } = SaveAgentInput.parse(ctx.input)
	const { caller } = await orgAgent(ctx, agentId, AGENT_ADMIN_ROLES)
	const parsed = AgentDefinitionV1.safeParse(raw)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		throw new APIError('BAD_REQUEST', {
			message: `${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		})
	}
	const def = parsed.data
	const options = await catalogOptions(ctx)
	const bad = (message: string) => new APIError('BAD_REQUEST', { message })

	const chat = options.chat.find((m) => m.id === def.model.id)
	if (!chat) throw bad('That chat model is not offered.')
	if (!options.chat.some((m) => m.id === def.model.fallbackId))
		throw bad('That fallback model is not offered.')
	const effort = def.model.reasoningEffort
	if (effort !== 'provider-default' && !chat.efforts.includes(effort))
		throw bad(`${chat.label} does not take reasoning effort "${effort}".`)
	const tts = options.tts.find((m) => m.id === def.voice.tts.model)
	if (!tts) throw bad('That text-to-speech model is not offered.')
	if (!tts.speakers.includes(def.voice.tts.speaker))
		throw bad(`${tts.label} has no voice "${def.voice.tts.speaker}".`)
	if (!options.stt.some((m) => m.id === def.voice.stt.model))
		throw bad('That speech-to-text model is not offered.')
	for (const server of def.mcp.servers) {
		const problem = mcpUrlProblem(server.url, ctx.hareHost)
		if (problem) throw bad(`MCP server ${server.name}: ${problem}.`)
	}

	const [last] = await ctx.db
		.select({ number: max(agentVersions.number) })
		.from(agentVersions)
		.where(eq(agentVersions.agentId, agentId))
	const number = (last?.number ?? 0) + 1
	const versionId = `agv_${crypto.randomUUID()}`
	// The (agent, number) unique index makes a concurrent save fail here instead of writing a duplicate.
	try {
		await ctx.db.batch([
			ctx.db.insert(agentVersions).values({
				id: versionId,
				agentId,
				number,
				definition: def,
				createdBy: caller.user.id,
			}),
			ctx.db
				.update(agents)
				.set({ activeVersionId: versionId, name: def.name })
				.where(eq(agents.id, agentId)),
		])
	} catch {
		throw new APIError('CONFLICT', {
			message: 'Someone else saved this agent at the same time. Reload and try again.',
		})
	}
	return { versionId, versionNumber: number }
}
