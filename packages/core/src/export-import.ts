import { type Db, offeredModels } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
import {
	AgentDefinitionV1,
	buildExport,
	droppedSubAgentCount,
	importCapabilities,
	importMcpProblems,
	importPreviewSummary,
	parseExportFile,
	previewImport,
	samplingProblem,
	type AgentDefinition,
	type ExportEnvelope,
} from '@hare/definition'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit/browser'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { ensureCatalogFresh } from './agents'
import { activeByokProvidersForOrg, byokSttModels, isByokCustomModelAllowed } from './byok-models'
import { defineOperation, type OperationDeps, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, AgentIdInput } from './schemas'

const ImportInput = z.object({ definition: z.unknown() })

const PreviewSummaryOutput = z.object({
	name: z.string(),
	model: z.object({
		id: z.string(),
		fallbackId: z.string(),
		reasoningEffort: z.string(),
	}),
	voice: z.object({
		enabled: z.boolean(),
		ttsModel: z.string(),
		sttModel: z.string(),
		speaker: z.string(),
	}),
	tools: z.array(z.string()),
	mcpServers: z.array(z.object({ name: z.string(), url: z.string(), approval: z.string() })),
	capabilities: z.array(z.string()),
})

const ExportOutput = z.object({
	format: z.string(),
	version: z.number(),
	exportedAt: z.string(),
	definition: z.unknown(),
	capabilities: z.array(z.string()),
	droppedSubAgents: z.number(),
	preview: PreviewSummaryOutput,
})

const ImportPreviewOutput = z.object({
	definition: z.unknown(),
	notices: z.array(z.unknown()),
	capabilities: z.array(z.string()),
	preview: PreviewSummaryOutput,
})

const ImportedAgentOutput = z.object({
	id: z.string(),
	definition: z.unknown(),
	notices: z.array(z.unknown()),
	capabilities: z.array(z.string()),
	preview: PreviewSummaryOutput,
})

async function getAgentDefinitionRow(options: { db: Db; organizationId: string; agentId: string }) {
	const [row] = await options.db
		.select({ id: agents.id, definition: agentVersions.definition })
		.from(agents)
		.leftJoin(agentVersions, eq(agentVersions.id, agents.activeVersionId))
		.where(and(eq(agents.id, options.agentId), eq(agents.organizationId, options.organizationId)))
		.limit(1)
	if (!row) throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
	return row
}

/** Unwraps an export envelope (file content) or accepts a raw definition; rejects anything else. */
function unwrapImportInput(input: unknown): AgentDefinition {
	if (typeof input !== 'object' || input === null) {
		throw new OperationError('BAD_REQUEST', 'Import a JSON file with an agent definition.')
	}
	if ('format' in input || 'exportedAt' in input) {
		const record = input as Record<string, unknown>
		const envelope = {
			format: record.format,
			version: record.version,
			exportedAt: record.exportedAt,
			definition: record.definition,
		}
		try {
			return parseExportFile(envelope)
		} catch (error) {
			throw new OperationError(
				'BAD_REQUEST',
				error instanceof Error ? error.message : 'Invalid export file.',
			)
		}
	}
	const parsed = AgentDefinitionV1.safeParse(input)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		throw new OperationError(
			'BAD_REQUEST',
			`${issue?.path.join('.') || 'definition'}: ${issue?.message ?? 'invalid'}`,
		)
	}
	return parsed.data
}

async function resolveImport(options: {
	db: Db
	ai?: OperationDeps['ai']
	background?: OperationDeps['background']
	organizationId: string
	definition: unknown
	hareHosts: readonly string[]
}) {
	await ensureCatalogFresh(options)
	const def = unwrapImportInput(options.definition)
	const [chat, tts, stt] = await Promise.all(
		(['chat', 'tts', 'stt'] as const).map((kind) => offeredModels(options.db, kind)),
	)
	if (chat.length === 0) throw new OperationError('BAD_REQUEST', 'No chat models are offered yet.')
	const activeByok =
		!chat.some((m) => m.id === def.model.id) ||
		!chat.some((m) => m.id === def.model.fallbackId) ||
		def.voice.stt.model === GEMINI_LIVE_STT_MODEL_ID
			? await activeByokProvidersForOrg(options.db, options.organizationId)
			: null
	const extraChat = [def.model.id, def.model.fallbackId]
		.filter(
			(id, i, arr) =>
				arr.indexOf(id) === i &&
				!chat.some((m) => m.id === id) &&
				isByokCustomModelAllowed(id, activeByok ?? new Set()),
		)
		.map((id) => ({ id, label: id }))
	const catalog = {
		chat: [...chat.map((m) => ({ id: m.id, label: m.label })), ...extraChat],
		tts: tts.map((m) => ({ id: m.id, label: m.label })),
		stt: [
			...stt.map((m) => ({ id: m.id, label: m.label })),
			...byokSttModels(activeByok ?? new Set()),
		],
	}
	const { definition, notices } = previewImport(def, catalog)
	const chatModel = chat.find((m) => m.id === definition.model.id)
	if (!chatModel && !isByokCustomModelAllowed(definition.model.id, activeByok ?? new Set())) {
		throw new OperationError('BAD_REQUEST', 'That chat model is not offered.')
	}
	const samplingIssue = samplingProblem({
		modelId: definition.model.id,
		label: chatModel?.label ?? definition.model.id,
		contextWindow: chatModel?.contextWindow ?? null,
		maxOutputTokens: chatModel?.maxOutputTokens ?? null,
		sampling: definition.model.sampling,
		providerOptions: definition.model.providerOptions,
	})
	if (samplingIssue) throw new OperationError('BAD_REQUEST', samplingIssue)
	const problems = importMcpProblems(definition, { hareHosts: options.hareHosts })
	if (problems.length > 0) throw new OperationError('BAD_REQUEST', problems[0])
	return {
		definition,
		notices,
		capabilities: importCapabilities(definition),
		preview: importPreviewSummary(definition),
	}
}

export const exportAgentOp = defineOperation({
	name: 'exportAgent',
	summary: 'Export an agent definition as a portable, versioned JSON document',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/export' },
	input: AgentIdInput,
	output: ExportOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const row = await getAgentDefinitionRow({
			db: ctx.db,
			organizationId: org.id,
			agentId: input.agentId,
		})
		const def = AgentDefinitionV1.parse(row.definition)
		const envelope: ExportEnvelope = buildExport(def, { now: new Date() })
		return {
			...envelope,
			capabilities: importCapabilities(envelope.definition),
			droppedSubAgents: droppedSubAgentCount(def),
			preview: importPreviewSummary(envelope.definition),
		}
	},
})

export const previewImportOp = defineOperation({
	name: 'previewImport',
	summary: 'Preview an imported agent definition against the live catalog',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'POST', path: '/orgs/:orgId/agents/import/preview' },
	input: ImportInput,
	output: ImportPreviewOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const resolved = await resolveImport({
			db: ctx.db,
			ai: ctx.ai,
			background: ctx.background,
			organizationId: org.id,
			definition: input.definition,
			hareHosts: ctx.hareHosts ?? [],
		})
		return resolved
	},
})

export const importAgentOp = defineOperation({
	name: 'importAgent',
	summary: 'Import an agent definition as a new agent in this organization',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/import' },
	input: ImportInput,
	output: ImportedAgentOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const resolved = await resolveImport({
			db: ctx.db,
			ai: ctx.ai,
			background: ctx.background,
			organizationId: org.id,
			definition: input.definition,
			hareHosts: ctx.hareHosts ?? [],
		})
		const agentId = `agent_${crypto.randomUUID()}`
		const versionId = `agv_${crypto.randomUUID()}`
		await ctx.db.batch([
			ctx.db.insert(agents).values({
				id: agentId,
				organizationId: org.id,
				name: resolved.definition.name,
				templateId: 'imported',
				templateVersion: 1,
				activeVersionId: versionId,
				createdBy: ctx.principal.user.id,
			}),
			ctx.db.insert(agentVersions).values({
				id: versionId,
				agentId,
				number: 1,
				definition: resolved.definition,
				createdBy: ctx.principal.user.id,
			}),
		])
		return { id: agentId, ...resolved }
	},
})
